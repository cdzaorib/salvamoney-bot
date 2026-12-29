'use strict';

const { formatMoney, normalizedCommand, parseMoneyToken } = require('./finance-utils');

// Simulador de juros compostos: contas puras, sem taxa "do dia".
// A taxa é sempre a que o usuário informou ou cenários hipotéticos rotulados.

const AMOUNT_TEXT = '(?:r\\$\\s*)?(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)(?:\\s*(?:mil|k|milhoes|milhao|mi)\\b)?(?:\\s+(?:de\\s+)?reais)?';
const AMOUNT_PARTS = /^(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(mil|k|milhoes|milhao|mi)\b)?/;
const RATE_PATTERN = /(\d{1,3}(?:[.,]\d{1,4})?)\s*%\s*(ao ano|a\.?\s?a\.?|anual|anuais|por ano|ao mes|a\.?\s?m\.?|mensal|mensais|por mes)?/;
const PERIOD_PATTERN = /(?:^|\s)(\d{1,3})\s*(anos?|meses|mes)\b/;
const MONTHLY_PATTERN = new RegExp(`(${AMOUNT_TEXT})\\s+(?:por mes|ao mes|a cada mes|todo mes|todo o mes|mensais|mensal|mensalmente|/mes)`);
const INITIAL_PATTERN = new RegExp(`(?:(${AMOUNT_TEXT})\\s+(?:iniciais|inicial|de inicio|de entrada|ja guardados?|que ja tenho|que tenho)|(?:comecando com|ja tenho|tenho|partindo de|com um inicial de|inicial de)\\s+(${AMOUNT_TEXT}))`);
const TARGET_PATTERN = new RegExp(`(?:ter|tenho|terei|juntar|junto|juntarei|acumular|acumulo|chegar a|chegar em|chegar nos|chego a|chego em|chego nos|alcancar|alcanco|conseguir|consigo|bater|bato|atingir|atinjo)\\s+(?:os\\s+|meus?\\s+|um\\s+|o\\s+primeiro\\s+)?(${AMOUNT_TEXT})`);
const LUMP_PATTERN = new RegExp(`^(?:simul\\w+|calcul\\w+|quanto (?:rende[m]?|da|vira[m]?|fica[m]?))\\s+(?:investir\\s+|aplicar\\s+|guardar\\s+)?(${AMOUNT_TEXT})\\s+(?:\\w+\\s+){0,3}?(?:por|durante|em)\\s+\\d`);
const SCENARIOS = [0, 6, 10];
const MAX_MONTHS = 720;
const MAX_AMOUNT = 1e10;

function parseAmount(text) {
  const match = String(text || '').trim().match(AMOUNT_PARTS);

  if (!match) {
    return null;
  }

  const base = parseMoneyToken(match[1]);

  if (base === null || base <= 0) {
    return null;
  }

  const multiplier = !match[2] ? 1 : /^(mil|k)$/.test(match[2]) ? 1000 : 1000000;
  const value = Math.round(base * multiplier * 100) / 100;

  return value > 0 && value <= MAX_AMOUNT ? value : null;
}

function monthlyRate({ unit, value }) {
  return unit === 'mes' ? value / 100 : (1 + value / 100) ** (1 / 12) - 1;
}

function futureValue({ initial = 0, monthly = 0, months, rate }) {
  if (!rate) {
    return initial + monthly * months;
  }

  const growth = (1 + rate) ** months;

  return initial * growth + monthly * ((growth - 1) / rate);
}

function requiredMonthly({ initial = 0, months, rate, target }) {
  if (!rate) {
    return (target - initial) / months;
  }

  const growth = (1 + rate) ** months;

  return ((target - initial * growth) * rate) / (growth - 1);
}

function monthsToTarget({ initial = 0, monthly, rate, target }) {
  if (initial >= target) {
    return 0;
  }

  if (!rate) {
    return monthly > 0 ? Math.ceil((target - initial) / monthly) : null;
  }

  if (monthly <= 0 && initial <= 0) {
    return null;
  }

  const months = Math.log((target * rate + monthly) / (initial * rate + monthly)) / Math.log(1 + rate);

  return Number.isFinite(months) && months > 0 ? Math.ceil(months) : null;
}

function parseRate(command) {
  const match = command.match(RATE_PATTERN);

  if (!match) {
    return null;
  }

  const value = Number(match[1].replace(',', '.'));

  if (!Number.isFinite(value) || value < 0) {
    return null;
  }

  return { unit: /mes|m|mensa/.test(match[2] || '') && !/an/.test(match[2] || '') ? 'mes' : 'ano', value };
}

function parsePeriod(command) {
  const match = command.replace(RATE_PATTERN, ' ').match(PERIOD_PATTERN);

  if (!match) {
    return null;
  }

  const months = /^ano/.test(match[2]) ? Number(match[1]) * 12 : Number(match[1]);

  return months > 0 ? months : null;
}

