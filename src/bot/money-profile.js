'use strict';

const { validDay } = require('./card-cycle');
const { fromCents, toCents } = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { sessionTag } = require('./user-data');

// Quanto entra por mês, em que dia cai e quanto a pessoa quer gastar: o que o painel mostra e corrige do perfil. São os
// mesmos campos que "recebo 3000 todo dia 5", "ganho entre 2000 e 4000" e "definir orçamento 2000" gravam, e "desfazer" no
// WhatsApp também volta o que foi mudado aqui.
const NODE = 'perfilFinanceiro';
const VARIABLE = 'variavel';
const centsOf = (value) => (Number(value) > 0 ? toCents(value) : null);

function profileView(profile) {
  const { conservadora, media, variavel } = incomeInfo(profile);

  return {
    budgetCents: centsOf(profile.orcamentoMensal),
    // O que entra nas contas: com renda variável, a parte com que dá para contar.
    countedCents: centsOf(conservadora),
    isVariable: variavel,
    minimumCents: variavel ? centsOf(profile.rendaMinima) : null,
    monthlyCents: centsOf(media),
    payday: validDay(profile.diaRecebimento),
  };
}

function createMoneyProfile({ financeData }) {
  const load = async (tag) => (await financeData.read(tag, NODE)) || {};

  async function get(session) {
    return profileView(await load(sessionTag(session)));
  }

  // Só o que veio no pedido. A renda vem inteira: trocar o tipo sem dizer o valor deixaria um número velho valendo.
  async function change(session, { budgetCents = null, income = null, payday = null }) {
    const tag = sessionTag(session);
    const profile = await load(tag);
    const wanted = {
      ...(budgetCents === null ? {} : { orcamentoMensal: fromCents(budgetCents) }),
      ...(payday === null ? {} : { diaRecebimento: payday }),
      ...(income === null ? {} : {
        rendaMedia: income.isVariable ? fromCents(income.monthlyCents) : null,
        // Quem lê só este campo conta com ele inteiro: com renda variável ele fica vazio, como em "ganho entre 2000 e 4000".
        rendaMensal: income.isVariable ? null : fromCents(income.monthlyCents),
        rendaMinima: income.isVariable && income.minimumCents ? fromCents(income.minimumCents) : null,
        tipoRenda: income.isVariable ? VARIABLE : 'fixa',
      }),
    };
    const next = { ...profile, ...wanted };

    if (JSON.stringify(profileView(next)) === JSON.stringify(profileView(profile))) {
      return { changed: false, profile: profileView(profile) };
    }

    await financeData.note(tag, Object.fromEntries(Object.entries(wanted).filter(([name, value]) => value !== (profile[name] ?? null)).map(([name, value]) => [`${NODE}/${name}`, value])));

    return { changed: true, profile: profileView(next) };
  }

  return { change, get };
}

module.exports = { createMoneyProfile };
