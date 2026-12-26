'use strict';

const { merchantKey, merchantLabel } = require('../bank/merchant');
const { shortHash } = require('../bank/pluggy-client');

const RULES_PATH = 'regrasEstabelecimento';

function significantTokens(key) {
  return key.split(' ').filter((token) => token.length >= 3);
}

// "Lojas Americanas" vale para "Lojas Americanas SP", mas "Mercado" não vale para
// todo supermercado: a regra é do estabelecimento, não da palavra.
function sameRule(ruleKey, key) {
  if (ruleKey === key) {
    return true;
  }

  const [short, long] = ruleKey.length <= key.length ? [ruleKey, key] : [key, ruleKey];

  return significantTokens(short).length >= 2 && long.startsWith(`${short} `);
}

// O que o bot aprendeu com as correções. Fica só no perfil de quem corrigiu.
function createMerchantRulesService({ financeData, now = () => new Date() }) {
  function pathFor(description) {
    const key = merchantKey(description);

    return key ? `${RULES_PATH}/${shortHash(key, 16)}` : null;
  }

  async function list(tag) {
    return Object.entries((await financeData.read(tag, RULES_PATH)) || {})
      .filter(([, rule]) => rule?.chave)
      .map(([id, rule]) => ({ ...rule, id }));
  }

  async function load(tag) {
    const rules = await list(tag);

    function find(description, field) {
      const key = merchantKey(description);
      const matches = key ? rules.filter((rule) => rule[field] && sameRule(rule.chave, key)) : [];

      return (matches.find((rule) => rule.chave === key) || matches[0])?.[field] || null;
    }

    return {
      categoryFor: (description) => find(description, 'cat'),
      natureFor: (description) => find(description, 'natureza'),
      rules,
    };
  }

  // Devolve as mudanças em vez de gravar, para entrar junto com a correção que gerou a regra.
  function changesFor(description, fields) {
    const path = pathFor(description);

    return path ? {
      [`${path}/chave`]: merchantKey(description),
      [`${path}/criadoEm`]: now().toISOString(),
      [`${path}/nome`]: merchantLabel(description),
      ...Object.fromEntries(Object.entries(fields).map(([field, value]) => [`${path}/${field}`, value])),
    } : {};
  }

  return { changesFor, list, load, pathFor };
}

module.exports = {
  RULES_PATH,
  createMerchantRulesService,
  sameRule,
};
