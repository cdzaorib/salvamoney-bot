'use strict';

const { contractProblems } = require('./contract');
const { createPluggyProvider } = require('./pluggy');
const { DEFAULT_PROVIDER, SELECTABLE, SIMULATED_PROVIDER, resolveBankProvider } = require('./select');
const { createSimulatedProvider } = require('./simulated');

// Os provedores bancários deste servidor. Um só fica ativo para novas conexões; os outros continuam
// disponíveis para ler e encerrar as conexões que nasceram com eles.
function createBankProviders({ fetchImpl = fetch, nodeEnv = 'development', now = () => new Date(), provider, settings = {} } = {}) {
  const chosen = resolveBankProvider(provider, { nodeEnv });

  if (chosen.error) {
    throw new Error(chosen.error);
  }

  const all = new Map();
  const add = (candidate) => {
    const problems = contractProblems(candidate);

    if (problems.length) {
      throw new Error(`Provedor bancário "${candidate?.name}" fora do contrato: ${problems.join('; ')}.`);
    }

    all.set(candidate.name, candidate);
  };

  add(createPluggyProvider({ ...settings.pluggy, fetchImpl, now }));

  if (chosen.name === SIMULATED_PROVIDER) {
    add(createSimulatedProvider({ now }));
  }

  if (all.get(chosen.name).capabilities.read !== true) {
    throw new Error(`Provedor bancário "${chosen.name}" não lê dados e não pode atender às conexões.`);
  }

  return {
    active: all.get(chosen.name),
    // Conexões antigas não dizem de qual provedor são: nasceram no Pluggy.
    byName: (name) => all.get(name || DEFAULT_PROVIDER) || null,
    names: [...all.keys()],
  };
}

module.exports = { DEFAULT_PROVIDER, SELECTABLE, SIMULATED_PROVIDER, createBankProviders, resolveBankProvider };
