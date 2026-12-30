'use strict';

// Os cenários da avaliação. Cada um tem o grupo, o que ele testa (`what`), a situação das pessoas
// (`seed`), o que elas escrevem (`turns`) e o que se espera do comportamento (`expect`): ferramenta
// usada, valor exato vindo do banco, o que foi ou não gravado, quem foi avisado, tamanho e forma da
// resposta. Nada aqui confere uma frase esperada.
//
// `script` é o que um modelo que se comporta bem faria (`fast`, o do modelo barato). Só vale no modo
// simulado. No modo real, quem responde é o modelo configurado.
const SCENARIOS = [...require('./talk'), ...require('./money'), ...require('./friends'), ...require('./limits')];
// Provedor falhando ou desligado: só no modo simulado.
const FAILURES = require('./failures');
// O que ainda não funciona como deveria. Aparece à parte e não reprova a avaliação.
const GAPS = require('./gaps');

module.exports = { FAILURES, GAPS, SCENARIOS };
