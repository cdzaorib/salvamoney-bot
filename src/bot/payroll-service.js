'use strict';

const { BRL_AMOUNT, formatBrlCents, parseBrlCents } = require('./brl-cents');

const INSS = [[162100, 750], [290284, 900], [435427, 1200], [847555, 1400]];
const IRRF = [[242880, 0, 0], [282665, 750, 18216], [375105, 1500, 39416],
  [466468, 2250, 67549], [Infinity, 2750, 90873]];

function calculatePayroll2026(grossCents, dependents = 0) {
  if (!Number.isSafeInteger(grossCents) || grossCents <= 0 || grossCents > 100000000 ||
      !Number.isInteger(dependents) || dependents < 0 || dependents > 99) {
    throw new RangeError('Salário ou número de dependentes fora do intervalo da simulação.');
  }

  let lower = 0;
  let weighted = 0;
  for (const [upper, rate] of INSS) {
    weighted += Math.max(Math.min(grossCents, upper) - lower, 0) * rate;
    lower = upper;
  }

  const inssCents = Math.round(weighted / 10000);
  const taxableCents = Math.max(0, grossCents - Math.max(60720, inssCents + dependents * 18959));
  const [, taxRate, deduction] = IRRF.find(([upper]) => taxableCents <= upper);
  const beforeReduction = Math.max(0, Math.round(taxableCents * taxRate / 10000) - deduction);
  let reduction = 0;
  if (grossCents <= 500000) reduction = 31289;
  else if (grossCents <= 735000) reduction = Math.max(0, 97862 - grossCents * 0.133145);
  const irrfCents = Math.max(0, beforeReduction - Math.round(reduction));
  return { grossCents, inssCents, irrfCents, netCents: grossCents - inssCents - irrfCents };
}

const SALARY_COMMAND = new RegExp(
  `^salario liquido(?: (2026))? (${BRL_AMOUNT.source})(?: dependentes (\\d{1,2}))?$`, 'i'
);

function payrollReply(text, year) {
  const command = String(text || '').trim().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+reais\b/gi, '').replace(/\s+/g, ' ');
  if (!/^salario liquido(?: |$)/i.test(command)) return null;

  const match = command.match(SALARY_COMMAND);
  const grossCents = match ? parseBrlCents(match[2]) : null;
  if (!grossCents || grossCents > 100000000) {
    return 'Informe o salário bruto. Exemplo: salário líquido 2026 3.000,00 dependentes 1.';
  }
  if (!match[1] && Number(year) !== 2026) {
    return 'A tabela disponível é a de 2026. Para simular esse ano, use: salário líquido 2026 3.000,00.';
  }

  const result = calculatePayroll2026(grossCents, Number(match[3] ?? 0));
  return [
    '💵 Estimativa CLT mensal de 2026 (um vínculo)',
    `Bruto: ${formatBrlCents(result.grossCents)}`,
    `INSS: ${formatBrlCents(result.inssCents)} · IRRF: ${formatBrlCents(result.irrfCents)}`,
    `Líquido estimado: *${formatBrlCents(result.netCents)}*`,
    'A simulação considera INSS, IRRF e os dependentes informados. Confira os demais descontos no holerite.',
  ].join('\n');
}

module.exports = { calculatePayroll2026, payrollReply };
