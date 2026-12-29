'use strict';

// O motor de regras devolve isto quando não reconhece o pedido, em vez de uma frase pronta.
// Só o agente recebe: quem chama sem agente continua recebendo a frase de sempre.
const NOT_UNDERSTOOD = Symbol('nao_entendido');

module.exports = { NOT_UNDERSTOOD };
