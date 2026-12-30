'use strict';

// O que a pessoa lê quando a mesma mensagem (ou a mesma confirmação) chega de novo.
//
// DONE: a primeira vez terminou. Nada a fazer.
// UNFINISHED: a primeira vez ainda consta como em andamento. Ou ela está terminando agora, ou
// parou no meio (queda do banco de dados, reinício do servidor). Nesse caso não dá para afirmar
// que algo foi registrado, e dizer "já foi registrada" seria mentira justamente quando a pessoa
// mais precisa saber. O registro de "em andamento" vence sozinho em poucos minutos.
const DONE = '✅ Essa mensagem já foi registrada antes. Nada foi duplicado.';
const ACTION_DONE = 'Essa ação já foi registrada ✅ Nada foi duplicado.';
const UNFINISHED = [
  '⏳ Recebi isso de novo antes de terminar a primeira vez, então não repeti.',
  '',
  'Veja se já entrou: *últimos gastos*. Se não entrou, tente de novo daqui a uns minutos.',
].join('\n');

module.exports = { ACTION_DONE, DONE, UNFINISHED };
