'use strict';

const { parsearGasto } = require('../expense-parser');
const { nameMatches } = require('./annual-expense');
const { isBillName, isMonthlyName } = require('./bill-names');
const { invoiceOf } = require('./card-bill-name');
const { saysNoName } = require('./category-command');
const { VALUE_SLOT } = require('./command-builder');
const { formatDateBr, formatShort, fromCents, plainValue, toCents } = require('./finance-utils');
const { debtLabel } = require('./financial-planner');
const { paidCommand } = require('./free-balance-service');
const { amountsOf, capitalized, changedText, money } = require('./last-record');
const { planName } = require('./review-service');
const { SIM } = require('./suggestions');
const { normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');
const { readChange, readNotSpent } = require('./value-fix');

const JUST_NOW_MS = 2 * 60 * 60 * 1000;
const ANSWER_MINUTES = 10;
const EXPENSES = 'gastos';
const ONE_OFFS = 'contasAvulsas';

// "Gasto fixo aluguel" e "conta a pagar boleto" dizem em qual lista está. `as` é como pedir por essa lista.
const LISTS = [
  { as: 'gasto fixo', node: 'fixos', pattern: /^(?:(?:gasto|conta|despesa) )?fix[oa] (?:d[aeo] )?/ },
  { as: 'despesa anual', node: 'despesasAnuais', pattern: /^(?:despesa|conta) anual (?:d[aeo] )?/ },
  { as: 'conta a pagar', node: ONE_OFFS, pattern: /^conta a pagar (?:d[aeo] )?/ },
  { as: 'dívida', node: 'perfilFinanceiro/dividas', pattern: /^divida (?:(?:d[aeo]|com|n[oa]) )?(?:[oa] )?/ },
  { as: 'gasto', node: EXPENSES, pattern: /^(?:gasto|compra|despesa) (?:(?:com|d[aeo]|n[oa]|em) )?(?:[oa] )?/ },
];

// O que já tem o próprio comando: `$v` é o valor e `$1`, o nome.
const OWN_COMMANDS = [
  [/^orcamento(?: (?:do mes|mensal))?$/, 'definir orçamento $v'],
  [/^(?:salario|renda)(?: mensal)?$/, 'recebo $v'],
  [/^saldo(?: (?:da|na|em) conta| (?:do|no) banco)?$/, 'tenho $v na conta'],
  [/^reserva(?: de emergencia)?$/, 'minha reserva é $v'],
  [/^meta(?: (?:do mes|mensal|de economia|de guardar|por mes))?$/, 'quero guardar $v por mês'],
  [/^meta (?:(?:d[aeo]|para [ao]?) )?(.+)$/, 'mudar meta $1 para $v'],
  [/^(?:limite|alerta)(?: (?:de gastos?|do mes|mensal))?$/, 'limite de $v'],
  [/^(?:limite|alerta) (?:d[aeo]|para|em|com) (?!cartao|credito)(.+)$/, 'limite de $v para $1'],
  [/^fatura$/, 'minha fatura está em $v'],
  [/^fatura d[aeo] (?:cartao (?:d[aeo] )?)?(.+)$/, 'minha fatura do $1 está em $v'],
];

// "Mudar aluguel" e "corrigir o valor da luz": só falta o valor novo.
const NO_VALUE = /^(?:(?:quero|queria|preciso|vou|como) )?(?:mud|alter|corrig|corrij|atualiz|ajust|edit)\w+ (?:[oa] )?(?:(?:valor|preco) )?(?:d[aeo] )?(?:(?:[oa]|meu|minha) )?(\D{2,40})$/;

// "Meu aluguel é 950" já é um jeito de cadastrar a conta.
const MINE = /^\s*(?:meu|minha)\s/i;

const isCalled = (desc, name) => normalizeText(desc) === name || nameMatches(desc, name) || nameMatches(name, desc);

// O nome como a pessoa escreveu, com os acentos.
function asTyped(text, name) {
  const words = String(text).normalize('NFC').split(/[\s,.;:!]+/);

  return name.split(' ').map((word) => (words.find((typed) => normalizeText(typed) === word) || word).toLowerCase()).join(' ');
}

function readTarget(name) {
  const list = LISTS.find(({ pattern }) => pattern.test(name));

  return { list, name: list ? name.replace(list.pattern, '') : name };
}

function ownCommand({ name, value }) {
  const [pattern, command] = OWN_COMMANDS.find(([item]) => item.test(name)) || [];

  return pattern ? command.replace('$v', value ? plainValue(value) : VALUE_SLOT).replace('$1', name.match(pattern)[1] || '') : '';
}

// Muda pelo nome o que o bot já conhece: "alterar o aluguel para 950", "a netflix subiu para 55" e "o boleto
// veio 350". Sem isto, essas frases virariam gastos novos. Também responde a quem conta o que não pagou.
function createCorrectionService({
  balanceLine = async () => '', categories, dateUtils, financeData, findOpenBill, lastSaved = async () => null, now = () => new Date(), runCommand,
  // Por que o valor de um gasto não muda por aqui: ele é parte de uma conta dividida.
  whyFixed = async () => null,
}) {
  const isFresh = (at) => now().getTime() - Date.parse(at) <= JUST_NOW_MS;

  // ─── O QUE TEM ESSE NOME ────────────────────────────────
  async function findBills(session, name) {
    const [fixed, annual, debts] = await financeData.readAll(sessionTag(session), ['fixos', 'despesasAnuais', 'perfilFinanceiro/dividas']);
    const open = await findOpenBill(session, name);
    const listed = (node, items, nameOf) => Object.entries(items || {}).filter(([, record]) => record && isCalled(nameOf(record), name))
      .map(([id, record]) => ({ called: nameOf(record), node, path: `${node}/${id}`, record }));
    const found = [
      ...listed('fixos', fixed, ({ desc }) => desc),
      ...listed('despesasAnuais', annual, ({ nome }) => nome),
      ...listed('perfilFinanceiro/dividas', debts, ({ tipo }) => debtLabel(tipo)),
      ...(open ? [{ called: open.desc, node: ONE_OFFS, path: `${ONE_OFFS}/${open.id}`, record: { desc: open.desc, valor: fromCents(open.cents) } }] : []),
    ];
    const exact = found.filter(({ called }) => normalizeText(called) === name);

    return (exact.length ? exact : found).map((bill) => {
      const [{ path: field, title, value } = {}] = amountsOf([{ c: bill.path, de: bill.record, para: null }]);

      return { ...bill, field, title, value };
    });
  }

  async function findExpense(session, { name, wrong }) {
    const expense = await categories.findExpense(sessionTag(session), `${name}${wrong ? ` ${plainValue(wrong)}` : ''}`);

    return expense && { called: expense.desc, expense, node: EXPENSES, path: expense.path, title: `o gasto *${expense.desc}* de ${formatDateBr(expense.date).slice(0, 5)}`, value: expense.value };
  }

  // Entre a conta e o gasto com o mesmo nome, vale o que a pessoa acabou de anotar.
  async function justNoted(session, items) {
    const { criadoEm, trocas = [] } = (await financeData.lastNote(sessionTag(session))) || {};
    const fresh = items.filter(({ expense, path }) => (expense && isFresh(expense.createdAt)) ||
      (isFresh(criadoEm) && trocas.some(({ c, donoEm }) => c === path || donoEm === path)));

    return fresh.length === 1 ? fresh : items;
  }

  // ─── MUDAR ──────────────────────────────────────────────
  async function apply(session, phone, { called, field, node, title, value: old }, { value, wrong }, { isToPay = false } = {}) {
    if (node === EXPENSES) {
      return await categories.process(session, `mudar ${called}${wrong ? ` ${plainValue(wrong)}` : ''} para ${plainValue(value)}`);
    }

    await financeData.note(sessionTag(session), { [field]: value });

    const paid = isToPay && paidCommand({ cents: toCents(value), desc: called, tipo: 'conta' });

    return [changedText(title, value, old), await balanceLine(session, phone), paid && `Quando pagar, envie *${paid}*.`].filter(Boolean).join('\n');
  }

  function which(items, { value }) {
    return {
      message: [
        `Qual deles passa a ser *${money(value)}*?`,
        ...items.map(({ title, value: old }, index) => `*${index + 1}* - ${capitalized(title)}, hoje em ${money(old)}`),
        'Responda o número.',
      ].join('\n'),
      pending: {
        acao: 'opcao',
        opcoes: items.map(({ called, node }) => ({ comando: `mudar ${LISTS.find((list) => list.node === node).as} ${called.toLowerCase()} para ${plainValue(value)}` })),
        validadeMin: ANSWER_MINUTES,
      },
    };
  }

  // Uma conta de todo mês que ainda não está guardada: quem pergunta o dia dela é o `monthly-bills`.
  async function notFound(session, phone, typed, { kind, value }) {
    const amount = plainValue(value);
    const missing = `Não achei *${typed}* nas suas contas.`;
    const asked = isMonthlyName(typed) ? await runCommand(phone, session, `meu ${typed} é ${amount}`) : null;

    if (asked) {
      return kind === 'conta' ? asked : `${missing} ${asked}`;
    }

    return isBillName(typed)
      ? `${missing} Para eu separar esse dinheiro, envie com o dia: *conta a pagar ${typed} ${amount} dia 28*.\nSe já pagou: *paguei ${typed} ${amount}*.`
      : `Não achei *${typed}* nos seus gastos nem nas suas contas.\nSe for um gasto novo, envie *${typed} ${amount}*. Se for uma conta de todo mês: *gasto fixo ${typed} ${amount} dia 10*.`;
  }

  // "O mercado foi 60", logo depois de "mercado 50": pode ser o valor certo ou outra compra.
  async function askIfSame(session, text, { name, value }) {
    const found = await findExpense(session, { name });
    const { expense } = found || {};
    const other = expense && isFresh(expense.createdAt) && toCents(expense.value) !== toCents(value) && parsearGasto(text, dateUtils.todayIso(now()));
    const reason = other ? await whyFixed(sessionTag(session), expense) : null;

    if (reason) {
      return `${reason}\nSe foi outra compra, é só me dizer o valor primeiro, como *${plainValue(value)} de ${asTyped(text, name)}*.`;
    }

    return other ? {
      message: [
        `Você acabou de anotar *${planName(expense)}*, ${expense.parcelaId ? `${expense.parcelaTotal}x de ` : ''}${money(expense.value)}. E esse valor de ${money(value)}?`,
        `*1* - É o valor certo: mudo para ${money(value)}`,
        '*2* - É outra compra: anoto também',
      ].join('\n'),
      pending: {
        acao: 'opcao',
        opcoes: [
          { comando: `mudar gasto ${planName(expense).toLowerCase()} para ${plainValue(value)}`, palavras: 'mud\\w+|cert[oa]|corrig\\w+|corret[oa]' },
          { gasto: other, palavras: 'outr[oa]|nov[oa]|tambem|mais um[a]?|as duas|os dois' },
        ],
        validadeMin: ANSWER_MINUTES,
      },
    } : null;
  }

  async function process(session, phone, text) {
    const change = readChange(text);

    if (!change?.name) {
      return null;
    }

    const { kind, value } = change;
    const command = ownCommand(change);

    if (command) {
      // "Meu saldo é 2500" já é o comando.
      return ['conta', 'foi', 'veio'].includes(kind) || normalizeText(command) === normalizeText(text).trim() ? null : await runCommand(phone, session, command);
    }

    const { list, name } = readTarget(change.name);

    if (saysNoName(name, dateUtils.todayIso(now()))) {
      return null;
    }

    if (kind === 'foi') {
      return await askIfSame(session, text, { name, value });
    }

    const bills = (await findBills(session, name)).filter(({ node }) => !list || node === list.node);

    if (kind === 'veio') {
      const [open] = bills.filter(({ node }) => node === ONE_OFFS);

      return open ? await apply(session, phone, open, change, { isToPay: true }) : await askIfSame(session, text, { name, value });
    }

    // Quem diz que a conta subiu não fala do que já pagou.
    const expense = (list && list.node !== EXPENSES) || (bills.length && ['agora', 'conta'].includes(kind)) ? null : await findExpense(session, { ...change, name });
    const isMeant = ({ expense: noted }) => !noted || ['correcao', 'pedido'].includes(kind) || isFresh(noted.createdAt);
    const found = await justNoted(session, [...bills, expense].filter((item) => item && isMeant(item)));

    if (!found.length) {
      return kind === 'conta' && (!isBillName(name) || (MINE.test(text) && isMonthlyName(name))) ? null : await notFound(session, phone, asTyped(text, name), change);
    }

    return found.length > 1 ? which(found, change) : await apply(session, phone, found[0], change, { isToPay: found[0].node === ONE_OFFS });
  }

  async function askNewValue(session, text) {
    const [, said] = normalizeText(text).trim().replace(/[?!.]+$/, '').match(NO_VALUE) || [];
    const own = said && ownCommand({ name: said });

    if (!said || own) {
      return own ? { message: 'Qual é o novo valor? Responda só o número.', pending: { acao: 'valor', comando: own } } : null;
    }

    const { list, name } = readTarget(said);
    const bills = (await findBills(session, name)).filter(({ node }) => !list || node === list.node);
    const noted = bills.length || (list && list.node !== EXPENSES) ? null : await findExpense(session, { name });
    const [found, another] = noted ? [noted] : bills;

    if (!found && isMonthlyName(name)) {
      const typed = asTyped(text, name);

      return `Não achei *${typed}* nas suas contas. Para cadastrar, envie com o valor e o dia: *${typed} 900 todo dia 10*.`;
    }

    const reason = found?.expense && !another ? await whyFixed(sessionTag(session), found.expense) : null;

    if (reason) {
      return reason;
    }

    return found && !another ? {
      message: `${capitalized(found.title)}: hoje em *${money(found.value)}*. Qual é o novo valor?`,
      pending: { acao: 'valor', comando: `mudar ${LISTS.find(({ node }) => node === found.node).as} ${found.called.toLowerCase()} para ${VALUE_SLOT}` },
    } : null;
  }

  // ─── O QUE NÃO ACONTECEU ────────────────────────────────
  // "Não paguei a luz" tira o pagamento anotado neste mês, ou confirma que a conta continua para pagar.
  async function notSpent(session, phone, text) {
    const said = readNotSpent(text);

    if (!said) {
      return null;
    }

    if (said.nothing) {
      const last = await lastSaved(session);

      return last?.isExpense
        ? `Certo, não anoto nada novo. Se foi sobre ${last.title}, envie *desfazer* e eu tiro.`
        : 'Boa! 👏 Então não anoto nada. Para ver quanto ainda dá para gastar: *quanto posso gastar?*';
    }

    const { isBill, name, value } = said;

    if (!name) {
      return isBill ? 'Certo. De qual conta você está falando? Conte com o nome, assim: *não paguei a luz*.' : null;
    }

    const today = dateUtils.todayIso(now());
    const { expense } = (await findExpense(session, { name, wrong: value })) || {};

    if (expense && (expense.date.slice(0, 7) === today.slice(0, 7) || isFresh(expense.createdAt))) {
      const isNew = isFresh(expense.createdAt);
      const command = expense.parcelaId
        ? `apagar ${isNew ? '' : 'parcelas '}${planName(expense)}`
        : `apagar ${expense.desc.toLowerCase()} ${plainValue(expense.value)}`;

      return isNew ? { again: command } : {
        message: `Quer tirar o gasto *${expense.desc}*, ${money(expense.value)}, de ${formatDateBr(expense.date).slice(0, 5)}? ${SIM}`,
        pending: { acao: 'opcao', opcoes: [{ comando: command }], validadeMin: ANSWER_MINUTES },
      };
    }

    const typed = asTyped(text, name);
    const cards = Object.values((await financeData.read(sessionTag(session), 'cartoes')) || {}).filter((card) => card?.apelido);
    const card = isBill ? invoiceOf(name, cards) : null;

    if (card !== null) {
      return `Certo, não tenho nenhum pagamento dessa fatura anotado. Quando pagar, me conte: *paguei a fatura${card ? ` do ${card.toLowerCase()}` : ''} 800*.`;
    }

    const [bill] = isBill ? (await findBills(session, name)).filter(({ node }) => [ONE_OFFS, 'fixos'].includes(node)) : [];

    if (bill) {
      const paid = paidCommand({ cents: toCents(bill.value), desc: bill.called, tipo: 'conta' });

      return [`Certo, *${bill.called}* continua nas suas contas a pagar: ${formatShort(toCents(bill.value))}.`, paid && `Quando pagar, envie *${paid}*.`].filter(Boolean).join('\n');
    }

    return `Certo. Não tenho nenhum ${isBill ? 'pagamento' : 'gasto'} de *${typed}* anotado${isBill ? ' neste mês' : ''}.`;
  }

  return { askNewValue, notSpent, process };
}

module.exports = { createCorrectionService };
