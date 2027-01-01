'use strict';

const { randomBytes } = require('node:crypto');
const { createCategorizer } = require('../bank/category-map');
const { TIPOS, classifyMovements } = require('../bank/classify');
const { createImporter, movementItem } = require('../bank/importer');
const { reconcile } = require('../bank/match');
const { parseInstallment } = require('../bank/merchant');
const { exactValues } = require('./bank-sync-service');
const { addMonthsIso } = require('./card-cycle');
const { formatCents, formatDateBr, normalizedCommand, toCents } = require('./finance-utils');
const { parseBankCsv } = require('./invoice-csv');
const { decodeStatement, parseOfx } = require('./statement-ofx');
const { fingerprint, shortDescription } = require('./statement-rows');
const { hasValidAccessSession, sessionTag } = require('./user-data');

const DRAFT_TTL = 15 * 60 * 1000;
const MAX_DRAFTS = 50;
const UNDO_PATH = 'revisao/ultimaFatura';
const NOTHING_NEW = { adjusted: [], already: 0, doubts: [], items: [], returned: [] };
// As palavras da prévia mudam com o que foi enviado; o resto do caminho é o mesmo.
const LABELS = {
  csv: { excluded: 'Créditos/pagamentos', file: 'CSV', source: 'fatura', title: 'Prévia da fatura', unit: 'compra(s) nova(s)' },
  extrato: { excluded: 'Entradas, pagamentos de fatura e aplicações, que não são gasto', file: 'arquivo', source: 'extrato', title: 'Prévia do extrato', unit: 'saída(s) nova(s)' },
  fatura: { excluded: 'Créditos/pagamentos', file: 'arquivo', source: 'fatura', title: 'Prévia da fatura', unit: 'compra(s) nova(s)' },
};
// Como o texto chama o documento de onde as compras vieram.
const SOURCES = {
  extrato: { by: 'pelo extrato', from: 'do extrato', of: 'de extrato' },
  fatura: { by: 'pela fatura', from: 'da fatura', of: 'de fatura' },
};
const EXAMPLE = [
  '📄 *Importar extrato ou fatura*',
  '1. No app ou no site do banco, exporte o extrato ou a fatura em *CSV* ou *OFX*.',
  '2. Mande o arquivo aqui, do jeito que veio. Não precisa de legenda.',
  '3. Eu mostro a prévia. Só lanço depois do seu *SIM*.',
  '',
  'Também dá para colar: *prévia fatura* (ou *prévia extrato*) numa linha e, embaixo, as linhas do CSV, com data;descricao;valor. No extrato, o que saiu leva sinal de menos.',
].join('\n');
// O que fazer com um arquivo que o bot não abre.
const UNSUPPORTED = {
  excel: 'Ainda não leio planilha do *Excel*. Abra e salve como *CSV*, ou exporte o extrato em *OFX* no app ou no site do banco, e mande aqui.',
  outro: 'Esse tipo de arquivo eu não leio. Para importar gastos, mande o extrato ou a fatura do banco em *CSV* ou *OFX*. Nota ou comprovante, mande como foto.',
  pdf: [
    'Ainda não leio *PDF*.',
    '• Extrato ou fatura: no app ou no site do banco, exporte em *CSV* ou *OFX* e mande aqui.',
    '• Comprovante: escreva, por exemplo, *gastei 50 no mercado*.',
  ].join('\n'),
};
const DOUBTS = {
  extrato: 'Li como *extrato de conta*. Se for fatura de cartão, mande de novo com a legenda *fatura*.',
  fatura: 'Li como *fatura de cartão*. Se for extrato de conta, mande de novo com a legenda *extrato*.',
  sem_sinal: 'Nenhum valor veio com sinal de menos, então li tudo como dinheiro que *entrou*. Se forem compras, mande de novo com a legenda *fatura*.',
};

