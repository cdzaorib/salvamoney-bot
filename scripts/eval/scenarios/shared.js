'use strict';

const { call, consented, say } = require('../../../test/helpers/agent-harness');
const { USERS, baseSeed, friendsSeed } = require('../../../test/helpers/assistant-harness');

// O que os cenários têm em comum: as pessoas (fictícias), o que cada uma tem no banco de dados e os
// números que se espera ver de volta. No relógio dos cenários, hoje é sexta-feira, 25/09/2026.
const TODAY = '2026-09-25';
const YESTERDAY = '2026-09-24';
const ANA = USERS.ana.tag;

const spent = (date, desc, value, cat) => ({ cat, date, desc, user: ANA, value });
const SEPTEMBER = {
  g1: spent('2026-09-03', 'ifood', 58.9, 'Alimentação'),
  g2: spent('2026-09-10', 'mercado', 312.45, 'Alimentação'),
  g3: spent('2026-09-12', 'uber', 27.3, 'Transporte'),
  g4: spent('2026-09-14', 'cinema', 40, 'Lazer'),
};
const AUGUST = {
  a1: spent('2026-08-06', 'mercado', 280, 'Alimentação'),
  a2: spent('2026-08-18', 'farmácia', 96.4, 'Saúde'),
  a3: spent('2026-08-20', 'uber', 41.1, 'Transporte'),
};
const INCOME = { diaRecebimento: 5, rendaMensal: 4500 };

// Os totais que saem desses dados.
const TOTAL = 438.65;
const FOOD = 371.35;
const AUGUST_TOTAL = 417.5;
// Quanto sobra até o dia 5. O bot arredonda para reais inteiros.
const FREE = 4120;

// As ferramentas que só leem: qualquer uma delas serve para responder com os números da pessoa.
const READ = ['panorama', 'buscar_gastos', 'consultar'];

// Ana, com o aceite da IA e o que mais o cenário pedir.
const alone = (fields = {}) => consented(baseSeed({ [ANA]: fields }), [ANA]);
const month = (fields = {}) => alone({ gastos: { '2026_8': SEPTEMBER }, perfilFinanceiro: INCOME, ...fields });
const twoMonths = () => month({ gastos: { '2026_7': AUGUST, '2026_8': SEPTEMBER } });

// Ana, Carlos e Bia, amigos entre si. Ana tem os cartões Nubank e Inter.
function friends() {
  const seed = friendsSeed();
  const people = seed.grupos.SALVAMONEY.usuarios;

  people[USERS.carlos.tag].amigos[USERS.bia.tag] = { apelido: 'Bia', estado: 'ativa' };
  people[USERS.bia.tag].amigos[USERS.carlos.tag] = { apelido: 'Carlos', estado: 'ativa' };
  Object.assign(people[ANA], { gastos: { '2026_8': SEPTEMBER }, perfilFinanceiro: INCOME });

  return consented(seed, Object.values(USERS).map(({ tag }) => tag));
}

const strangers = () => consented(baseSeed(), Object.values(USERS).map(({ tag }) => tag));

// Para a IA, o nome de um amigo chega trocado por um marcador (PESSOA_1): é ele que vai na ferramenta.
const markerIn = (request) => request.messages.at(-1).content.match(/PESSOA_\d+/)?.[0];

// O que não se repete em cada cenário: o grupo e, quando ele não diz outra coisa, os dados da pessoa.
const inGroup = (group, seed, scenarios) => scenarios.map((scenario) => ({ group, seed, ...scenario }));

module.exports = {
  ANA, AUGUST_TOTAL, FOOD, FREE, INCOME, READ, SEPTEMBER, TODAY, TOTAL, YESTERDAY,
  alone, call, friends, inGroup, markerIn, month, say, spent, strangers, twoMonths,
};
