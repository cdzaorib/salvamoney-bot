'use strict';

const { TIPOS } = require('../bank/classify');
const { merchantKey, merchantLabel, sameMerchant } = require('../bank/merchant');
const { isImported } = require('../services/transaction-store');
const { addMonthsIso } = require('./card-cycle');
const { customCategoryId, detectarCategoria, normalizeCategoryName, validCategories } = require('./categories');
const { canBeCategory, comparable, findCategory, matchesTarget, newValueOf, parseCategoryCommand, parseTarget } = require('./category-command');
const { formatCents, formatDateBr, formatMoney, normalizedCommand, parsePositiveMoney, toCents } = require('./finance-utils');
const { RULES_PATH } = require('./merchant-rules-service');
const { expenseLine, planName } = require('./review-service');
const { normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');

const OTHERS = 'Outros';
const MAX_CHOICES = 5;
const JUST_NOW_MS = 2 * 3600000;
// Nomes que não identificam um lugar: não dá para criar uma regra com eles.
const TOO_GENERIC = new Set(['boleto', 'compra', 'despesa', 'gasto', 'gasto parcelado', 'outro', 'outros', 'pagamento', 'pix']);

function hasValue(expense, value) {
  const installments = Number(expense.parcelaTotal) || 1;
  const cents = toCents(value);

  return toCents(expense.value) === cents || toCents(expense.valorBruto) === cents ||
    Math.abs(toCents(expense.value) * installments - cents) < installments;
}

function placeKey(description) {
  return merchantKey(description) || normalizeText(description);
}

function newestFirst(a, b) {
  return String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id));
}

function samePlace(expenses, { desc }) {
  return expenses.filter((expense) => placeKey(expense.desc) === placeKey(desc));
}

function countText(count) {
  return count === 1 ? '1 compra' : `${count} compras`;
}

function movedLine(expenses, category, alreadyThere) {
  const [expense] = expenses;

  if (expenses.length > 1) {
    return `Pronto ✅ ${countText(expenses.length)} agora estão em *${category}*.`;
  }

  const name = expense.parcelaId
    ? `*${planName(expense)}* (${expense.parcelaTotal}x de ${formatMoney(expense.value)})`
    : `*${expense.desc || 'Gasto'}* de ${formatDateBr(expense.date).slice(0, 5)} (${formatMoney(expense.value)})`;

  return alreadyThere ? `${name} já estava em *${category}*.` : `Pronto ✅ ${name} agora está em *${category}*.`;
}

function ruleText({ cat, natureza, nome }, index) {
  const kind = { [TIPOS.FATURA]: 'pagamento de fatura, não soma de novo', [TIPOS.GASTO]: 'gasto normal' }[natureza];

  return `${index + 1}. ${nome}: ${[cat, kind].filter(Boolean).join(' · ')}`;
}