// Interpreta um pedido de simulação. Retorna null quando a mensagem não é uma simulação.
function parseSimulation(text) {
  const command = normalizedCommand(text).replace(/[,;:](?=\s)/g, ' ').replace(/\s+/g, ' ');
  const withoutRate = command.replace(RATE_PATTERN, ' ');
  const isTime = /^(?:em\s+)?quanto tempo\b|^quantos (?:meses|anos)\b|^quando (?:eu\s+)?(?:vou ter|terei|chego|junto|consigo)\b/.test(command);
  const isGoal = /^quanto\s+(?:eu\s+)?(?:devo\s+|preciso\s+|tenho que\s+|teria que\s+|deveria\s+|precisaria\s+)?(?:guardar|investir|poupar|aplicar|juntar|economizar|separar)\b.*\b(?:pra|para)\s+(?:eu\s+)?(?:ter|juntar|acumular|chegar|alcancar|conseguir|bater|atingir)\b/.test(command);
  const isProjection = /^(?:simul\w+|calcul\w+)\b/.test(command) ||
    /^quanto\s+(?:eu\s+)?(?:rende[m]?|da|vira[m]?|fica[m]?|terei|vou ter|teria|junto|acumulo|consigo juntar)\b/.test(command) ||
    /^se\s+eu\s+(?:guardar|investir|aplicar|poupar|juntar|colocar|depositar)\b/.test(command) ||
    /^(?:guardando|investindo|aplicando|poupando|juntando)\b/.test(command);

  if (!isTime && !isGoal && !isProjection) {
    return null;
  }

  const monthlyMatch = withoutRate.match(MONTHLY_PATTERN);
  const initialMatch = withoutRate.match(INITIAL_PATTERN);
  const targetMatch = withoutRate.match(TARGET_PATTERN);
  const monthly = monthlyMatch ? parseAmount(monthlyMatch[1]) : null;
  const initial = initialMatch ? parseAmount(initialMatch[1] || initialMatch[2]) : null;
  const target = targetMatch ? parseAmount(targetMatch[1]) : null;
  const months = parsePeriod(command);
  const rate = parseRate(command);
  const product = /\b(poupanca|cdb|cdi|selic|tesouro|lci|lca|fundo|acoes|bolsa)\b/.test(command);
  const base = { initial: initial || 0, product, rate };

  if (isGoal) {
    return target && months ? { ...base, months, target, type: 'goal' } : { missing: 'goal', type: 'incomplete' };
  }

  if (isTime) {
    return target && monthly ? { ...base, monthly, target, type: 'time' } : { missing: 'time', type: 'incomplete' };
  }

  if (monthly && months) {
    return { ...base, monthly, months, type: 'projection' };
  }

  const lump = withoutRate.match(LUMP_PATTERN);

  if (lump && months && !monthly) {
    return { ...base, initial: parseAmount(lump[1]), monthly: 0, months, type: 'projection' };
  }

  // "simular" sem os números: orienta em vez de deixar virar gasto ou "não entendi".
  return /^(?:simul\w+|calcul\w+)\b/.test(command) && /\b(invest\w*|juros|aporte|rendimento|guardar|poupar)\b|^simul\w+$/.test(command)
    ? { missing: 'projection', type: 'incomplete' }
    : null;
}

function brl(value) {
  return formatMoney(Math.round(value)).replace(/,00$/, '');
}

function periodLabel(months) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const parts = [];

  if (years) {
    parts.push(`${years} ${years === 1 ? 'ano' : 'anos'}`);
  }

  if (rest || !years) {
    parts.push(`${rest} ${rest === 1 ? 'mês' : 'meses'}`);
  }

  return parts.join(' e ');
}

function rateLabel(rate) {
  return `${String(rate.value).replace('.', ',')}% ao ${rate.unit === 'mes' ? 'mês' : 'ano'}`;
}

function annualEquivalent(rate) {
  return rate.unit === 'mes' ? ((1 + rate.value / 100) ** 12 - 1) * 100 : rate.value;
}

function warnings(simulation) {
  const lines = [];

  if (simulation.rate && annualEquivalent(simulation.rate) > 30) {
    lines.push('🚩 Essa taxa está muito acima do que investimentos seguros costumam pagar. Quem promete isso sem risco costuma ser golpe.');
  }

  if (simulation.product) {
    lines.push('ℹ️ Não uso a taxa do dia de nenhum produto. Para simular um investimento específico, informe a taxa dele (ex.: "a 10% ao ano").');
  }

  lines.push(simulation.rate
    ? '⚠️ Conta bruta: sem imposto, taxas ou inflação. A taxa é a que você informou — não é previsão nem promessa de rendimento.'
    : '⚠️ Cenários hipotéticos, só para comparar: não são a taxa atual nem previsão. Conta bruta, sem imposto, taxas ou inflação.');

  return lines;
}

