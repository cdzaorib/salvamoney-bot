'use strict';

const { selectOptions } = require('../research/investment-catalog');
const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { DEFAULT_GROUP } = require('../services/user-service');
const { MESES } = require('./date-utils');
const { formatMoney, fromCents, normalizedCommand, toCents } = require('./finance-utils');
const { allocation, buildPlan, incomeInfo } = require('./financial-planner');
const { AMOUNT_TEXT, parseAmount, parseSimulation, simulationMessage } = require('./investment-simulator');
const { classifyExpense } = require('./merchants');
const { frame } = require('./personality-service');
const { normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');

// Plano do salário, dinheiro extra e registro de entradas. Tudo determinístico:
// os números vêm do perfil e dos gastos do próprio usuário, sem IA e sem taxa "do dia".

const SALARY_WORD = '(?:salario|pagamento|holerite|pro-?labore|ordenado)';
const EXTRA_WORD = '(?:13o salario|13º salario|13 salario|decimo terceiro salario|13o|13º|decimo terceiro|bonus|bonificacao|plr|ppr|participacao nos lucros|restituicao do imposto de renda|restituicao do ir|restituicao|ferias|comissao|premio|heranca|rescisao|fgts|freelance|freela|bico|renda extra|dinheiro extra|extra|reembolso)';
const ARRIVED = '(?:recebi|caiu|chegou|entrou|saiu|pingou)';
const PAYMENT_WORDS = /^(?:pix|transferencia|ted|doc|deposito|dinheiro|grana|adiantamento|vale|aluguel|pensao|mesada|aposentadoria|beneficio|bolsa|auxilio|seguro|cashback|troco|venda|vendas|dividendos|rendimentos?|juros|diaria|diarias|gorjeta|gorjetas|comissoes|pagamento|salario)\b/;
// "recebi a fatura de 1200" é conta a pagar, não entrada.
const BILL_WORDS = /\b(?:conta|contas|boleto|boletos|fatura|faturas|multa|multas|cobranca|nota|notas|carne|iptu|ipva|aviso|notificacao|imposto)\b/;
const EXTRA_LABELS = {
  '13 salario': '13º salário',
  '13o': '13º salário',
  '13o salario': '13º salário',
  '13º': '13º salário',
  '13º salario': '13º salário',
  bico: 'bico',
  bonificacao: 'bonificação',
  bonus: 'bônus',
  comissao: 'comissão',
  'decimo terceiro': '13º salário',
  'decimo terceiro salario': '13º salário',
  'dinheiro extra': 'dinheiro extra',
  extra: 'dinheiro extra',
  ferias: 'férias',
  fgts: 'FGTS',
  freela: 'freela',
  freelance: 'freela',
  heranca: 'herança',
  'participacao nos lucros': 'PLR',
  plr: 'PLR',
  ppr: 'PPR',
  premio: 'prêmio',
  reembolso: 'reembolso',
  'renda extra': 'renda extra',
  rescisao: 'rescisão',
  restituicao: 'restituição do IR',
  'restituicao do imposto de renda': 'restituição do IR',
  'restituicao do ir': 'restituição do IR',
};
const EXTRA_NOTES = {
  '13º salário': '🗓️ Janeiro costuma trazer IPTU, IPVA e material escolar: vale separar uma parte para isso.',
  FGTS: '🗓️ O FGTS funciona como uma reserva forçada: ao sacar, dê a ele o mesmo cuidado — dívida cara e reserva primeiro.',
  férias: '🗓️ Depois das férias o salário seguinte costuma vir menor: guarde uma parte para esse mês.',
  herança: '🗓️ Valor grande não tem pressa: deixe em algo seguro e de resgate rápido enquanto decide com calma.',
  rescisão: '🗓️ Rescisão é o seu salário dos próximos meses: priorize a reserva antes de qualquer outra coisa.',
};
const DEBT_LABELS = { cartao: 'cartão', emprestimo: 'empréstimo', outra: 'dívida' };
const BUCKETS = [
  { emoji: '🧯', key: 'dividas', label: 'Quitar dívidas caras' },
  { emoji: '🛟', key: 'reserva', label: 'Reserva de emergência' },
  { emoji: '🎯', key: 'metas', label: 'Metas de curto prazo' },
  { emoji: '📈', key: 'investimentos', label: 'Investimentos' },
  { emoji: '🎉', key: 'livre', label: 'Uso livre' },
];
const ESSENTIAL_CATEGORIES = new Set(['moradia', 'saude', 'educacao']);
const ESSENTIAL_SUBS = new Set(['Mercado', 'Combustível', 'Transporte público', 'Estacionamento e pedágio']);
const EDUCATIONAL_NOTE = 'Orientação educativa, não é recomendação individual de investimento.';
const INCOME_YES = /^(sim|s|isso|e|e sim|e meu salario|e o meu salario|e o salario|salario|foi|foi sim|foi salario|pode|ok|claro|certo|confirmar|confirmo|yes)$/;
const INCOME_EXTRA = /^(extra|foi extra|e extra|dinheiro extra|renda extra|outra coisa|outro|nao e salario|nao foi salario|nao,? foi extra|nao,? e extra)$/;
const INCOME_NO = /^(nao|n|cancelar|cancela|desistir|deixa|deixa pra la|nenhum|nada)$/;
const SALARY_DUPLICATE_DAYS = 3;

function money(value) {
  return formatMoney(value);
}

// "200" ou "200,50": formato usado nos exemplos de comando.
function plainAmount(value) {
  const cents = toCents(value);

  return cents % 100 === 0 ? String(cents / 100) : fromCents(cents).toFixed(2).replace('.', ',');
}

function percentOf(part, total) {
  return total > 0 ? `${Math.round((part / total) * 100)}%` : '0%';
}

function amountFrom(match, index) {
  return match && match[index] ? parseAmount(match[index]) : null;
}

function cleanCommand(text) {
  return normalizedCommand(text).replace(/[,;:]+(?=\s|$)/g, '').replace(/\s+/g, ' ').trim();
}

// Recupera o trecho com os acentos originais quando o texto e o comando têm o mesmo tamanho.
function originalFragment(text, fragment) {
  const display = String(text || '').trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
  const command = normalizeText(display);
  const index = command.indexOf(fragment);

  return display.length === command.length && index >= 0 ? display.slice(index, index + fragment.length).toLowerCase() : fragment;
}

// Interpreta mensagens sobre salário, dinheiro extra e simulações.
function parseSalaryCommand(text) {
  const command = cleanCommand(text);
  let match;

  if (!command || command.length > 160) {
    return null;
  }

  if (/^(minhas entradas|minhas receitas|entradas do mes|entradas deste mes|entradas desse mes|quanto (eu )?recebi (esse|este|neste|nesse) mes|quanto entrou (esse|este|neste|nesse) mes)$/.test(command)) {
    return { action: 'incomes' };
  }

  if (/^(apagar|remover|excluir|desfazer|cancelar)\s+(a\s+)?(ultima\s+)?entrada$/.test(command)) {
    return { action: 'undo_income' };
  }

  if (/^(?:meu\s+)?plano\s+(?:do|de|para o|pro|para)\s+(?:meu\s+)?(?:salario|pagamento)$/.test(command) ||
    /^(?:como|onde|em que|no que)\s+(?:eu\s+)?(?:devo\s+|posso\s+|deveria\s+)?(?:investir|dividir|usar|gastar|organizar|distribuir|aplicar|separar|aproveitar|administrar)\s+(?:melhor\s+)?(?:o\s+)?(?:meu\s+)?(?:salario|pagamento)(?:\s+todo mes)?$/.test(command) ||
    /^o que\s+(?:eu\s+)?(?:faco|fazer|devo fazer|faria)\s+com\s+(?:o\s+)?(?:meu\s+)?(?:salario|pagamento)$/.test(command) ||
    /^(?:dividir|organizar|planejar|distribuir|investir)\s+(?:o\s+)?(?:meu\s+)?(?:salario|pagamento)$/.test(command) ||
    /^(?:me\s+)?(?:ajuda|ajude)\s+(?:a\s+)?(?:investir|dividir|organizar|planejar)\s+(?:o\s+)?(?:meu\s+)?salario$/.test(command) ||
    /^quanto\s+(?:eu\s+)?(?:devo|posso|deveria)\s+(?:investir|guardar|poupar)\s+do\s+(?:meu\s+)?salario$/.test(command)) {
    return { action: 'salary', amount: null, received: false };
  }

  match = command.match(new RegExp(`^(?:ja\\s+)?${ARRIVED}\\s+(?:o\\s+|meu\\s+)?${SALARY_WORD}(?:\\s+(?:hoje|agora|ontem))?(?:\\s+(?:de\\s+|no valor de\\s+)?(${AMOUNT_TEXT}))?$`)) ||
    command.match(new RegExp(`^(?:o\\s+|meu\\s+)?(?:salario|pagamento)\\s+(?:ja\\s+)?(?:caiu|chegou|entrou|saiu|pingou)(?:\\s+(?:hoje|agora|ontem))?(?:\\s+(?:de\\s+|no valor de\\s+)?(${AMOUNT_TEXT}))?$`)) ||
    command.match(new RegExp(`^(?:ja\\s+)?recebi\\s+(${AMOUNT_TEXT})\\s+(?:de|do|como|referente ao)\\s+(?:meu\\s+)?${SALARY_WORD}$`));

  if (match) {
    return { action: 'salary', amount: amountFrom(match, 1), received: true };
  }

  if (/^(?:hoje\s+)?(?:e\s+)?dia\s+de\s+pagamento$/.test(command)) {
    return { action: 'salary', amount: null, received: true };
  }

  // "recebi 3500": valor alto e sem contexto. Cobranças de amigos usam até 3 dígitos ou o nome.
  match = command.match(/^(?:ja\s+)?recebi\s+(\d{4,7}|\d{1,3}\.\d{3}(?:,\d{1,2})?)$/);

  if (match) {
    return { action: 'income_amount', amount: parseAmount(match[1]) };
  }

  match = command.match(new RegExp(`^(?:ja\\s+)?(?:${ARRIVED}|ganhei)\\s+(?:o\\s+|a\\s+|as\\s+|um\\s+|uma\\s+|meu\\s+|minha\\s+|minhas\\s+)?(${EXTRA_WORD})(?:\\s+(?:de|no valor de))?(?:\\s+(${AMOUNT_TEXT}))?$`));

  if (match) {
    return { action: 'extra', amount: amountFrom(match, 2), label: EXTRA_LABELS[match[1]] || match[1], record: true };
  }

  match = command.match(new RegExp(`^(?:ja\\s+)?(?:recebi|ganhei)\\s+(${AMOUNT_TEXT})\\s+(?:de|do|da|das|em|como|com)\\s+(?:o\\s+|a\\s+|um\\s+|uma\\s+|meu\\s+|minha\\s+)?(${EXTRA_WORD})$`));

  if (match) {
    return { action: 'extra', amount: amountFrom(match, 1), label: EXTRA_LABELS[match[2]] || match[2], record: true };
  }

  match = command.match(new RegExp(`^ganhei\\s+(${AMOUNT_TEXT})$`));

  if (match) {
    return { action: 'extra', amount: amountFrom(match, 1), label: 'dinheiro extra', record: true };
  }

  // "tenho 5000 para investir": plano para um valor que já existe (não registra entrada).
  if (!/\b(?:por mes|ao mes|todo mes|mensal|mensais|mensalmente)\b/.test(command)) {
    match = command.match(new RegExp(`^(?:tenho|estou com|to com|sobrou|sobraram|juntei|guardei)\\s+(${AMOUNT_TEXT})\\s+(?:guardad[oa]s?\\s+|parad[oa]s?\\s+|sobrando\\s+|na conta\\s+|na poupanca\\s+)?(?:pra|para|e quero|e queria|e nao sei|onde|o que|como)\\s*(?:eu\\s+)?(?:onde\\s+|o que\\s+|como\\s+)?(?:investir|aplicar|guardar|fazer|faco|invisto|aplico|coloco|colocar|deixo|deixar|render)\\b.*$`)) ||
      command.match(new RegExp(`^(?:onde|como|em que|no que)\\s+(?:eu\\s+)?(?:devo\\s+|posso\\s+)?(?:investir|aplicar|colocar|guardar|deixar)\\s+(${AMOUNT_TEXT})$`)) ||
      command.match(new RegExp(`^o que\\s+(?:eu\\s+)?(?:faco|fazer|devo fazer)\\s+com\\s+(${AMOUNT_TEXT})$`)) ||
      command.match(new RegExp(`^(?:plano|planejar)\\s+(?:para|pra|de)\\s+(${AMOUNT_TEXT})$`)) ||
      command.match(new RegExp(`^(?:quero|queria|gostaria de|preciso)\\s+(?:investir|aplicar)\\s+(${AMOUNT_TEXT})$`));

    if (match) {
      return { action: 'extra', amount: amountFrom(match, 1), label: 'valor disponível', record: false };
    }
  }

  const simulation = parseSimulation(text);

  return simulation ? { action: 'simulate', simulation } : null;
}

// "recebi 800", "recebi R$ 50,00", "recebi 50 reais": valor sem nome nem contexto.
function parseBareIncome(text) {
  const match = cleanCommand(text).match(new RegExp(`^(?:ja\\s+)?recebi\\s+(${AMOUNT_TEXT})$`));

  return match ? parseAmount(match[1]) : null;
}

// Entrada genérica ("recebi pix de 200", "recebi 200 da minha mãe"): nunca vira gasto.
function parseGenericIncome(text) {
  const command = cleanCommand(text);

  if (command.length > 120 || /\bcobranca\b|#/.test(command)) {
    return null;
  }

  const match = command.match(new RegExp(`^(?:ja\\s+)?(?:recebi|ganhei)\\s+(.*?)\\s*(${AMOUNT_TEXT})(?:\\s+(.+))?$`));

  if (!match) {
    return null;
  }

  const amount = parseAmount(match[2]);
  const before = match[1].replace(/^(?:um|uma|o|a|os|as|meu|minha|meus|minhas)\s+/, '').replace(/\s*\b(?:de|no valor de)$/, '').trim();
  const after = (match[3] || '').trim();

  if (!amount || /\d/.test(before) || /\d/.test(after)) {
    return null;
  }

  const connector = after.match(/^(?:de|do|da|dos|das|pelo|pela|por|como|referente a|referente ao|em)\s+(.+)$/);

  if (BILL_WORDS.test(before) || (after && !connector)) {
    return null;
  }

  // Antes do valor: meio de pagamento conhecido, ou "<algo> de <valor>" fechando a frase.
  if (before && !PAYMENT_WORDS.test(before) && !(/\s(?:de|no valor de)$/.test(match[1]) && !after && amount >= 10)) {
    return null;
  }

  if (!before && !connector) {
    return null;
  }

  const label = (before ? [before, after] : [connector[1]])
    .filter(Boolean)
    .map((part) => originalFragment(text, part))
    .join(' ')
    .trim();

  return { amount, label: label.slice(0, 40) || 'entrada' };
}

function missingField(profile, { amount, mode }) {
  if (mode === 'salary' && !amount && !incomeInfo(profile).conservadora) {
    return 'renda';
  }

  if (!(Number(profile?.despesasEssenciais) > 0)) {
    return 'despesasEssenciais';
  }

  if (profile?.dividasInformadas !== true && !Object.keys(profile?.dividas || {}).length) {
    return 'dividas';
  }

  if (profile?.reservaAtual === undefined || profile?.reservaAtual === null || !(Number(profile.reservaAtual) >= 0)) {
    return 'reservaAtual';
  }

  return null;
}

// Meses para quitar uma dívida pagando um valor fixo (null = o valor não cobre os juros).
function payoffMonths(debt, payment) {
  const balance = Number(debt.saldo) || 0;
  const rate = Number(debt.jurosMensal) > 0 ? Number(debt.jurosMensal) / 100 : 0;

  if (!(payment > 0) || !(balance > 0)) {
    return null;
  }

  if (!rate) {
    return Math.ceil(balance / payment);
  }

  if (payment <= balance * rate) {
    return null;
  }

  return Math.ceil(-Math.log(1 - (rate * balance) / payment) / Math.log(1 + rate));
}

function debtDetail(debt) {
  return `${DEBT_LABELS[debt.tipo] || debt.tipo} de ${money(debt.saldo)}${debt.jurosMensal ? ` a ${String(debt.jurosMensal).replace('.', ',')}% ao mês` : ''}`;
}

function planFlags(plan) {
  return {
    expensiveDebt: plan.dividasCaras.length > 0,
    goals: plan.metasCurtoPrazo.length > 0,
    reserveComplete: plan.reservaFalta <= 0 && plan.reservaMeta > 0,
    reserveMinimumMet: plan.reservaAtual >= plan.reservaMinima && plan.reservaMinima > 0,
  };
}

// Divide um valor único seguindo as prioridades do plano, sem passar do necessário em cada etapa.
function splitLumpSum(amount, plan) {
  const split = allocation(planFlags(plan));
  const total = toCents(amount);
  const free = Math.floor((total * (split.livre || 0)) / 100);
  const pool = total - free;
  const order = ['dividas', 'reserva', 'metas', 'investimentos'];
  const caps = {
    dividas: toCents(plan.dividasCarasTotal),
    investimentos: Infinity,
    metas: toCents(plan.metasCurtoPrazo.reduce((sum, goal) => sum + goal.valor, 0)),
    reserva: toCents(plan.reservaFalta),
  };
  const weight = order.reduce((sum, key) => sum + (split[key] || 0), 0);
  const result = {};
  let leftover = pool;

  order.forEach((key) => {
    const desired = weight ? Math.floor((pool * (split[key] || 0)) / weight) : 0;

    result[key] = Math.min(desired, caps[key]);
    leftover -= result[key];
  });

  // O que sobra de uma etapa já completa desce para a próxima prioridade.
  order.forEach((key) => {
    const extra = Math.max(Math.min(caps[key] - result[key], leftover), 0);

    result[key] += extra;
    leftover -= extra;
  });

  result.livre = free;

  return Object.fromEntries(Object.entries(result)
    .filter(([, cents]) => cents > 0)
    .map(([key, cents]) => [key, { percentual: Math.round((cents / total) * 100), valor: fromCents(cents) }]));
}

function reasonLine(plan) {
  if (plan.dividasCaras.length) {
    return plan.reservaAtual >= plan.reservaMinima && plan.reservaMinima > 0
      ? '*Por que nessa ordem?* Dívida cara cobra mais juros do que um investimento seguro costuma pagar: quitar vem antes de investir.'
      : '*Por que nessa ordem?* Dívida cara cobra mais juros do que um investimento seguro costuma pagar, e uma reserva mínima evita voltar ao crédito no primeiro imprevisto.';
  }

  if (plan.reservaFalta > 0) {
    return '*Por que nessa ordem?* Antes de buscar rendimento vem a reserva de emergência: ela evita que um imprevisto vire dívida.';
  }

  return '*Por que nessa ordem?* Sem dívidas caras e com a reserva completa, o dinheiro já pode trabalhar para objetivos maiores.';
}

function placementLines(allocated, { features, plan, profile }) {
  const lines = [];

  if (allocated.reserva) {
    lines.push('🛟 *Onde deixar a reserva:* algo seguro e de resgate rápido, como Tesouro Selic ou CDB com liquidez diária.');
  }

  if (allocated.investimentos) {
    if (profile.idadeConfirmada === 'menor') {
      lines.push(`📈 Para produtos de investimento é preciso ter 18 anos ou o apoio de um responsável.${features.education ? ' Enquanto isso: _aprender_' : ''}`);
    } else {
      // Prazo não informado: assume longo prazo só para listar as classes do perfil.
      const options = selectOptions({ ...profile, prazoMeses: Number(profile.prazoMeses) > 0 ? profile.prazoMeses : 60 }, plan);

      lines.push(options.length
        ? `📈 *Onde investir (perfil ${profile.perfilRisco || 'conservador'}):* ${options.map((option) => option.nome).join(' · ')} — classes compatíveis com o que você informou, não produtos específicos.`
        : '📈 Com o prazo e a liquidez informados não achei classes compatíveis. Ajuste com: _prazo 5 anos_ · _liquidez média_');

      if (features.advisor && (!profile.perfilRisco || !(Number(profile.prazoMeses) > 0))) {
        lines.push('Para eu afinar: _sou conservador_ (ou moderado / arrojado) · _prazo 5 anos_');
      }

      if (features.investmentResearch) {
        lines.push('Para comparar com fontes oficiais: _pesquisar investimentos_');
      }
    }
  }

  return lines;
}

function bucketLines(allocated, plan) {
  return BUCKETS.filter(({ key }) => allocated[key]).map(({ emoji, key, label }) => {
    const item = allocated[key];
    let detail = '';

    if (key === 'dividas' && plan.dividasCaras[0]) {
      const debt = plan.dividasCaras[0];
      const months = payoffMonths(debt, item.valor);

      if (item.valor >= plan.dividasCarasTotal) {
        detail = ' — quita tudo ✅';
      } else if (months) {
        detail = ` — ${debtDetail(debt)}; quita em ~${months} ${months === 1 ? 'mês' : 'meses'} nesse ritmo`;
      } else {
        detail = ` — ${debtDetail(debt)}. ⚠️ Esse valor não cobre os juros do mês: tente renegociar ou trocar por um crédito mais barato`;
      }
    }

    if (key === 'reserva') {
      const missing = Math.max(plan.reservaFalta - item.valor, 0);

      if (missing > 0) {
        detail = ` — depois disso faltam ${money(missing)} para a meta de ${money(plan.reservaMeta)}`;
      } else if (plan.reservaFalta > 0) {
        detail = ' — completa a meta ✅';
      }
    }

    if (key === 'metas' && plan.metasCurtoPrazo.length) {
      detail = ` — ${plan.metasCurtoPrazo.map((goal) => goal.tipo).slice(0, 3).join(', ')}`;
    }

    return `   • ${emoji} ${label}: *${money(item.valor)}* (${item.percentual}%)${detail}`;
  });
}

// Comandos para manter o perfil em dia depois de seguir o plano (dívida quitada, reserva maior).
function followUpHints(allocated, plan, features) {
  const debt = plan.dividasCaras[0];
  const hints = [];

  if (!features.advisor) {
    return hints;
  }

  if (debt && allocated.dividas && allocated.dividas.valor >= plan.dividasCarasTotal) {
    hints.push(`_quitei dívida ${debt.tipo === 'outra' ? 'outra' : `do ${DEBT_LABELS[debt.tipo] || debt.tipo}`}_`);
  }

  if (allocated.reserva) {
    hints.push(`_reserva atual ${plainAmount(plan.reservaAtual + allocated.reserva.valor)}_`);
  }

  return hints.length ? [`Depois de fazer, me avise para eu atualizar seu plano: ${hints.join(' · ')}`] : [];
}

function createSalaryPlanService({
  advisorService,
  bankLatestSalary = null,
  bankSummary = null,
  dateUtils,
  features = {},
  now = () => new Date(),
  personalityService,
  transactionStore,
  userData,
}) {
  function monthDate(offset = 0) {
    const parts = dateUtils.dateParts(now());

    return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1 - offset, 15, 12));
  }

  function monthLabel() {
    return MESES[monthDate(0).getUTCMonth()].toLowerCase();
  }

  // Gastos reais do usuário: mês atual, média recente e estimativa de essenciais.
  async function spendingContext(tag) {
    const months = await Promise.all([0, 1, 2, 3].map((offset) =>
      transactionStore.listMonthlyExpensesWithIds({ date: monthDate(offset), group: DEFAULT_GROUP, user: tag })));
    const summaries = months.map((expenses) => {
      const { paidExpenses } = splitExpensesByPaymentStatus(expenses);
      let total = 0;
      let essentials = 0;

      paidExpenses.forEach((expense) => {
        const cents = toCents(expense.value);
        const info = classifyExpense(expense);

        total += cents;

        if (ESSENTIAL_CATEGORIES.has(normalizeText(info.categoria)) || ESSENTIAL_SUBS.has(info.sub)) {
          essentials += cents;
        }
      });

      return { essentials, total };
    });
    const previous = summaries.slice(1).filter((month) => month.total > 0);
    const average = (key) => (previous.length ? Math.round(previous.reduce((sum, month) => sum + month[key], 0) / previous.length) : 0);

    return {
      averageCents: average('total'),
      essentialsCents: average('essentials'),
      monthCents: summaries[0].total,
      monthLabel: monthLabel(),
      months: previous.length,
    };
  }

  async function monthIncomes(tag) {
    return Object.entries((await userData.readChild(tag, `entradas/${dateUtils.monthKey(now())}`)) || {})
      .filter(([, entry]) => entry && Number(entry.valor) > 0)
      .map(([id, entry]) => ({ id, ...entry }))
      .sort((a, b) => String(a.data).localeCompare(String(b.data)) || String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  async function recordIncome(tag, { amount, label, type }) {
    const today = dateUtils.todayIso(now());

    if (type === 'salario') {
      // O mesmo salário avisado de novo em poucos dias (ou já importado do banco) não é contado duas vezes.
      const limitDate = new Date(now().getTime() - SALARY_DUPLICATE_DAYS * 24 * 60 * 60 * 1000);
      const limit = dateUtils.todayIso(limitDate);
      const previousMonth = dateUtils.monthKey(limitDate) !== dateUtils.monthKey(now())
        ? Object.values((await userData.readChild(tag, `entradas/${dateUtils.monthKey(limitDate)}`)) || {})
        : [];
      const duplicate = [...(await monthIncomes(tag)), ...previousMonth].some((entry) =>
        entry && toCents(entry.valor) === toCents(amount) && String(entry.data) >= limit &&
        (entry.origem === 'banco' || (entry.tipo === 'salario' && String(entry.data) < today)));

      if (duplicate) {
        return;
      }
    }

    // Salário: um por dia. Outras entradas: sempre uma nova (duas de mesmo valor no dia são possíveis).
    const id = type === 'salario' ? `s_${today}` : `x_${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    await userData.updateChild(tag, `entradas/${dateUtils.monthKey(now())}/${id}`, {
      createdAt: now().toISOString(),
      data: today,
      origem: 'manual',
      rotulo: label,
      tipo: type,
      valor: amount,
    });
  }

  async function framed(tag, body) {
    const personality = personalityService ? await personalityService.getPersonality(tag) : 'equilibrado';

    return frame(personality, 'advice', body, { closing: true });
  }

  function realityLines(spending, ceiling) {
    if (!spending.monthCents && !spending.averageCents) {
      return [];
    }

    const parts = [];

    if (spending.monthCents) {
      parts.push(`${money(fromCents(spending.monthCents))} gastos em ${spending.monthLabel} até agora`);
    }

    if (spending.averageCents) {
      parts.push(`média ${spending.months === 1 ? 'do último mês' : `dos últimos ${spending.months} meses`}: ${money(fromCents(spending.averageCents))}`);
    }

    const lines = [`📊 *Seus registros:* ${parts.join(' · ')}`];

    if (spending.averageCents && ceiling > 0) {
      const average = fromCents(spending.averageCents);

      lines.push(average > ceiling * 1.05
        ? `⚠️ Para o plano fechar, os gastos do mês precisam ficar em até ${money(ceiling)} — a média registrada está ${money(average - ceiling)} acima.${features.insights ? ' Veja onde ajustar: _raio-x_' : ''}`
        : `✅ Pelos seus registros, a média de gastos cabe no plano (teto de ${money(ceiling)}).`);
    }

    return lines;
  }

  async function bankLine(tag) {
    if (typeof bankSummary !== 'function') {
      return null;
    }

    try {
      return (await bankSummary(tag))?.line || null;
    } catch (_) {
      return null;
    }
  }

  async function salaryMessage(tag, profile, context) {
    const amount = Number(context.valor) > 0 ? Number(context.valor) : null;
    const registered = incomeInfo(profile).conservadora;
    const planProfile = amount ? { ...profile, rendaMensal: amount, tipoRenda: 'fixa' } : profile;
    const plan = buildPlan(planProfile, { now: now() });
    const income = plan.renda.conservadora;
    const spending = await spendingContext(tag);
    const lines = [`💰 *Plano para o seu salário de ${money(income)}*`];
    let savings = 0;

    if (plan.renda.variavel) {
      lines.push(`Sua renda é variável: usei ${money(income)} como base conservadora${plan.renda.estimada ? ' (80% da média)' : ''}.`);
    }

    lines.push('', `🏠 *Essenciais:* ${money(plan.essenciais)} (${percentOf(plan.essenciais, income)})`);

    if (plan.parcelasDividas > 0) {
      lines.push(`📆 *Parcelas de dívidas:* ${money(plan.parcelasDividas)}`);
    }

    if (plan.sobraMensal <= 0) {
      lines.push('', plan.sobraMensal < 0
        ? `⚠️ Essenciais e parcelas somam ${money(plan.essenciais + plan.parcelasDividas)} — ${money(-plan.sobraMensal)} acima do salário.`
        : '⚠️ Essenciais e parcelas consomem todo o salário.',
      'Antes de poupar ou investir, o caminho é baixar custos fixos ou renegociar parcelas.');

      if (features.insights) {
        lines.push('Veja onde dá para cortar: _raio-x_ · _minhas assinaturas_');
      }
    } else {
      const allocated = plan.alocacao;

      savings = ['reserva', 'metas', 'investimentos'].reduce((sum, key) => sum + (allocated[key]?.valor || 0), 0);
      lines.push(
        `✨ *Sobra para decidir:* ${money(plan.sobraMensal)} (${percentOf(plan.sobraMensal, income)}) — sugestão:`,
        ...bucketLines(allocated, plan),
        ...followUpHints(allocated, plan, features),
        '',
        reasonLine(plan),
        ...placementLines(allocated, { features, plan, profile })
      );

      const reality = realityLines(spending, plan.essenciais + plan.parcelasDividas + (allocated.livre?.valor || 0));

      if (reality.length) {
        lines.push('', ...reality);
      }
    }

    const bank = await bankLine(tag);

    if (bank) {
      lines.push(bank);
    }

    lines.push('');

    if (context.doBanco) {
      lines.push(`🏦 Usei o salário que caiu na sua conta em ${String(context.doBanco).split('-').reverse().slice(0, 2).join('/')}: ${money(amount)}.`);
    }

    if (context.rendaSalva) {
      lines.push(`ℹ️ Guardei ${money(amount)} como sua renda mensal. Para corrigir: _recebo 3000 todo dia 5_`);
    } else if (amount && registered && Math.abs(amount - registered) / registered > 0.2) {
      lines.push(`ℹ️ Seu cadastro diz ${money(registered)} por mês; usei o valor informado agora. Para atualizar: _recebo ${plainAmount(Math.round(amount))} todo dia 5_`);
    }

    if (plan.sobraMensal > 0) {
      lines.push(context.recebido
        ? '💡 Separe a parte do futuro *hoje*, antes dos outros gastos.'
        : '💡 No dia do pagamento, separe primeiro a parte do futuro — depois o resto.');
    }

    if (savings > 0) {
      lines.push(
        `Para acompanhar: _criar meta de economizar ${Math.round(savings)} esse mês_`,
        `Para ver esse valor crescendo: _simular ${Math.round(savings)} por mês por 10 anos_`
      );
    }

    lines.push(EDUCATIONAL_NOTE);

    return await framed(tag, lines.join('\n'));
  }

  async function extraMessage(tag, profile, context) {
    const amount = Number(context.valor);
    const plan = buildPlan(profile, { now: now() });
    const allocated = splitLumpSum(amount, plan);
    const label = context.rotulo && context.rotulo !== 'valor disponível' ? ` (${context.rotulo})` : '';
    const lines = [
      `🎁 *Plano para ${money(amount)}${label}*`,
      '',
      ...bucketLines(allocated, plan),
      ...followUpHints(allocated, plan, features),
      '',
      reasonLine(plan),
      ...placementLines(allocated, { features, plan, profile }),
    ];

    if (EXTRA_NOTES[context.rotulo]) {
      lines.push(EXTRA_NOTES[context.rotulo]);
    }

    lines.push('', '💡 Dinheiro sem destino some rápido: decida para onde ele vai no mesmo dia.', EDUCATIONAL_NOTE);

    return await framed(tag, lines.join('\n'));
  }

  // Monta o plano ou pergunta só o próximo dado que falta.
  async function planOrAsk(session, context = {}) {
    const tag = sessionTag(session);
    const profile = await advisorService.getProfile(tag);
    const mode = context.modo === 'extra' ? 'extra' : 'salary';
    const missing = missingField(profile, { amount: context.valor, mode });

    if (missing) {
      const lines = [];

      if (!context.perguntas) {
        lines.push('Para montar o plano com os seus números, preciso de algumas informações (só uma vez).');
      }

      lines.push(advisorService.QUESTIONS[missing]);

      if (missing === 'despesasEssenciais') {
        const spending = await spendingContext(tag);

        if (spending.essentialsCents > 0) {
          lines.push(`Pelos seus registros, moradia, mercado, transporte, saúde e educação somaram perto de ${money(fromCents(spending.essentialsCents))} por mês.`);
        }
      }

      return {
        message: lines.join('\n'),
        pendingAction: {
          campo: missing,
          contexto: {
            modo: mode,
            doBanco: context.doBanco || null,
            perguntas: (context.perguntas || 0) + 1,
            recebido: context.recebido === true,
            rendaSalva: context.rendaSalva === true,
            rotulo: context.rotulo || null,
            valor: context.valor || null,
          },
          origem: 'salary',
          tipo: 'advisor_question',
        },
      };
    }

    return mode === 'extra'
      ? await extraMessage(tag, profile, context)
      : await salaryMessage(tag, profile, context);
  }

  async function startSalary(session, { amount, received }) {
    const tag = sessionTag(session);
    const profile = await advisorService.getProfile(tag);
    const registered = incomeInfo(profile).conservadora;
    const context = { modo: 'salary', recebido: received === true, valor: amount || null };

    // Sem valor na mensagem: usa o salário que caiu no banco conectado, se houver.
    if (!amount && typeof bankLatestSalary === 'function') {
      const fromBank = await bankLatestSalary(tag).catch(() => null);

      if (fromBank?.valor > 0) {
        amount = fromBank.valor;
        context.doBanco = fromBank.data;
        context.recebido = true;
        context.valor = amount;
      }
    }

    // Salário informado pela primeira vez vira a renda do cadastro.
    if (amount && !registered) {
      await advisorService.saveFields(tag, { rendaMensal: amount, tipoRenda: profile.tipoRenda || 'fixa' });
      context.rendaSalva = true;
    }

    if (received && !context.doBanco && (amount || registered)) {
      await recordIncome(tag, { amount: amount || registered, label: 'salário', type: 'salario' });
    }

    return await planOrAsk(session, context);
  }

  async function startExtra(session, { amount, label, record }) {
    if (record) {
      await recordIncome(sessionTag(session), { amount, label, type: 'extra' });
    }

    return await planOrAsk(session, { modo: 'extra', rotulo: label, valor: amount });
  }

  async function genericIncome(session, { amount, label }) {
    await recordIncome(sessionTag(session), { amount, label, type: 'outros' });

    const named = Boolean(label) && label !== 'entrada';
    const lines = [
      `💵 *Entrada registrada:* ${money(amount)}${named ? ` — ${label}` : ''}`,
      'Não conta como gasto. Ver o mês: _minhas entradas_ · desfazer: _apagar última entrada_',
    ];

    if (amount >= 100) {
      lines.push(`Quer um plano para esse valor? _o que fazer com ${plainAmount(amount)}_`);
    }

    if (!named) {
      lines.push(`Se for o seu salário: _recebi meu salário de ${plainAmount(amount)}_`);
    }

    return lines.join('\n');
  }

  // Valor sem contexto: pergunta se é salário quando o tamanho combina; senão registra como entrada.
  async function incomeDecision(session, amount) {
    const profile = await advisorService.getProfile(sessionTag(session));
    const typical = incomeInfo(profile).media;
    const looksLikeSalary = typical ? amount >= typical * 0.6 : amount >= 1000;

    if (!looksLikeSalary) {
      return await genericIncome(session, { amount, label: 'entrada' });
    }

    return {
      message: [
        `💰 Entrada de ${money(amount)}. É o seu salário?`,
        '• *sim* — monto o plano do salário com esse valor',
        '• *extra* — trato como dinheiro extra',
        '• *não* — não registro nada',
        `Se foi um amigo pagando uma cobrança: _recebi ${plainAmount(amount)} do Carlos_`,
      ].join('\n'),
      pendingAction: { tipo: 'salary_income', valor: amount },
    };
  }

  async function incomesMessage(tag) {
    const entries = await monthIncomes(tag);
    const label = monthLabel();

    if (!entries.length) {
      return `Ainda não há entradas registradas em ${label}. Para registrar: _recebi meu salário de 3500_ · _recebi bônus de 800_ · _recebi pix de 200_`;
    }

    const total = entries.reduce((sum, entry) => sum + toCents(entry.valor), 0);
    const spending = await spendingContext(tag);
    const balance = total - spending.monthCents;

    return [
      `💵 *Entradas de ${label}*`,
      ...entries.map((entry) => `• ${String(entry.data || '').slice(8, 10)}/${String(entry.data || '').slice(5, 7)} — ${entry.rotulo || entry.tipo}: ${money(entry.valor)}${entry.origem === 'banco' ? ' 🏦' : ''}`),
      '',
      `Total: *${money(fromCents(total))}* · Gastos registrados: ${money(fromCents(spending.monthCents))}`,
      balance >= 0
        ? `Sobraram ${money(fromCents(balance))} até agora (${percentOf(balance, total)} do que entrou).`
        : `Os gastos passaram das entradas em ${money(fromCents(-balance))}.`,
    ].join('\n');
  }

  async function undoIncome(tag) {
    const last = (await monthIncomes(tag))
      .filter((entry) => entry.origem !== 'banco')
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .pop();

    if (!last) {
      return 'Não encontrei entrada registrada por você neste mês.';
    }

    await userData.updateChild(tag, `entradas/${dateUtils.monthKey(now())}`, { [last.id]: null });

    return `Entrada apagada ✅ ${last.rotulo || last.tipo}: ${money(last.valor)}`;
  }

  async function process(session, text) {
    const command = parseSalaryCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);

    if (command.action === 'incomes') {
      return await incomesMessage(tag);
    }

    if (command.action === 'undo_income') {
      return await undoIncome(tag);
    }

    if (command.action === 'simulate') {
      const profile = await advisorService.getProfile(tag);
      const income = incomeInfo(profile).conservadora;
      const complete = income && !missingField(profile, { amount: null, mode: 'salary' });

      return simulationMessage(command.simulation, {
        income,
        surplus: complete ? buildPlan(profile, { now: now() }).sobraMensal : null,
      });
    }

    if (command.action === 'income_amount') {
      return command.amount ? await incomeDecision(session, command.amount) : null;
    }

    if (command.action === 'extra') {
      if (!command.amount) {
        return `Boa! Qual foi o valor? Ex.: _recebi ${command.label} de 3000_`;
      }

      return await startExtra(session, command);
    }

    return await startSalary(session, command);
  }

  // "recebi 800" quando não havia cobrança de amigo para confirmar.
  async function incomeFallback(session, text) {
    const amount = parseBareIncome(text);

    return amount ? await incomeDecision(session, amount) : null;
  }

  // Última etapa: "recebi pix de 200", "recebi 200 da minha mãe".
  async function processIncome(session, text) {
    const income = parseGenericIncome(text);

    return income ? await genericIncome(session, income) : null;
  }

  // Resposta à pergunta "é o seu salário?". Null = a mensagem não era uma resposta.
  async function answerIncome(session, pending, text) {
    const command = normalizedCommand(text);
    const amount = Number(pending.valor) || null;

    if (!amount) {
      return { clearPending: true, message: 'Não consegui recuperar o valor. Envie de novo: _recebi meu salário de 3500_' };
    }

    if (INCOME_YES.test(command)) {
      return await startSalary(session, { amount, received: true });
    }

    if (INCOME_EXTRA.test(command)) {
      return await startExtra(session, { amount, label: 'dinheiro extra', record: true });
    }

    if (INCOME_NO.test(command)) {
      return { clearPending: true, message: 'Tudo bem, não registrei nada.' };
    }

    return null;
  }

  return {
    answerIncome,
    incomeFallback,
    planOrAsk,
    process,
    processIncome,
    spendingContext,
  };
}

module.exports = {
  createSalaryPlanService,
  missingField,
  parseBareIncome,
  parseGenericIncome,
  parseSalaryCommand,
  payoffMonths,
  splitLumpSum,
};
