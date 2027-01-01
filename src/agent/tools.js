'use strict';

const { replaceFolded } = require('../ai/privacy');
const { getContext } = require('../ai/request-context');
const { HELP_TOPICS, QUESTIONS, REQUESTS, actionLines, resolveAction, spokenName } = require('../bot/ai-actions');
const { addMonthsIso } = require('../bot/card-cycle');
const { formatMoney, roundMoney, toCents } = require('../bot/finance-utils');
const { questionOf } = require('../bot/open-question');
const { takeWhen } = require('../bot/relative-date');
const { normalizeText } = require('../bot/text-utils');
const { sessionTag } = require('../bot/user-data');
const { isImported, splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { validateArgs } = require('./args');
const { calculate } = require('./calculator');
const { readText } = require('./facts');
const { NOT_UNDERSTOOD } = require('./signals');

// As ferramentas que o modelo pode chamar. Cada uma embrulha um serviço que já existe: o modelo
// escolhe a ferramenta e os argumentos; quem confere, calcula, grava e autoriza é o servidor.
//
// Regras que valem para todas:
// - A conta é sempre a da sessão de quem mandou a mensagem. Nenhuma ferramenta recebe código de
//   conta, telefone ou identificador: não há como pedir dados de outra pessoa.
// - Os argumentos passam pelo esquema antes de rodar. Valor que vai ser gravado precisa ter sido
//   escrito pela própria pessoa.
// - Nada é gravado sem a pessoa ver o que vai mudar e responder sim. A ferramenta prepara, o motor
//   de regras pergunta, e o sim é tratado por ele, uma vez só.
// - O que volta para o modelo é o mínimo para responder. Texto que só a pessoa deve ver (lista para
//   escolher, link, relatório inteiro) vai direto para ela, sem passar pelo modelo.

const MAX_TEXT = 2500;
const BANK_ITEM = '[compra do banco]';
const BANK_MONTHS = 3;
const MIN_LABEL = 3;
// Estes assuntos listam o que veio do banco e ainda nem virou gasto: o texto vai só para a pessoa.
const ONLY_FOR_THE_PERSON = new Set(['review_duplicates', 'sync_bank']);
const MAX_ITEMS = 30;
const MAX_RANGE_MONTHS = 13;
const MAX_VALUE = 100000000;
const SUCCESS = /^(?:✅|💳|🗑️|↩️)/u;
const LINK = /https?:\/\/\S+/i;
const ISO_DAY = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$';

const number = (extra = {}) => ({ exclusiveMinimum: 0, maximum: MAX_VALUE, type: 'number', ...extra });
const text = (maxLength, description) => ({ description, maxLength, type: 'string' });

function saidNumbers(said) {
  return readText(said).numbers;
}

// O valor que vai ser gravado precisa estar no que a pessoa escreveu.
function wasSaid(value, said) {
  return saidNumbers(said).some((spoken) => Math.abs(spoken - value) < 0.005);
}

function clip(value, max = MAX_TEXT) {
  const content = String(value || '');

  return content.length > max ? { cut: true, text: `${content.slice(0, max)}…` } : { cut: false, text: content };
}

const SENT_KEYS = ['description', 'enum', 'maximum', 'minimum', 'required', 'type'];

// O esquema que vai para o provedor leva só o que todos eles aceitam. Padrão de texto, tamanho
// máximo e os outros limites continuam valendo: quem confere é o servidor, em validateArgs.
function forModel(schema) {
  const sent = Object.fromEntries(SENT_KEYS.filter((key) => schema[key] !== undefined).map((key) => [key, schema[key]]));

  if (schema.format && !sent.description) {
    sent.description = schema.format;
  }

  if (schema.properties) {
    sent.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, forModel(child)]));
  }

  if (schema.items) {
    sent.items = forModel(schema.items);
  }

  return sent;
}