// Aprende com as correções: muda a compra, oferece usar a mesma categoria nas próximas do
// mesmo lugar e guarda a regra só no perfil de quem corrigiu.
// `whyFixed` diz por que o valor de um gasto de conta dividida não muda por aqui.
function createCategoryLearningService({ dateUtils, financeData, logger = console, now = () => new Date(), rules, whyFixed = async () => null }) {
  const today = () => dateUtils.todayIso(now());

  // Este mês e o passado, da compra mais nova para a mais antiga.
  async function recentExpenses(tag) {
    const to = today();
    const expenses = await financeData.listExpenses(tag, { from: addMonthsIso(`${to.slice(0, 7)}-01`, -1), to });

    return expenses.filter(({ date, previsto }) => date && date <= to && !previsto)
      .sort((a, b) => b.date.localeCompare(a.date) || newestFirst(a, b));
  }

  async function customCategories(tag) {
    return (await financeData.read(tag, 'categorias')) || {};
  }

  async function installmentsOf(tag, expense) {
    if (!expense.parcelaId) {
      return [expense];
    }

    const month = `${expense.date.slice(0, 7)}-01`;
    const plan = await financeData.listExpenses(tag, {
      from: addMonthsIso(month, 1 - (Number(expense.parcelaNum) || 1)),
      to: addMonthsIso(month, (Number(expense.parcelaTotal) || 1) - (Number(expense.parcelaNum) || 1)),
    });

    return plan.filter(({ parcelaId }) => parcelaId === expense.parcelaId);
  }

  // Muda a categoria das compras (com todas as parcelas) e, se pedido, guarda a regra junto.
  async function apply(tag, expenses, category, { extra = {}, learnFrom = '', undoPath = null } = {}) {
    const items = (await Promise.all(expenses.map((expense) => installmentsOf(tag, expense)))).flat();
    const changes = {
      ...extra,
      ...(learnFrom ? rules.changesFor(learnFrom, { cat: category }) : {}),
      ...Object.fromEntries(items.map(({ path }) => [`${path}/cat`, category])),
    };

    await (undoPath ? financeData.commit(tag, changes, { undoPath }) : financeData.note(tag, changes));
  }

  function newCategory(name) {
    const nome = normalizeCategoryName(name);

    return {
      changes: { [`categorias/${customCategoryId(nome)}`]: { createdAt: now().toISOString(), nome, palavras: [normalizeText(nome)] } },
      nome,
    };
  }

  function canLearn(description) {
    const key = merchantKey(description);

    return Boolean(key) && !TOO_GENERIC.has(key);
  }

  function ruleQuestion(expense, category, { learned, others }) {
    const place = merchantLabel(expense.desc);
    const question = `${learned ? `Hoje eu coloco *${place}* em *${learned}*. ` : ''}Quando aparecer *${place}* de novo, quer que eu já coloque em *${category}*?`;

    return {
      message: others.length
        ? [question, '1. Sim', `2. Sim, e mudar também ${others.length === 1 ? 'a outra compra' : `as outras ${others.length}`} deste mês`, '3. Não, só esta'].join('\n')
        : `${question} Responda SIM ou NÃO.`,
      pending: { acao: 'categoria', cat: category, desc: expense.desc, outras: others, passo: 'regra' },
    };
  }

  // `same` são as compras no mesmo lugar, da mais nova para a mais antiga.
  async function changeExpense(tag, expense, same, { all, always, category, creation }) {
    const month = today().slice(0, 7);
    const plans = new Set();
    const pending = [expense, ...same.filter((item) => item !== expense)].filter((item) => {
      const repeated = item.parcelaId && plans.has(item.parcelaId);

      plans.add(item.parcelaId);

      return !repeated && item.cat !== category && item.date.startsWith(month);
    });
    const place = merchantLabel(expense.desc);
    const learnable = canLearn(expense.desc) && same.every(({ desc }) => placeKey(desc) === placeKey(expense.desc));
    const learnNow = always && learnable;
    const moved = all ? pending : [expense].filter(() => !learnNow);
    const others = pending.filter((item) => !moved.includes(item));
    const learned = learnable ? (await rules.load(tag)).categoryFor(expense.desc) : null;

    await apply(tag, moved, category, { extra: creation?.changes, learnFrom: learnNow ? expense.desc : '' });

    const intro = [
      ...(creation ? [`📂 Criei a categoria *${category}*.`] : []),
      ...(moved.length ? [movedLine(moved, category, expense.cat === category)] : []),
      ...(learnNow ? [`Combinado ✅ As próximas compras em *${place}* vão direto para *${category}*.`] : []),
      ...(!learnNow && learned === category ? [`As próximas compras em *${place}* já vão direto para lá.`] : []),
    ].join('\n');
    const paths = others.map(({ path }) => path);

    if (learnable && !learnNow && learned !== category) {
      const { message, pending: question } = ruleQuestion(expense, category, { learned, others: paths });

      return { message: `${intro}\n\n${message}`, pending: question };
    }

    return learnable && others.length ? {
      message: `${intro}\n\nQuer mudar também ${others.length === 1 ? 'a outra compra' : `as ${countText(others.length)}`} deste mês? Responda SIM ou NÃO.`,
      pending: { acao: 'categoria', cat: category, outras: paths, passo: 'anteriores' },
    } : { clear: true, message: intro };
  }

  async function changeFixed(tag, target, { category, creation }) {
    const fixed = Object.entries((await financeData.read(tag, 'fixos')) || {})
      .find(([, item]) => item?.desc && target.names.length && matchesTarget(item.desc, target, (value) => toCents(item.value) === toCents(value)));

    if (!fixed) {
      return null;
    }

    await financeData.note(tag, { ...creation?.changes, [`fixos/${fixed[0]}/cat`]: category });

    return `Pronto ✅ A conta fixa *${fixed[1].desc}* agora está em *${category}*.`;
  }

  async function notFound(tag, command, target, { category, creation }) {
    const name = target.names.join(' ');
    const fixed = await changeFixed(tag, target, { category, creation });

    if (fixed) {
      return fixed;
    }

    if (target.numbers.length) {
      return null;
    }

    if (command.always && command.explicit && canLearn(name)) {
      await financeData.note(tag, { ...creation?.changes, ...rules.changesFor(name, { cat: category }) });

      return `Combinado ✅ Quando aparecer *${merchantLabel(name)}*, coloco em *${category}*.`;
    }

    // "muda meu nome para João" não fala de compra nenhuma.
    return command.explicit || (!creation && command.canCreate)
      ? `Não achei nenhuma compra ${name ? `parecida com *${name}* ` : ''}${target.hasDay ? 'nesse dia' : 'neste mês nem no passado'}.`
      : null;
  }

  function findExpenses(recent, target, { justNow }) {
    if (target.names.length || target.numbers.length || target.all) {
      return recent.filter((expense) => target.onDay(expense.date) && matchesTarget(expense.desc, target, (value) => hasValue(expense, value)));
    }

    // Sem dizer qual: a última compra anotada pela própria pessoa.
    return recent.filter((expense) => !isImported(expense) && target.onDay(expense.date) &&
      (!justNow || now().getTime() - Date.parse(expense.createdAt) <= JUST_NOW_MS)).sort(newestFirst).slice(0, 1);
  }

  // O gasto mais novo com esse nome, deste mês ou do passado. "Uber 30" é o uber de R$ 30.
  async function findExpense(tag, name) {
    return findExpenses(await recentExpenses(tag), parseTarget(name, today()), {})[0] || null;
  }

  // Depois de "mudar uber para 30", "errei, foi 35" ainda fala do uber, mesmo que ele não seja o último.
  async function lastExpense(tag, recent, target) {
    const [newest] = findExpenses(recent, target, { justNow: true });
    const { criadoEm, trocas = [] } = (await financeData.lastNote(tag)) || {};
    const changed = recent.find(({ path }) => trocas.some(({ donoEm }) => donoEm === path));

    return changed && criadoEm > String(newest?.createdAt || '') && now().getTime() - Date.parse(criadoEm) <= JUST_NOW_MS ? changed : newest;
  }

  // Sem isto, "mudar uber para 30" viraria um gasto novo chamado "mudar uber para".
  async function changeValue(tag, command, value) {
    const target = parseTarget(command.target, today());
    const isLast = !target.names.length && !target.numbers.length;
    const recent = await recentExpenses(tag);
    const expense = isLast && !target.hasDay ? await lastExpense(tag, recent, target) : findExpenses(recent, target, { justNow: isLast })[0];

    if (!expense) {
      const isAnother = !isLast && !target.names.length ? `Não achei nenhum gasto de ${formatMoney(parsePositiveMoney(target.numbers[0]))}. ` : '';

      return isLast || isAnother ? `${isAnother}Qual gasto você quer corrigir? Exemplo: *mudar uber para ${command.name}*.` : null;
    }

    const reason = await whyFixed(tag, expense);

    if (reason) {
      return reason;
    }

    if (expense.parcelaId && !isImported(expense)) {
      const name = expense.desc.replace(/\s*\(\d+\/\d+x?\)$/i, '');

      return `*${name}* foi parcelado, então o valor não muda por aqui. Envie *apagar parcelas ${name}* e anote de novo: *${name} ${command.name} em ${expense.parcelaTotal}x*.`;
    }

    if (isImported(expense)) {
      return `*${expense.desc}* veio do banco, então o valor não muda por aqui. Se esse gasto não existe, envie *apagar ${target.names.join(' ') || expense.desc}*.`;
    }

    // Na conta que foi dividida e voltou inteira para quem pagou, o total da compra é o mesmo valor.
    await financeData.note(tag, { [`${expense.path}/value`]: value, ...(expense.valorBruto === undefined ? {} : { [`${expense.path}/valorBruto`]: value }) });

    return `Pronto ✅ *${expense.desc}* de ${formatDateBr(expense.date).slice(0, 5)} agora é de *${formatMoney(value)}* (antes, ${formatMoney(expense.value)}).`;
  }

  // "O uber de ontem foi trabalho", sem ter a categoria: pergunta antes de criar.
  async function suggestCategory(tag, { name, target: raw }) {
    const target = parseTarget(raw, today());
    const [expense] = target.names.length || target.numbers.length ? findExpenses(await recentExpenses(tag), target, {}) : [];
    const category = normalizeCategoryName(name);

    return expense ? {
      message: `Quer que eu crie a categoria *${category}* e coloque nela *${expense.desc}* de ${formatDateBr(expense.date).slice(0, 5)} (${formatMoney(expense.value)})? Responda *SIM* ou *NÃO*.`,
      pending: { acao: 'comando', comando: `mover ${raw} para ${category}` },
    } : null;
  }

  async function change(session, command) {
    const tag = sessionTag(session);
    const value = newValueOf(command);

    if (value) {
      return await changeValue(tag, command, value);
    }

    const custom = await customCategories(tag);
    const known = command.known && !/^show\b/i.test(command.name) ? detectarCategoria(command.name, custom) : OTHERS;
    const existing = findCategory(command.name, custom) || (known === OTHERS ? null : known);

    if (!existing && command.canSuggest) {
      return await suggestCategory(tag, command);
    }

    if (!existing && !(command.canCreate && canBeCategory(command.name))) {
      return null;
    }

    const creation = existing ? null : newCategory(command.name);
    const category = existing || creation.nome;
    const target = parseTarget(command.target, today());
    const recent = await recentExpenses(tag);
    const found = findExpenses(recent, target, command);

    if (!found.length && command.known) {
      return command.action === 'move' && /^\p{L}+$/u.test(command.name) && existing
        ? `Não achei um gasto anotado agora há pouco. Diga qual é, por exemplo: *mover uber para ${category}*.`
        : null;
    }

    if (!found.length) {
      return await notFound(tag, command, target, { category, creation });
    }

    const places = new Map();

    found.forEach((expense) => places.set(placeKey(expense.desc), [...(places.get(placeKey(expense.desc)) || []), expense]));

    const exact = places.get(merchantKey(target.names.join(' ')));
    const options = { all: target.all, always: command.always, category, creation };

    if (places.size === 1 || exact || target.all) {
      const [expense] = exact || found;

      return await changeExpense(tag, expense, target.all ? found : samePlace(recent, expense), options);
    }

    const choices = [...places.values()].slice(0, MAX_CHOICES).map(([expense]) => expense);

    return {
      message: ['Qual delas?', '', ...choices.map((expense, index) => `${index + 1}. ${expenseLine(expense)}`), '', 'Responda com o número.'].join('\n'),
      pending: {
        acao: 'categoria', caminhos: choices.map(({ path }) => path), nome: command.name, passo: 'qual', sempre: command.always,
      },
    };
  }

  async function choose(tag, pending, command) {
    const paths = Object.values(pending.caminhos || {});
    const path = /^\d$/.test(command) ? paths[Number(command) - 1] : null;

    if (!path) {
      return /^\d+$/.test(command) ? { message: `Responda com um número de 1 a ${paths.length}.` } : null;
    }

    const custom = await customCategories(tag);
    const existing = findCategory(pending.nome, custom);
    const creation = existing ? null : newCategory(pending.nome);
    const recent = await recentExpenses(tag);
    const expense = recent.find((item) => item.path === path);

    return expense
      ? await changeExpense(tag, expense, samePlace(recent, expense), {
        always: pending.sempre === true, category: existing || creation.nome, creation,
      })
      : { clear: true, message: 'Essa compra não está mais nos seus gastos.' };
  }

  async function moveOthers(tag, pending) {
    const recent = await recentExpenses(tag);
    const others = Object.values(pending.outras || {}).map((path) => recent.find((item) => item.path === path)).filter(Boolean);

    await apply(tag, others, pending.cat, { learnFrom: pending.passo === 'regra' ? pending.desc : '' });

    return others.length;
  }

  // Compras que ficaram em "Outros", juntas por lugar, da que mais pesa para a que menos pesa.
  async function uncategorized(tag) {
    const [recent, { rules: learned }] = await Promise.all([recentExpenses(tag), rules.load(tag)]);
    const kept = new Set(learned.filter(({ cat }) => cat === OTHERS).map(({ chave }) => chave));
    const places = new Map();

    recent.filter(({ cat, desc }) => (!cat || cat === OTHERS) && canLearn(desc) && !kept.has(merchantKey(desc))).forEach((expense) => {
      const key = merchantKey(expense.desc);
      const place = places.get(key) || { cents: 0, desc: expense.desc, expenses: [], key, label: merchantLabel(expense.desc) };

      place.cents += toCents(expense.value);
      place.expenses.push(expense);
      places.set(key, place);
    });

    return [...places.values()].sort((a, b) => b.cents - a.cents);
  }

  // Resolve um lugar inteiro de uma vez. A conversa e o painel usam o mesmo caminho.
  async function categorize(tag, key, name, { create = false, undoPath = null } = {}) {
    const place = (await uncategorized(tag)).find((item) => item.key === key);
    const existing = place && findCategory(name, await customCategories(tag));

    if (!place || (!existing && !(create && canBeCategory(name)))) {
      return null;
    }

    const creation = existing ? null : newCategory(name);
    const category = existing || creation.nome;

    await apply(tag, category === OTHERS ? [] : place.expenses, category, { extra: creation?.changes, learnFrom: place.desc, undoPath });

    return { category, count: place.expenses.length, label: place.label };
  }

  async function organize(session, { done = 0, intro = '', skipped = [] } = {}) {
    const tag = sessionTag(session);
    const places = (await uncategorized(tag)).filter(({ key }) => !skipped.includes(key));

    if (!places.length) {
      const nothing = skipped.length ? 'Por enquanto é só. As que você pulou continuam em *Outros*.' : 'Nenhuma compra sem categoria neste mês nem no passado. 👏';

      return { clear: true, message: [intro, done && !skipped.length ? 'Tudo organizado. 👏' : nothing].filter(Boolean).join('\n\n') };
    }

    const [place] = places;
    const options = validCategories(await customCategories(tag)).filter((label) => label !== OTHERS);

    return {
      message: [
        ...(intro ? [intro, ''] : []),
        `📂 *${place.label}*: ${countText(place.expenses.length)}, ${formatCents(place.cents)}`,
        `Em qual categoria fica? Vou usar a mesma nas próximas.${places.length > 1 ? ` (faltam ${places.length})` : ''}`,
        '',
        ...options.map((label, index) => `${index + 1}. ${label}`),
        '',
        'Responda com o número ou o nome. Para criar uma: *nova Mercado*.',
        'Se preferir: *pular*, *outros* ou *parar*.',
      ].join('\n'),
      pending: { acao: 'categoria', chave: place.key, feitas: done, passo: 'organizar', puladas: skipped },
    };
  }

  async function organizeReply(session, pending, { no, text }) {
    const tag = sessionTag(session);
    const command = normalizedCommand(text);
    const skipped = Object.values(pending.puladas || {});
    const done = Number(pending.feitas) || 0;

    if (no || /^(?:parar|para|sair|chega)$/.test(command)) {
      return { clear: true, message: 'Tudo bem. Para continuar: *organizar categorias*.' };
    }

    if (/^(?:pular|pula|proxima|proximo|nao sei)$/.test(command)) {
      return await organize(session, { done, skipped: [...skipped, pending.chave] });
    }

    const options = validCategories(await customCategories(tag)).filter((label) => label !== OTHERS);
    const created = String(text).trim().match(/^(?:nova|criar)(?: (?:a )?categoria)? (.+)$/i)?.[1];
    const name = /^\d{1,2}$/.test(command) ? options[Number(command) - 1] : created || command;

    if (!name) {
      return { message: `Responda com um número de 1 a ${options.length}, com o nome da categoria ou *pular*.` };
    }

    const result = await categorize(tag, pending.chave, name, { create: Boolean(created) });

    if (result) {
      return await organize(session, { done: done + 1, intro: `✅ *${result.label}* fica em *${result.category}*.`, skipped });
    }

    // "mercado" é resposta a esta pergunta; "resumo" ou "gastei 30" são outros assuntos.
    return canBeCategory(command) && detectarCategoria(command) !== OTHERS
      ? { message: `Você ainda não tem a categoria *${normalizeCategoryName(text)}*. Para criar, responda *nova ${command}*. Ou escolha um número da lista.` }
      : null;
  }

  async function reply(session, pending, { no, text, yes }) {
    const tag = sessionTag(session);
    const command = normalizedCommand(text);
    const others = Object.values(pending.outras || {});

    if (pending.passo === 'organizar') {
      return await organizeReply(session, pending, { no, text });
    }

    if (pending.passo === 'qual') {
      return no ? { clear: true, message: 'Tudo bem, não mudei nada.' } : await choose(tag, pending, command);
    }

    if (pending.passo === 'anteriores') {
      return no || yes
        ? { clear: true, message: yes ? `Pronto ✅ Mudei mais ${countText(await moveOthers(tag, pending))}.` : 'Certo, elas ficam como estão.' }
        : null;
    }

    if (no || command === (others.length ? '3' : '2')) {
      return { clear: true, message: 'Certo, mudei só esta.' };
    }

    const withOthers = others.length > 0 && /^(?:2|todas?|(?:sim,? )?(?:e )?(?:as outras|mud\w+|todas) ?.*)$/.test(command);

    if (!yes && !withOthers && command !== '1') {
      return null;
    }

    const count = await moveOthers(tag, withOthers ? pending : { ...pending, outras: [] });

    return {
      clear: true,
      message: [
        `Combinado ✅ As próximas compras em *${merchantLabel(pending.desc)}* vão para *${pending.cat}*.${count ? ` Mudei também mais ${countText(count)}.` : ''}`,
        'Isso vale só para o seu perfil. Para ver ou apagar: *minhas regras*.',
      ].join('\n'),
    };
  }

  async function listRules(tag) {
    return (await rules.list(tag)).filter(({ cat, natureza }) => cat || natureza).sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
  }

  async function showRules(session) {
    const list = await listRules(sessionTag(session));

    return list.length
      ? ['🧠 *O que aprendi com você*', '', ...list.map(ruleText), '', 'Para apagar uma: *esquecer regra 1*.'].join('\n')
      : 'Ainda não aprendi nenhuma regra com você. Corrija uma compra, como em *mover uber para trabalho*, e eu pergunto se vale para as próximas.';
  }

  async function forget(session, name) {
    const tag = sessionTag(session);
    const list = await listRules(tag);
    const rule = /^\d+$/.test(name) ? list[Number(name) - 1] : list.find((item) => sameMerchant(item.nome, name) || normalizeText(item.nome).includes(name));

    if (!rule) {
      return 'Não achei essa regra. Para ver todas: *minhas regras*.';
    }

    await financeData.note(tag, { [`${RULES_PATH}/${rule.id}`]: null });

    return `Regra apagada ✅ Volto a escolher a categoria de *${rule.nome}* sozinho.`;
  }

  // Categoria apagada: as regras que apontavam para ela deixam de valer.
  async function forgetCategory(session, name) {
    const tag = sessionTag(session);
    const affected = (await rules.list(tag)).filter(({ cat }) => cat && comparable(cat) === comparable(name));

    await financeData.note(tag, Object.fromEntries(affected
      .map(({ id, natureza }) => [`${RULES_PATH}/${id}${natureza ? '/cat' : ''}`, null])));
  }

  // Usada no registro manual, por áudio, foto e IA. Se a leitura falhar, vale a categoria de sempre.
  async function learnedCategory(session, description) {
    try {
      return (await rules.load(sessionTag(session))).categoryFor(description);
    } catch {
      logger.error?.('[categorias] falha ao ler as regras.');
      return null;
    }
  }

  async function process(session, text) {
    const command = parseCategoryCommand(text);

    if (!command) {
      return null;
    }

    const { acao, expiresAt, passo } = session.pendingAction || {};
    // Outra conversa espera resposta: "é lazer" pode ser a resposta dela. Estas esperam só sim ou não.
    const isYesOrNo = acao === 'categoria' && ['anteriores', 'regra'].includes(passo);

    if (command.known && !isYesOrNo && Date.parse(expiresAt) > now().getTime()) {
      return null;
    }

    const actions = {
      forget: () => forget(session, command.name),
      move: () => change(session, command),
      organize: () => organize(session),
      rules: () => showRules(session),
    };

    return await actions[command.action]();
  }

  return { categorize, findExpense, forgetCategory, learnedCategory, process, reply, uncategorized };
}

module.exports = { createCategoryLearningService };