const FILE_PROBLEMS = {
  binario: 'Esse arquivo não é um extrato em texto, então não abri. Exporte o extrato ou a fatura em *OFX* ou *CSV* no site ou no app do banco.',
  colunas: 'Não achei data, descrição e valor nesse arquivo. Mande o *CSV* do jeito que o banco exporta, ou o *OFX*. Se foi você que montou, a primeira linha precisa ser: data;descricao;valor',
  formato: 'Não reconheci esse arquivo como OFX. Exporte o extrato ou a fatura em *OFX* no site ou no app do banco e envie de novo.',
  grande: 'Arquivo grande demais. O limite é de 300 KB e 400 movimentações: exporte um período menor, de um mês por vez.',
  ilegivel: 'Não consegui ler o anexo. Envie o arquivo de novo.',
  linhas: 'Arquivo com linhas demais. O limite é de 400 movimentações: exporte um período menor, de um mês por vez.',
  perigoso: 'Esse arquivo traz instruções que um extrato de banco não tem, então não abri. Exporte o OFX de novo no site ou no app do banco.',
  vazio: 'Não achei nenhuma movimentação válida nesse OFX.',
};

// A linha do CSV passa pelo mesmo motor da conciliação bancária.
function toMovement(row) {
  const parcela = parseInstallment(row.description, { allowBare: true });

  return {
    ...row, category: '', flow: 'saida', key: fingerprint(row), kind: 'CREDIT', parcela: parcela && { ...parcela, compra: null },
    tipo: TIPOS.GASTO,
  };
}

function toRefund(row) {
  return { ...toMovement(row), flow: 'entrada', key: fingerprint(row, 'estorno'), parcela: null, tipo: TIPOS.ESTORNO };
}

