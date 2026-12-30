'use strict';

const { formatCents } = require('../bot/finance-utils');

// O que sai pela API de leitura e pelo servidor MCP. É uma lista do que PODE sair: um campo novo no
// painel interno não vaza para fora sem alguém escrever o nome dele aqui. Não saem: o que é de
// outras pessoas (quanto cada uma guardou em uma meta em conjunto, e os nomes delas), ids internos
// de conta, telefone, credenciais e dados de conexão bancária.
const MAX_TEXT = 120;
const NATURES = new Set(['observado', 'informado', 'calculado', 'previsto']);

// Texto escrito pela pessoa ou vindo do banco: sem caracteres de controle nem marcas invisíveis
// (menos a que une emojis), e com tamanho limitado. Quem lê do outro lado pode ser um modelo de
// linguagem, e isto é dado, não instrução.
function cleanText(value, max = MAX_TEXT) {
  return String(value ?? '').replace(/\p{Cc}|(?!\u200D)\p{Cf}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

// Datas saem só no formato que o servidor escreve (mês, dia ou instante). Qualquer outra coisa
// guardada nesse campo vira nulo em vez de sair como texto livre.
const WHEN = /^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01])(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?)?$/;
const when = (value) => (typeof value === 'string' && WHEN.test(value) ? value : null);
const safe = (value) => (Number.isSafeInteger(value) ? value : 0);
// Centavos inteiros, e o mesmo valor já escrito em reais.
const money = (value) => ({ cents: safe(value), formatted: formatCents(safe(value)) });
const moneyOrNull = (value) => (Number.isSafeInteger(value) ? money(value) : null);
const nature = (value, fallback) => (NATURES.has(value) ? value : fallback);
// A natureza diz de onde o número veio: visto no banco, informado pela pessoa, calculado ou estimado.
const natured = (value) => (value && Number.isSafeInteger(value.cents) ? { ...money(value.cents), nature: nature(value.natureza, 'calculado') } : null);

function forecastView(previsao) {
  if (!when(previsao?.ate) || !previsao.saldoDeHoje) {
    return null;
  }

  const expected = previsao.gastoAtePagamento;

  return {
    commitments: {
      bills: money(previsao.compromissos?.contasCents),
      goal: money(previsao.compromissos?.metaCents),
      nature: nature(previsao.compromissos?.natureza, 'informado'),
    },
    daysUntilPayday: Number.isSafeInteger(previsao.dias) ? previsao.dias : null,
    // Sem histórico suficiente não há estimativa: os dois campos vêm nulos, e ninguém deve inventar um número.
    expectedSpending: expected && Number.isSafeInteger(expected.cents)
      ? { ...natured(expected), dailyRate: money(expected.ritmoPorDiaCents), historyDays: Number.isSafeInteger(expected.diasDeHistorico) ? expected.diasDeHistorico : null }
      : null,
    leftoverAtPayday: natured(previsao.sobraNoPagamento),
    payday: when(previsao.ate),
    todayBalance: natured(previsao.saldoDeHoje),
  };
}

function goalView({ alvoCents, faltaCents, nome, pessoas = [], porcento, prazo, totalCents }) {
  const shared = pessoas.length > 1;
  const mine = pessoas.find(({ eu }) => eu);

  return {
    deadline: when(prazo),
    // Em meta com outras pessoas sai só a parte de quem criou a chave: o total, o que falta e a
    // porcentagem revelariam quanto os outros guardaram.
    missing: shared ? null : money(faltaCents),
    name: cleanText(nome),
    percent: shared ? null : Number(porcento) || 0,
    savedByMe: money(mine ? mine.cents : shared ? 0 : totalCents),
    shared,
    target: money(alvoCents),
    total: shared ? null : money(totalCents),
  };
}

function summaryView(painel = {}) {
  const { assinaturas = [], gastos = {}, livre = {}, metas = {}, parcelas = {} } = painel;
  const known = !livre.faltaDado && Number.isSafeInteger(livre.livreCents);

  return {
    bills: known ? (livre.contas || []).map(({ atrasada, cents, data, nome }) => ({ ...money(cents), date: when(data), late: Boolean(atrasada), name: cleanText(nome) })) : [],
    forecast: known ? forecastView(livre.previsao) : null,
    // Nulo quando falta a renda ou o saldo, ou quando o banco não respondeu: sem o dado, não existe
    // "quanto está livre". freeStatus diz qual foi o caso.
    free: known ? money(livre.livreCents) : null,
    freeStatus: known ? 'ok' : livre.bancoFalhou ? 'bank_unavailable' : 'missing_data',
    goals: (metas.comNome || []).map(goalView),
    installments: {
      later: parcelas.depois ? { ...money(parcelas.depois.cents), until: when(parcelas.depois.ate) } : null,
      months: (parcelas.meses || []).filter(({ cents }) => cents > 0).map(({ cents, itens = [], mes }) => ({
        ...money(cents),
        items: itens.map(({ cents: value, fim, nome, numero, total }) => ({ ...money(value), lastMonth: when(fim), name: cleanText(nome), number: Number.isInteger(numero) ? numero : null, of: Number.isInteger(total) ? total : null })),
        month: when(mes),
      })),
      total: money(parcelas.totalCents),
    },
    month: when(gastos.mes),
    recurring: assinaturas.map(({ cents, dia, nome, varia }) => ({ ...money(cents), day: Number.isInteger(dia) ? dia : null, name: cleanText(nome), varies: Boolean(varia) })),
    // O que já está separado do saldo para chegar no valor livre (contas, parcelas, meta do mês).
    reserved: known ? (livre.partes || []).map(({ cents, nome }) => ({ ...money(cents), name: cleanText(nome, 40) })) : [],
    savingThisMonth: metas.mes ? { saved: money(metas.mes.totalCents), target: moneyOrNull(metas.mes.alvoCents) } : null,
    spending: {
      categories: (gastos.categorias || []).map(({ cents, nome }) => ({ ...money(cents), name: cleanText(nome, 40) })),
      total: money(gastos.totalCents),
    },
    updatedAt: when(painel.atualizadoEm),
    yearlyBills: (metas.anuais || []).map(({ alvoCents, atrasada, nome, totalCents, vence }) => ({ due: when(vence), late: Boolean(atrasada), name: cleanText(nome), saved: money(totalCents), target: money(alvoCents) })),
  };
}

// `pending` e `pendingTotal`: partes de contas divididas que a pessoa aceitou e ainda não pagou. Não entram em `total`.
function expensesView({ items = [], month, pendingCents = 0, totalCents }) {
  return {
    count: items.length,
    items: items.map(({ category, cents, date, description, id, pending, source }) => ({
      ...money(cents), category: cleanText(category, 40), date: when(date), description: cleanText(description), id: cleanText(id, 64), pending: pending === true,
      source: cleanText(source, 20),
    })),
    month: when(month),
    pendingTotal: money(pendingCents),
    total: money(totalCents),
  };
}

module.exports = { cleanText, expensesView, money, summaryView };
