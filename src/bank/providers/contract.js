'use strict';

// O contrato de um provedor de dados bancários. Todo provedor é SOMENTE LEITURA: não existe
// pagamento, Pix nem transferência, e o contrato não tem lugar para isso.
//
// {
//   name            identificador gravado junto de cada conexão ("pluggy", "simulado", "bancomcp")
//   label           nome mostrado para a pessoa
//   capabilities    { connect, payments: false, read, simulated, webhooks }
//                     connect: 'widget'   a pessoa autoriza em uma tela do provedor aberta na nossa página
//                              'redirect' a pessoa é levada ao site do provedor e volta
//                              'instant'  só o provedor de demonstração: não há banco de verdade
//   isReady         tem as chaves de que precisa
//   isConnectionId  (valor) → o valor tem o formato de um id de conexão deste provedor
//   connectionOf    (ids) → o que o leitor precisa para consultar essas conexões. Fica só no servidor
//   startConnection ({ avoidDuplicates, clientRef, connectionId, noticeUrl, redirectUri }) → { mode, ... }
//                     para a página abrir. `noticeUrl` é onde o provedor avisa que a conexão terminou
//   describeConnection (id) → { id, clientRef, institution } perguntando AO PROVEDOR de quem é a
//                     conexão. É isso que impede uma pessoa de registrar a conexão de outra: o id
//                     que chega do navegador nunca basta
//   closeConnection (id) → encerra a autorização no provedor
//   fetchSnapshot   (connection, { from, to }) → o retrato no formato comum (ver SNAPSHOT_FIELDS)
// }
const METHODS = ['closeConnection', 'connectionOf', 'describeConnection', 'fetchSnapshot', 'isConnectionId', 'startConnection'];
const CONNECT_MODES = new Set(['instant', 'redirect', 'widget']);
const SNAPSHOT_FIELDS = ['accounts', 'available', 'bills', 'from', 'missingValue', 'partial', 'problems', 'rows', 'syncedAt', 'to'];
const NAME = /^[a-z][a-z0-9]{1,19}$/;

// Confere se um objeto cumpre o contrato. Devolve a lista do que está errado (vazia = certo).
function contractProblems(provider) {
  const problems = [];
  const { capabilities = {} } = provider || {};

  if (!NAME.test(provider?.name || '')) {
    problems.push('name precisa ter de 2 a 20 letras minúsculas ou números');
  }

  if (typeof provider?.label !== 'string' || !provider.label.trim()) {
    problems.push('label ausente');
  }

  if (typeof provider?.isReady !== 'boolean') {
    problems.push('isReady precisa ser verdadeiro ou falso');
  }

  METHODS.filter((method) => typeof provider?.[method] !== 'function').forEach((method) => problems.push(`falta ${method}()`));

  if (!CONNECT_MODES.has(capabilities.connect)) {
    problems.push('capabilities.connect inválido');
  }

  ['read', 'simulated', 'webhooks'].filter((flag) => typeof capabilities[flag] !== 'boolean').forEach((flag) => problems.push(`capabilities.${flag} precisa ser verdadeiro ou falso`));

  // Um provedor que só consulta não pode se anunciar como meio de pagamento.
  if (capabilities.payments !== false) {
    problems.push('capabilities.payments precisa ser false: provedores bancários são somente leitura');
  }

  if (capabilities.connect === 'instant' && capabilities.simulated !== true) {
    problems.push('só o provedor de demonstração conecta sem um banco de verdade');
  }

  return problems;
}

module.exports = { CONNECT_MODES, METHODS, SNAPSHOT_FIELDS, contractProblems };
