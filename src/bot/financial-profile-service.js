'use strict';

const { parseMoney } = require('../expense-parser');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { takeDays } = require('./card-talk');
const { parseIncome } = require('./income-parser');
const { takeDate } = require('./relative-date');
const { normalizeText } = require('./text-utils');

const FINANCIAL_PROFILE_REQUIRED_MESSAGE = 'Para isso você precisa estar na sua conta. Envie *entrar* para voltar ou *criar conta* para começar.';
const PROFILE_VIEW_COMMANDS = new Set([
  'meu perfil financeiro',
  'ver perfil financeiro',
]);
const MONEY_PATTERN = /(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?/i;

function normalizedCommand(value) {
  return normalizeText(value).trim().replace(/\s+/g, ' ');
}

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatProfileMoney(value) {
  return Number.isFinite(Number(value)) ? formatMoney(value) : '-';
}

function formatProfileDay(value, prefix = '') {
  const day = Number(value);

  if (!Number.isInteger(day) || day < 1 || day > 31) {
    return '-';
  }

  return prefix ? `${prefix} ${day}` : String(day);
}

function normalizeMoneyValue(raw) {
  const clean = String(raw || '')
    .replace(/R\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  if (/^\d{1,3}(?:\.\d{3})+$/.test(clean)) {
    return Number(clean.replace(/\./g, ''));
  }

  return parseMoney(clean);
}

function extractMoney(text) {
  const withoutDay = String(text || '').replace(/\b(?:todo\s+)?dia\s+\d{1,3}\b/gi, ' ');
  const match = withoutDay.match(MONEY_PATTERN);

  if (!match) {
    return {
      found: false,
      value: null,
    };
  }

  const before = withoutDay.slice(Math.max(0, match.index - 2), match.index);

  if (before.includes('-')) {
    return {
      found: true,
      value: null,
    };
  }

  return {
    found: true,
    value: normalizeMoneyValue(match[0]),
  };
}

function extractDay(text) {
  const match = normalizedCommand(text).match(/\bdia\s+(\d{1,3})\b/);

  if (!match) {
    return {
      found: false,
      value: null,
    };
  }

  return {
    found: true,
    value: Number(match[1]),
  };
}

function isValidDay(value) {
  return Number.isInteger(value) && value >= 1 && value <= 31;
}

function isPositiveMoney(value) {
  return Number.isFinite(Number(value)) && Number(value) > 0;
}

function parseIncomeCommand(text) {
  const income = parseIncome(text);

  if (!income || income.ask) {
    return income && { asksIncome: true, error: income.ask };
  }

  if (income.coming) {
    return { action: 'coming', value: income.coming };
  }

  if (income.extra) {
    return { action: 'extra', named: income.named === true, value: income.extra };
  }

  if (income.day !== undefined && !isValidDay(income.day)) {
    return { error: 'Informe um dia de recebimento entre 1 e 31.' };
  }

  return {
    action: 'update',
    fields: {
      ...(income.value ? { rendaMensal: income.value } : {}),
      ...(income.day ? { diaRecebimento: income.day } : {}),
    },
    notes: income.notes,
    received: income.received === true,
  };
}

function isCardDueCommand(command) {
  return /^(?:a )?(?:minha )?fatura vence (?:sempre |todo )?(?:no )?dia \d/.test(command) ||
    (/\b(cartao|cartao de credito)\b/.test(command) && /\b(vence|vencimento)\b/.test(command));
}

function isBudgetCommand(command) {
  return /^definir orcamento\b/.test(command) ||
    /^(?:(?:o )?meu )?orcamento mensal\b/.test(command) ||
    /^(?:(?:o )?meu )?orcamento(?: do mes)?(?: (?:e|de|sera|vai ser))*:? (?:r\$ ?)?\d[\d.,]*(?: reais)?(?: (?:por|no|ao) mes)?$/.test(command) ||
    /^(?:(?:minha|meu) )?(?:meta|limite) (?:mensal )?de gastos?\b/.test(command) ||
    /^quero gastar (?:no maximo|ate) .+ (?:por|no|ao) mes$/.test(command);
}

function parseFinancialProfileCommand(text) {
  const command = normalizedCommand(text);

  if (PROFILE_VIEW_COMMANDS.has(command)) {
    return {
      action: 'view',
    };
  }

  const income = parseIncomeCommand(text);

  if (income) {
    return income;
  }

  if (isCardDueCommand(command)) {
    // "Fecha dia 10 e vence dia 17": só o vencimento interessa aqui.
    const { dueDay } = takeDays(command);
    const day = dueDay ? { found: true, value: dueDay } : extractDay(text);

    if (!day.found) {
      return {
        error: 'Informe o dia de vencimento do cartão. Exemplo: meu cartão vence dia 12',
      };
    }

    if (!isValidDay(day.value)) {
      return {
        error: 'Informe um vencimento do cartão entre 1 e 31.',
      };
    }

    return {
      action: 'update',
      fields: {
        vencimentoCartao: day.value,
      },
    };
  }

  if (isBudgetCommand(command)) {
    const money = extractMoney(text);

    if (!money.found || !isPositiveMoney(money.value)) {
      return {
        error: 'Informe um orçamento mensal positivo. Exemplo: definir orçamento 2000',
      };
    }

    return {
      action: 'update',
      fields: {
        orcamentoMensal: Number(money.value),
      },
    };
  }

  return null;
}

function profilePath(session) {
  const tag = normalizeAccessTag(session?.tag || session?.user);

  return `grupos/${DEFAULT_GROUP}/usuarios/${tag}/perfilFinanceiro`;
}

// A confirmação repete o que foi entendido, em uma frase, como uma pessoa faria.
function updatedProfileMessage(fields) {
  const has = (field) => Object.hasOwn(fields, field);
  const lines = [];

  if (has('rendaMensal') && has('diaRecebimento')) {
    lines.push(`Você recebe *${formatMoney(fields.rendaMensal)}* por mês, todo dia ${fields.diaRecebimento}.`);
  } else if (has('rendaMensal')) {
    lines.push(`Sua renda é de *${formatMoney(fields.rendaMensal)}* por mês.`);
  } else if (has('diaRecebimento')) {
    lines.push(`Seu dinheiro cai todo dia ${fields.diaRecebimento}.`);
  }

  if (has('vencimentoCartao')) {
    lines.push(`Seu cartão vence todo dia ${fields.vencimentoCartao}.`);
  }

  if (has('orcamentoMensal')) {
    lines.push(`Seu orçamento é de *${formatMoney(fields.orcamentoMensal)}* por mês.`);
  }

  return lines.length === 1 ? `Anotado ✅ ${lines[0]}` : ['Anotado ✅', ...lines].join('\n');
}

function profileMessage(profile) {
  return [
    'Seu perfil financeiro:',
    `Renda mensal: ${formatProfileMoney(profile?.rendaMensal)}`,
    `Dia de recebimento: ${formatProfileDay(profile?.diaRecebimento)}`,
    `Vencimento do cartão: ${formatProfileDay(profile?.vencimentoCartao, 'dia')}`,
    `Orçamento mensal: ${formatProfileMoney(profile?.orcamentoMensal)}`,
  ].join('\n');
}

// O que ainda vai cair não entra na conta: contar com ele antes da hora faz a pessoa gastar o que não tem.
function comingMoneyMessage({ value }) {
  const amount = formatMoney(value).replace(/,00$/, '');
  const typed = amount.replace('R$ ', '');

  return [
    `📅 Esses ${amount} ainda vão chegar, então não mudei nada.`,
    `Quando caírem, me conte: *recebi ${typed}*.`,
    `Se for seu novo salário, envie *recebo ${typed}* quando ele começar.`,
  ].join('\n');
}

// Dinheiro extra não muda a renda do mês. Quando ele tem nome, como 13º, não há dúvida com o salário.
function extraMoneyMessage({ named, value }) {
  const amount = formatMoney(value).replace(/,00$/, '');
  const typed = amount.replace('R$ ', '');

  return [
    `💵 Boa! Para esses ${amount} contarem no que você pode gastar, me diga quanto tem na conta agora: *tenho 1500 na conta*.`,
    `Se quiser guardar: *guardei ${typed}*. Para ver o melhor destino: *tenho ${typed} para investir*.`,
    ...(named ? [] : ['Se for seu salário de todo mês: *recebo 3000 todo dia 5*.']),
  ].join('\n');
}

function createFinancialProfileService({
  afterIncome = async () => '',
  askIncome = async (_session, question) => question,
  db,
  firebaseOps,
  now = () => new Date().toISOString(),
  remember = async () => {},
  today = () => '',
}) {
  const { get, ref, update } = firebaseOps;

  function hasValidAccessSession(session) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return Boolean(tag && session?.group === DEFAULT_GROUP && session?.user === tag);
  }

  async function getFinancialProfile(session) {
    const snap = await get(ref(db, profilePath(session)));

    return snap.val() || {};
  }

  async function updateFinancialProfile(session, fields) {
    await remember(session, Object.keys(fields).map((field) => `perfilFinanceiro/${field}`));
    await update(ref(db, profilePath(session)), {
      ...fields,
      updatedAt: now(),
    });
  }

  async function save(session, { fields, notes = [], received = false }) {
    await updateFinancialProfile(session, fields);

    return [
      [updatedProfileMessage(fields), ...notes].join('\n'),
      fields.rendaMensal || received ? await afterIncome(session, { received }) : '',
    ].filter(Boolean).join('\n\n');
  }

  // "Caiu meu salário": é a hora de guardar. Também serve para aprender o dia de quem não contou.
  async function salaryArrived(session, { fields, notes }, text) {
    const profile = await getFinancialProfile(session);
    const day = today() && Number(takeDate(text, today()).date?.slice(8) || today().slice(8));
    const news = {
      ...(fields.rendaMensal && fields.rendaMensal !== profile.rendaMensal ? { rendaMensal: fields.rendaMensal } : {}),
      ...(day && !profile.diaRecebimento ? { diaRecebimento: day } : {}),
    };

    return Object.keys(news).length
      ? await save(session, { fields: news, notes, received: true })
      : await afterIncome(session, { received: true });
  }

  async function processarPerfilFinanceiro(session, text) {
    const parsed = parseFinancialProfileCommand(text);

    if (!parsed) {
      return null;
    }

    if (!hasValidAccessSession(session)) {
      return FINANCIAL_PROFILE_REQUIRED_MESSAGE;
    }

    if (parsed.error) {
      return parsed.asksIncome ? await askIncome(session, parsed.error) : parsed.error;
    }

    if (parsed.action === 'view') {
      return profileMessage(await getFinancialProfile(session));
    }

    if (parsed.action === 'coming') {
      return comingMoneyMessage(parsed);
    }

    if (parsed.action === 'extra') {
      return extraMoneyMessage(parsed);
    }

    return parsed.received ? await salaryArrived(session, parsed, text) : await save(session, parsed);
  }

  return {
    processarPerfilFinanceiro,
  };
}

module.exports = {
  FINANCIAL_PROFILE_REQUIRED_MESSAGE,
  createFinancialProfileService,
  parseFinancialProfileCommand,
};