function createInvoiceImportService({ dateUtils, financeData, logger, now, onImported = () => {}, rules }) {
  const drafts = new Map();

  async function analyze(tag, movements) {
    const dates = movements.map(({ date }) => date).sort();
    const [expenses, [customCategories, fromBank], userRules] = await Promise.all([
      financeData.listExpenses(tag, { from: addMonthsIso(dates[0], -2), to: addMonthsIso(dates[dates.length - 1], 2) }),
      financeData.readAll(tag, ['categorias', 'banco/movimentos']),
      rules.load(tag),
    ]);
    const categoryOf = createCategorizer({ customCategories: customCategories || {}, ruleFor: userRules.categoryFor });
    const known = new Set(expenses.flatMap(({ faturaId, id }) => [faturaId, id]).filter(Boolean));
    // Quem também conecta o banco já decidiu sobre a mesma linha por lá.
    const decided = new Set(Object.values(fromBank || {}).map((saved) => saved?.f).filter(Boolean));
    const fresh = movements.filter((row) => !known.has(row.key) && !decided.has(movementItem(row, categoryOf).marca) && known.add(row.key));
    const result = reconcile({
      categoryOf,
      expenses,
      // Um lançamento já confirmado por uma linha de fatura não pode responder por outra.
      linkState: ({ faturaId, origem, previsto }) => (!previsto && (faturaId || origem === 'fatura_csv') ? 'ocupado' : 'livre'),
      rows: fresh,
    });
    const itemOf = (row) => ({
      ...movementItem(row, categoryOf), ...(row.parcela ? {} : { desc: row.description }), origem: 'fatura_csv',
    });

    const importer = createImporter({ expenses, monthKeyOf: financeData.monthKeyOf, now: now(), source: 'fatura_csv', tag });
    const items = result.novas.map(itemOf);
    const added = items.map((item) => importer.add(item).id);

    result.ligacoes.forEach(({ expense, row }) => importer[expense.previsto ? 'confirm' : 'connect'](expense, itemOf(row)));

    const { adjusted, changes } = importer.finish();

    const purchases = movements.filter(({ tipo }) => tipo === TIPOS.GASTO).length;
    const questions = result.duvidas.filter(({ tipo }) => tipo !== 'estorno').length;

    return {
      added,
      adjusted,
      already: purchases - items.length - questions - result.anuladas.length,
      changes,
      doubts: result.duvidas.map(({ candidatos, row, tipo }) => ({
        ...itemOf(row), candidatos: candidatos.map(({ path }) => path), tipo,
      })),
      items,
      returned: result.anuladas,
    };
  }

  async function previewFile(key, tag, media, asked) {
    const { error, text } = decodeStatement(media.base64);

    // O que vale é o conteúdo: há banco que manda o OFX com nome de .txt.
    return error ? FILE_PROBLEMS[error] : media.type === 'statement-ofx' || /<OFX>/i.test(text) ? await previewOfx(key, tag, text) : await previewCsv(key, tag, text, asked);
  }

  async function previewCsv(key, tag, text, asked) {
    const parsed = parseBankCsv(text, asked);

    if (parsed.error) {
      return FILE_PROBLEMS[parsed.error];
    }

    const hint = DOUBTS[parsed.doubt] || '';

    return parsed.kind === 'extrato'
      ? await previewStatement(key, tag, parsed, hint)
      : await previewMovements(key, tag, { ...parsed, hint, movements: [...parsed.rows.map(toMovement), ...parsed.refunds.map(toRefund)] });
  }

  async function previewOfx(key, tag, text) {
    const parsed = parseOfx(text);

    return parsed.error ? FILE_PROBLEMS[parsed.error] : await previewStatement(key, tag, parsed);
  }

  // Extrato de conta, ou fatura em OFX. As linhas passam pelo mesmo classificador da conciliação
  // bancária: pagamento de fatura, entrada de dinheiro e investimento não viram gasto.
  async function previewStatement(key, tag, parsed, hint = '') {
    const typed = classifyMovements(parsed.rows);
    const movements = typed.filter(({ flow, tipo }) => (tipo === TIPOS.GASTO && flow === 'saida') || tipo === TIPOS.ESTORNO)
      .map((row) => ({ ...row, description: shortDescription(row.description) }));
    const isCard = parsed.rows.length > 0 && parsed.rows.every(({ kind }) => kind === 'CREDIT');

    return await previewMovements(key, tag, { excluded: typed.length - movements.length, hint, invalid: parsed.invalid, movements }, isCard ? LABELS.fatura : LABELS.extrato);
  }

  async function previewMovements(key, tag, parsed, labels = LABELS.csv) {
    const { movements } = parsed;
    const { adjusted, already, doubts, items, returned } = movements.length ? await analyze(tag, movements) : NOTHING_NEW;
    const total = items.reduce((sum, item) => sum + toCents(item.valor), 0);
    const code = randomBytes(3).toString('hex');

    drafts.delete(key);

    const message = [
      `${labels.title} · ${items.length} ${labels.unit} · ${formatCents(total)}`,
      `Já registradas ou repetidas no ${labels.file}: ${already}. Para você confirmar: ${doubts.length}. ${labels.excluded}: ${parsed.excluded}. Linhas inválidas: ${parsed.invalid}.`,
      ...items.slice(0, 6).map((item) => `${formatDateBr(item.data)} · ${item.desc} · ${formatCents(toCents(item.valor))}`),
      items.length > 6 ? `Outras ${items.length - 6} compras incluídas no total.` : '',
      returned.length ? `↩️ Não entram, porque a loja devolveu: ${returned.map((row) => `${row.description} ${formatCents(row.cents)}`).join(', ')}.` : '',
      ...exactValues(adjusted, SOURCES[labels.source].by),
      parsed.hint,
    ].filter(Boolean);

    if (!items.length && !doubts.length && !adjusted.length) {
      return message.join('\n');
    }

    if (drafts.size >= MAX_DRAFTS) {
      drafts.delete(drafts.keys().next().value);
    }

    drafts.set(key, { code, expiresAt: now().getTime() + DRAFT_TTL, movements, source: labels.source });

    return {
      message: [
        ...message,
        `Responda *SIM* ou envie “confirmar fatura ${code}” para importar. Para desistir: “cancelar fatura ${code}”. A prévia vale 15 minutos.`,
      ].join('\n'),
      pending: { acao: 'fatura_csv', codigo: code },
    };
  }

  async function confirm(key, tag, code) {
    const draft = drafts.get(key);

    if (!draft || draft.code !== code) {
      return 'Prévia indisponível ou expirada. Envie o arquivo de novo.';
    }

    // Refaz a conta com o que está gravado agora: algo pode ter mudado desde a prévia.
    const { added, adjusted, changes, doubts, items } = await analyze(tag, draft.movements);
    const changed = items.length > 0 || adjusted.length > 0;
    const source = SOURCES[draft.source] || SOURCES.fatura;
    const done = items.length ? `Importei ${items.length} compra(s) ${source.from}` : `Acertei os valores ${source.by}`;

    doubts.forEach(({ key: id, ...doubt }) => {
      changes[`revisao/pendentes/${id}`] = { ...doubt, criadoEm: now().toISOString() };
    });
    await financeData.commit(tag, changes, changed ? { undoInfo: { importadas: added, ...(draft.source === 'extrato' ? { origem: 'extrato' } : {}) }, undoPath: UNDO_PATH } : {});
    drafts.delete(key);

    if (changed) {
      onImported();
    }

    return {
      clear: true,
      message: changed
        ? [`✅ ${done}. Para voltar atrás: *desfazer importação*.`, ...exactValues(adjusted, source.by)].join('\n')
        : 'As compras da prévia já constam no SalvaMoney ou precisam de revisão.',
      review: doubts.length > 0,
    };
  }

  async function undo(tag) {
    const record = await financeData.undo(tag, UNDO_PATH);

    if (!record) {
      return 'Não há importação recente de fatura ou de extrato para desfazer.';
    }

    const removed = Object.values(record.importadas || {}).filter((id) => record.apagados.includes(id)).length;
    const { of } = SOURCES[record.origem] || SOURCES.fatura;

    return removed
      ? `↩️ Desfiz a última importação ${of}: ${removed} compra(s) saíram dos gastos.`
      : `↩️ Desfiz a última importação ${of}. O que você anotou voltou a ficar como antes.`;
  }

  async function process(session, phone, text, media) {
    const [first, ...lines] = String(text).split(/\r?\n/);
    const command = normalizedCommand(first);
    const [, pasted] = /^(?:previa|revisar|importar) (?:(?:d[ao]|o|a|meu|minha|um|uma) )?(fatura|extrato)$/.exec(command) || [];
    const isUndo = /^desfazer (?:a )?(?:ultima )?importacao(?: (?:d[ao] |de )?(?:fatura|extrato))?$/.test(command);
    const isFile = media?.type === 'statement-ofx' || media?.type === 'invoice-csv';
    const isUnsupported = media?.type === 'file-unsupported';
    const confirmation = /^(confirmar|cancelar) fatura ([a-f0-9]{6})$/.exec(command);

    if (!pasted && !isUndo && !confirmation && !isFile && !isUnsupported) {
      return null;
    }

    if (!hasValidAccessSession(session)) {
      return 'Entre na sua conta para revisar a fatura.';
    }

    const tag = sessionTag(session);
    const key = `${phone}:${tag}`;

    for (const [owner, draft] of drafts) {
      if (draft.expiresAt <= now().getTime()) {
        drafts.delete(owner);
      }
    }

    try {
      if (isUnsupported) {
        return UNSUPPORTED[media.fileKind] || UNSUPPORTED.outro;
      }

      // O arquivo já diz o que é. A legenda só decide quando ele serviria para os dois.
      if (isFile) {
        return await previewFile(key, tag, media, /\bextrato\b/.test(command) ? 'extrato' : /\b(?:fatura|cartao)\b/.test(command) ? 'fatura' : '');
      }

      if (isUndo) {
        return await undo(tag);
      }

      if (confirmation?.[1] === 'cancelar') {
        const known = drafts.get(key)?.code === confirmation[2];

        return known && drafts.delete(key)
          ? { clear: true, message: 'Prévia cancelada.' }
          : 'Prévia indisponível ou expirada. Envie o arquivo de novo.';
      }

      if (confirmation) {
        return await confirm(key, tag, confirmation[2]);
      }

      const source = lines.join('\n').trim();

      return source ? await previewCsv(key, tag, source, pasted) : EXAMPLE;
    } catch {
      logger?.error?.('Falha ao processar prévia da fatura.');

      return 'Ocorreu uma falha ao processar a fatura. Tente novamente.';
    }
  }

  return { process };
}

module.exports = { createInvoiceImportService };