function scenarioRates(simulation) {
  return simulation.rate
    ? [{ label: rateLabel(simulation.rate), rate: monthlyRate(simulation.rate) }]
    : SCENARIOS.map((value) => ({
      label: value ? `${value}% ao ano` : 'só guardando (0%)',
      rate: monthlyRate({ unit: 'ano', value }),
    }));
}

function describeContribution({ initial, monthly }) {
  const parts = [];

  if (initial > 0) {
    parts.push(`${brl(initial)} de início`);
  }

  if (monthly > 0) {
    parts.push(`${brl(monthly)} por mês`);
  }

  return parts.join(' + ');
}

function simulationMessage(simulation, { income = null, surplus = null } = {}) {
  if (simulation.type === 'incomplete') {
    const examples = {
      goal: 'Diga o valor e o prazo. Ex.: _quanto guardar por mês para ter 100 mil em 5 anos a 10% ao ano_',
      projection: 'Diga o valor, o prazo e, se quiser, a taxa. Ex.: _simular 500 por mês por 10 anos a 10% ao ano_',
      time: 'Diga a meta e o valor mensal. Ex.: _em quanto tempo junto 50 mil guardando 800 por mês a 10% ao ano_',
    };

    return `🧮 ${examples[simulation.missing]}`;
  }

  const lines = [];
  const scenarios = scenarioRates(simulation);
  let monthlyReference = simulation.monthly || null;

  if (simulation.type === 'projection') {
    if (simulation.months > MAX_MONTHS) {
      return '🧮 Simulo prazos de até 60 anos. Tente um prazo menor.';
    }

    const deposited = simulation.initial + simulation.monthly * simulation.months;

    lines.push('🧮 *Simulação — juros compostos*', `${describeContribution(simulation)} durante ${periodLabel(simulation.months)}:`, '');

    if (scenarios.length === 1) {
      const total = futureValue({ ...simulation, rate: scenarios[0].rate });

      lines.push(
        `Taxa: ${scenarios[0].label}`,
        `• Você deposita: ${brl(deposited)}`,
        `• Juros no período: ${brl(total - deposited)}`,
        `• Total acumulado: *${brl(total)}*`
      );
    } else {
      lines.push(`Você deposita ${brl(deposited)}. Total acumulado em cada cenário:`);
      scenarios.forEach((scenario) => {
        lines.push(`• ${scenario.label}: *${brl(futureValue({ ...simulation, rate: scenario.rate }))}*`);
      });
    }
  }

  if (simulation.type === 'goal') {
    if (simulation.months > MAX_MONTHS) {
      return '🧮 Simulo prazos de até 60 anos. Tente um prazo menor.';
    }

    lines.push('🧮 *Quanto guardar por mês*',
      `Meta: ${brl(simulation.target)} em ${periodLabel(simulation.months)}${simulation.initial ? `, começando com ${brl(simulation.initial)}` : ''}`, '');

    const results = scenarios.map((scenario) => ({
      label: scenario.label,
      value: requiredMonthly({ ...simulation, rate: scenario.rate }),
    }));

    if (results.every((result) => result.value <= 0)) {
      lines.push('Com o valor inicial e o prazo informados, você já chega lá sem novos aportes. 🎉');
    } else if (results.length === 1) {
      lines.push(`Taxa: ${results[0].label}`, `• Guardar por mês: *${brl(Math.max(results[0].value, 0))}*`,
        `• Total depositado: ${brl(simulation.initial + Math.max(results[0].value, 0) * simulation.months)}`);
    } else {
      results.forEach((result) => lines.push(`• ${result.label}: *${brl(Math.max(result.value, 0))} por mês*`));
    }

    monthlyReference = Math.max(results[results.length - 1].value, 0);
  }

  if (simulation.type === 'time') {
    lines.push('🧮 *Em quanto tempo*',
      `Meta: ${brl(simulation.target)} guardando ${brl(simulation.monthly)} por mês${simulation.initial ? `, começando com ${brl(simulation.initial)}` : ''}`, '');

    scenarios.forEach((scenario) => {
      const months = monthsToTarget({ ...simulation, rate: scenario.rate });

      lines.push(`• ${scenario.label}: *${months === null || months > MAX_MONTHS ? 'mais de 60 anos' : months === 0 ? 'você já tem esse valor' : periodLabel(months)}*`);
    });
  }

  // Leitura pessoal: o aporte cabe na renda e na sobra informadas?
  if (monthlyReference && income) {
    const share = Math.round((monthlyReference / income) * 100);

    lines.push('', `👤 ${brl(monthlyReference)} por mês são ${share < 1 ? 'menos de 1' : share}% da sua renda.${surplus !== null && surplus > 0 && monthlyReference > surplus ? ` É mais do que a sua sobra estimada (${brl(surplus)}).` : ''}`);
  }

  lines.push('', ...warnings(simulation));

  return lines.join('\n');
}

module.exports = {
  AMOUNT_TEXT,
  futureValue,
  monthlyRate,
  monthsToTarget,
  parseAmount,
  parseSimulation,
  requiredMonthly,
  simulationMessage,
};