function createTools({
  aggregates,
  askExpense,
  balanceReport,
  categoryFor,
  customCategories = async () => ({}),
  features = {},
  financeData,
  getSession,
  memory = null,
  respond,
  runCommand,
  splitStart,
  suggestCommand,
  todayIso,
}) {
  const lines = actionLines(features);
  const questionTopics = [
    ...Object.keys(QUESTIONS).filter((topic) => topic !== 'panel' || features.webPanel === true),
    ...(features.splits && balanceReport ? ['friends_balance'] : []),
    'concept',
  ];
  const requestTypes = Object.keys(REQUESTS);

  // ----- Leitura ---------------------------------------------------------------------------

  async function panorama(_args, { session }) {
    return { data: await aggregates(session) };
  }

  async function buscarGastos({ ate, categoria, de, limite = 10, ordem = 'recentes', texto }, { session }) {
    const today = todayIso();
    const from = de || `${today.slice(0, 7)}-01`;
    const to = ate || (de ? today : addMonthsIso(`${today.slice(0, 7)}-01`, 1));

    if (from > to || addMonthsIso(from, MAX_RANGE_MONTHS) < to) {
      return { data: { erro: `Período inválido. Use datas em ordem e no máximo ${MAX_RANGE_MONTHS - 1} meses por consulta.` }, isError: true };
    }

    const wantedCategory = categoria ? normalizeText(categoria) : '';
    const wantedText = texto ? normalizeText(texto) : '';
    const matched = (await financeData.listExpenses(sessionTag(session), { from, to }))
      .filter(({ date }) => date >= from && date <= to)
      .filter(({ cat }) => !wantedCategory || normalizeText(cat || 'Outros') === wantedCategory)
      .filter(({ desc }) => !wantedText || normalizeText(desc || '').includes(wantedText));
    // A parte de uma conta dividida que ainda não foi paga não é dinheiro gasto.
    const { paidExpenses: found, pendingCommitments: unpaid } = splitExpensesByPaymentStatus(matched);
    const byCategory = {};

    found.forEach(({ cat, value }) => {
      const name = cat || 'Outros';

      byCategory[name] = byCategory[name] || { cents: 0, quantidade: 0 };
      byCategory[name].cents += toCents(value);
      byCategory[name].quantidade += 1;
    });

    // Uma lista comprida é melhor de olhar no painel: a dica, quando for a hora, sai depois da resposta.
    if (found.length > limite && getContext()) {
      getContext().assunto = 'expenses';
    }

    const sorted = [...matched].sort((a, b) => (ordem === 'maiores' ? toCents(b.value) - toCents(a.value) : String(b.date).localeCompare(String(a.date))));

    return {
      data: {
        itens: sorted.slice(0, Math.min(limite, MAX_ITEMS)).map((expense) => ({
          categoria: expense.cat || 'Outros',
          data: expense.date,
          // O que veio do banco ou da fatura pode trazer nome de terceiros: só a categoria segue.
          ...(isImported(expense) ? { origem: 'banco' } : { rotulo: String(expense.desc || '').slice(0, 60) }),
          ...(expense.parcelaId ? { parcelado: true } : {}),
          ...(unpaid.includes(expense) ? { situacao: 'a_pagar' } : {}),
          valor: roundMoney(expense.value),
        })),
        periodo: { ate: to, de: from },
        porCategoria: Object.entries(byCategory).sort(([, a], [, b]) => b.cents - a.cents)
          .map(([name, { cents, quantidade }]) => ({ categoria: name, quantidade, total: cents / 100 })),
        quantidade: found.length,
        total: found.reduce((sum, { value }) => sum + toCents(value), 0) / 100,
        ...(unpaid.length ? {
          aPagar: {
            observacao: 'Partes de contas divididas que a pessoa aceitou e ainda não pagou. Não entram no total.',
            quantidade: unpaid.length, total: unpaid.reduce((sum, { value }) => sum + toCents(value), 0) / 100,
          },
        } : {}),
      },
    };
  }

  // As descrições que vieram do banco ou da fatura podem trazer nome de terceiros. Elas saem de
  // qualquer texto que vá para o modelo; a pessoa continua vendo o texto inteiro.
  async function hideBankLabels(content, context) {
    context.bankLabels = context.bankLabels || (async () => {
      const today = todayIso();
      const expenses = await financeData.listExpenses(sessionTag(context.session), {
        from: addMonthsIso(`${today.slice(0, 7)}-01`, -BANK_MONTHS), to: addMonthsIso(today, BANK_MONTHS),
      });

      return [...new Set(expenses.filter(isImported).map(({ desc }) => String(desc || '').trim()).filter((label) => label.length >= MIN_LABEL))]
        .sort((a, b) => b.length - a.length);
    })();

    return (await context.bankLabels).reduce((result, label) => replaceFolded(result, label, BANK_ITEM), String(content || ''));
  }

  // Roda um comando do motor de regras e devolve o texto dele. Se o comando abriu uma pergunta
  // (uma lista para escolher, um "responda SIM"), o texto vai direto para a pessoa.
  async function engine(context, command, { anexar = false, onlyShow = false } = {}) {
    const { phone, session } = context;

    const before = JSON.stringify((await getSession(phone))?.pendingAction || null) + JSON.stringify((await getSession(phone))?.pendingDelete || null);
    const reply = await runCommand(session, command);

    if (reply === NOT_UNDERSTOOD || typeof reply !== 'string' || !reply.trim()) {
      return { data: { encontrado: false, motivo: 'O sistema não tem resposta pronta para isso.' } };
    }

    const after = await getSession(phone);
    const opened = JSON.stringify(after?.pendingAction || null) + JSON.stringify(after?.pendingDelete || null) !== before &&
      Boolean(after?.pendingAction || after?.pendingDelete);
    const did = SUCCESS.test(reply);

    if (opened) {
      return { data: { estado: 'aguardando_resposta_da_pessoa', observacao: 'A pergunta do sistema já foi enviada para ela.' }, did, final: reply };
    }

    if (onlyShow || LINK.test(reply)) {
      return { attachment: reply, data: { enviado: true, observacao: 'O texto do sistema vai direto para a pessoa, logo abaixo da sua resposta. Você não vê o conteúdo: diga só que está enviando.' }, did };
    }

    const { cut, text: content } = clip(await hideBankLabels(reply, context));

    return {
      ...(anexar || cut ? { attachment: reply } : {}),
      data: { resposta: content, ...(anexar || cut ? { observacao: 'O texto completo vai para a pessoa logo abaixo da sua resposta. Não repita a lista: comente em uma frase.' } : {}) },
      did,
    };
  }

  async function consultar({ anexar, assunto, assunto_ajuda: helpTopic, categoria, meses, nome, valor }, context) {
    const { said, session, text: typed } = context;

    if (assunto === 'friends_balance') {
      const report = await balanceReport(session);
      const full = typeof report === 'string' ? report : String(report?.message || '');
      const { cut, text: content } = clip(full);

      return { ...(anexar || cut ? { attachment: full } : {}), data: { resposta: content } };
    }

    if (assunto === 'concept') {
      return nome ? await engine(context, `o que é ${nome}`, { anexar }) : { data: { erro: 'Diga em "nome" o termo que a pessoa quer entender.' }, isError: true };
    }

    const resolved = resolveAction(
      { assunto: helpTopic, categoria, intent: assunto, meses, nome, valor },
      { customCategories: await customCategories(session), features, said, text: typed, today: todayIso() }
    );

    return resolved?.command
      ? await engine(context, resolved.command, { anexar, onlyShow: ONLY_FOR_THE_PERSON.has(assunto) })
      : { data: { erro: 'Esse assunto não está disponível.' }, isError: true };
  }

  function calcular({ expressao }, { facts }) {
    const result = calculate(expressao);

    if (!result.ok) {
      return { data: { erro: result.error }, isError: true };
    }

    // Cada número da conta precisa ter vindo de uma ferramenta ou da pessoa. Multiplicadores
    // pequenos (meses, parcelas, pessoas, percentuais) fazem parte de qualquer conta.
    const unknown = result.operands.filter((operand) => !(Number.isInteger(operand) && operand <= 120) && !facts.hasMoney(operand) && !facts.hasNumber(operand));

    if (unknown.length) {
      return {
        data: { erro: `Estes números não vieram de nenhuma ferramenta nem da pessoa: ${unknown.map(formatMoney).join(', ')}. Busque o dado antes de calcular.` },
        isError: true,
      };
    }

    result.operands.forEach((operand) => facts.addOperand(operand));
    facts.addNumber(result.result);

    return { data: { resultado: result.result } };
  }

  // ----- Escrita: sempre com a prévia e o sim da pessoa ------------------------------------

  async function anotarGasto({ categoria, o_que: what, valor }, { phone, said, session, text: typed }) {
    if (!wasSaid(valor, said)) {
      return { data: { erro: 'A pessoa não escreveu esse valor. Pergunte quanto foi, sem sugerir um número.' }, isError: true };
    }

    const today = todayIso();
    const desc = (spokenName(what, said) || '').slice(0, 60);
    const data = takeWhen(typed, today).date || today;

    if (!desc) {
      const asked = await askExpense(session, { ...(data === today ? {} : { data }), valor: roundMoney(valor) });

      return asked ? { data: { estado: 'falta_informacao' }, preview: asked } : { data: { erro: 'Faltou dizer com o que foi o gasto. Pergunte.' }, isError: true };
    }

    const cat = await categoryFor(session, desc, categoria);
    const value = roundMoney(valor);
    const message = [
      `Registrar este gasto? ${desc} — ${formatMoney(value)} (${cat})${data === today ? '' : ` em ${data.slice(8, 10)}/${data.slice(5, 7)}`}`,
      'Responda SIM para gravar ou CANCELAR.',
    ].join('\n');

    await respond(phone, session, { message, pendingAction: { expense: { cat, data, desc, valor: value }, tipo: 'ai_expense' } });

    return { data: { categoria: cat, data, estado: 'aguardando_confirmacao', oQue: desc, valor: value }, preview: message };
  }

  async function pedir({ categoria, dia, mes, nome, prazo, tipo, valor }, context) {
    const { facts, phone, said, session, text: typed } = context;
    // O valor de um pedido vale quando a pessoa o escreveu ou quando ele já saiu de uma ferramenta
    // nesta conversa (um total do banco de dados, o resultado da calculadora). Fora disso, é invenção.
    const fromTool = valor !== undefined && !wasSaid(valor, said) && Boolean(facts?.hasMoney(valor));

    if (valor !== undefined && !fromTool && !wasSaid(valor, said)) {
      return { data: { erro: 'A pessoa não escreveu esse valor e ele não veio de nenhuma ferramenta. Pergunte o valor a ela.' }, isError: true };
    }

    const resolved = resolveAction(
      { categoria, dia, intent: tipo, mes, nome, prazo, valor },
      { checkedValue: fromTool, customCategories: await customCategories(session), features, said, text: typed, today: todayIso() }
    );

    if (!resolved) {
      return { data: { erro: 'Esse tipo de pedido não está disponível.' }, isError: true };
    }

    // Só o comando: ele mesmo pergunta o que falta ou mostra a lista para escolher.
    if (resolved.command && !resolved.message) {
      return await engine(context, resolved.command);
    }

    // Faltou algo que o sistema não consegue completar sozinho: o modelo pergunta com as palavras dele.
    if (!resolved.command && !resolved.template) {
      return { data: { estado: 'falta_informacao', oQueFalta: resolved.message } };
    }

    const preview = await suggestCommand({ ...session, phone }, resolved);

    return { data: { estado: resolved.template ? 'falta_o_valor' : 'aguardando_confirmacao', previa: questionOf(preview) }, preview };
  }

  async function dividirConta({ meio, pessoas, somente_entre: onlyBetween, total, valores = [] }, { phone, said, session }) {
    if (!wasSaid(total, said)) {
      return { data: { erro: 'A pessoa não escreveu esse total. Pergunte o valor da conta.' }, isError: true };
    }

    const amount = (value) => String(roundMoney(value)).replace('.', ',');
    const parts = valores.filter(({ pessoa }) => pessoas.includes(pessoa)).map(({ pessoa, valor }) => `${pessoa} ${amount(valor)}`);
    const synthetic = [
      `dividir ${amount(total)}`,
      { cartao: 'no cartão', debito: 'no débito', pix: 'no pix' }[meio] || '',
      onlyBetween ? 'somente entre' : 'com',
      pessoas.join(' e '),
      parts.length ? `, ${parts.join(', ')}` : '',
    ].filter(Boolean).join(' ');
    const started = await splitStart(session, synthetic);

    if (!started) {
      return { data: { erro: 'Não consegui montar essa divisão. Confira os nomes: precisam ser de amigos já adicionados.' }, isError: true };
    }

    const preview = await respond(phone, session, started);

    return started.pendingAction
      ? { data: { estado: 'aguardando_confirmacao', previa: questionOf(preview) }, preview }
      : { data: { resposta: clip(preview).text } };
  }

  // ----- Definições ------------------------------------------------------------------------

  const tools = [
    {
      description: 'Visão geral dos números da pessoa hoje: quanto ela pode gastar até o próximo salário, total e maiores categorias do mês, orçamento, meta de guardar, metas com nome, parcelas dos próximos meses, assinaturas e saldo com amigos. Use em perguntas abertas sobre a situação financeira dela. Valores em reais. Em `previsao`, cada valor traz a sua `natureza`: observado (lido no banco), informado (dito pela pessoa), calculado (conta feita com o que ela informou) ou previsto (estimativa pelo ritmo de gastos dos últimos dias). Um valor previsto é estimativa: diga isso ao citá-lo, e nunca o apresente como saldo.',
      handler: panorama,
      name: 'panorama',
      parameters: { additionalProperties: false, properties: {}, type: 'object' },
    },
    {
      description: 'Gastos anotados em um período: total, total por categoria e os lançamentos. Use para "quanto gastei com X", "quais foram meus maiores gastos" e para comparar meses (uma chamada por mês). Sem datas, vale o mês atual.',
      handler: buscarGastos,
      name: 'buscar_gastos',
      parameters: {
        additionalProperties: false,
        properties: {
          ate: { description: 'Último dia, AAAA-MM-DD.', format: 'AAAA-MM-DD', pattern: ISO_DAY, type: 'string' },
          categoria: text(40, 'Nome exato de uma categoria, como Alimentação ou Transporte.'),
          de: { description: 'Primeiro dia, AAAA-MM-DD.', format: 'AAAA-MM-DD', pattern: ISO_DAY, type: 'string' },
          limite: { description: 'Quantos lançamentos devolver (padrão 10).', maximum: MAX_ITEMS, minimum: 1, type: 'integer' },
          ordem: { enum: ['recentes', 'maiores'], type: 'string' },
          texto: text(40, 'Palavra que aparece na descrição do gasto, como "ifood" ou "uber".'),
        },
        type: 'object',
      },
    },
    {
      description: [
        'Resposta pronta do sistema sobre um assunto, com os cálculos dele. Assuntos:',
        ...lines.questions,
        ...(questionTopics.includes('friends_balance') ? ['friends_balance: quanto os amigos devem para a pessoa e quanto ela deve a eles'] : []),
        'concept: explicação de um termo de finanças, como CDI ou reserva de emergência (nome)',
        'Com "anexar" verdadeiro, o texto completo do sistema vai para a pessoa junto com a sua resposta: use quando ela pedir para ver a lista ou o relatório.',
      ].join('\n'),
      handler: consultar,
      name: 'consultar',
      parameters: {
        additionalProperties: false,
        properties: {
          anexar: { type: 'boolean' },
          assunto: { enum: questionTopics, type: 'string' },
          assunto_ajuda: { enum: HELP_TOPICS, type: 'string' },
          categoria: text(40),
          meses: { maximum: 600, minimum: 1, type: 'integer' },
          nome: text(40),
          valor: number(),
        },
        required: ['assunto'],
        type: 'object',
      },
    },
    {
      description: 'Faz uma conta exata. Use sempre que precisar somar, subtrair, multiplicar, dividir ou tirar percentual de valores que as ferramentas devolveram ou que a pessoa escreveu. Exemplos: "3200 - 2850", "(450 + 120) / 3", "1800 * 15%".',
      handler: calcular,
      name: 'calcular',
      parameters: {
        additionalProperties: false,
        properties: { expressao: text(160, 'Só números, + - * / e parênteses.') },
        required: ['expressao'],
        type: 'object',
      },
    },
    {
      description: 'Prepara a anotação de um gasto que a pessoa contou e que ainda não foi anotado. O valor precisa ter sido escrito por ela. O sistema mostra o que vai gravar e espera o sim dela: nada é gravado nesta chamada.',
      handler: anotarGasto,
      name: 'anotar_gasto',
      parameters: {
        additionalProperties: false,
        properties: {
          categoria: text(40, 'Só se a pessoa disse a categoria.'),
          o_que: text(60, 'Com o que foi o gasto, usando as palavras dela.'),
          valor: number(),
        },
        required: ['valor', 'o_que'],
        type: 'object',
      },
    },
    {
      description: [
        'Prepara uma mudança nos dados da pessoa. O sistema confere, mostra o que vai mudar e espera o sim dela: nada é gravado nesta chamada. Tipos:',
        ...lines.requests,
        'Preencha só o que a pessoa disse. Valores, nomes e datas precisam ter vindo dela.',
      ].join('\n'),
      handler: pedir,
      name: 'pedir',
      parameters: {
        additionalProperties: false,
        properties: {
          categoria: text(40),
          dia: { maximum: 31, minimum: 1, type: 'integer' },
          mes: { maximum: 12, minimum: 1, type: 'integer' },
          nome: text(40),
          prazo: { description: 'Mês limite, AAAA-MM.', format: 'AAAA-MM', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', type: 'string' },
          tipo: { enum: requestTypes, type: 'string' },
          valor: number(),
        },
        required: ['tipo'],
        type: 'object',
      },
    },
    ...(features.splits && features.friends && splitStart ? [{
      description: 'Prepara a divisão de uma conta com amigos já adicionados. O total precisa ter sido escrito pela pessoa. O sistema mostra quanto fica para cada um e espera o sim dela.',
      handler: dividirConta,
      name: 'dividir_conta',
      parameters: {
        additionalProperties: false,
        properties: {
          meio: { enum: ['pix', 'debito', 'cartao'], type: 'string' },
          pessoas: { items: text(40), maxItems: 10, type: 'array' },
          somente_entre: { description: 'Verdadeiro quando a pessoa não entra na divisão.', type: 'boolean' },
          total: number({ maximum: 1000000 }),
          valores: {
            items: {
              additionalProperties: false,
              properties: { pessoa: text(40), valor: number({ maximum: 1000000 }) },
              required: ['pessoa', 'valor'],
              type: 'object',
            },
            maxItems: 10,
            type: 'array',
          },
        },
        required: ['total', 'pessoas'],
        type: 'object',
      },
    }] : []),
    ...(memory ? memory.tools : []),
  ];
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  // O que o modelo recebe: nome, descrição e esquema. Sempre na mesma ordem, para o começo do
  // pedido ser igual entre pessoas e poder ficar em cache no provedor.
  function definitions() {
    return tools.map(({ description, name, parameters }) => ({ description, name, parameters: forModel(parameters) }));
  }

  // Sempre devolve { data, isError?, did?, attachment?, final?, preview? }. Erro de ferramenta
  // não derruba a conversa: volta para o modelo como resultado com erro.
  async function run(call, context) {
    const tool = byName.get(call?.name);

    if (!tool) {
      return { data: { erro: `A ferramenta "${String(call?.name).slice(0, 40)}" não existe.` }, isError: true };
    }

    if (call.invalid) {
      return { data: { erro: 'Os argumentos não vieram em JSON válido. Envie de novo.' }, isError: true };
    }

    const checked = validateArgs(tool.parameters, call.args);

    if (!checked.ok) {
      return { data: { erro: `Argumentos inválidos: ${checked.errors.join('; ')}.` }, isError: true };
    }

    try {
      return await tool.handler(checked.value, context);
    } catch (err) {
      context.logger?.warn?.('[agente] ferramenta falhou', { ferramenta: tool.name });

      return { data: { erro: 'Não consegui consultar isso agora. Diga à pessoa que houve uma falha e que ela pode tentar de novo.' }, isError: true };
    }
  }

  return { definitions, run };
}

module.exports = { createTools, forModel, wasSaid };
