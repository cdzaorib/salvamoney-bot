'use strict';

const { fromCents, toCents } = require('./finance-utils');

// O andamento de uma cobrança, compatível com o campo antigo "status".
//
// `estado` resume três perguntas que andam separadas:
//   aceite      quem recebeu reconhece a despesa?
//   pagamento   o dinheiro já foi enviado, e quem cobrou confirmou que chegou?
//   fatura      a compra foi no cartão: a fatura já fechou?
// A fatura controla só quando cobrar e quando vence. Reconhecer a despesa não depende dela.
const ESTADOS = Object.freeze({
  ACEITA: 'aceita',
  AGUARDANDO_ACEITE: 'aguardando_aceite',
  AGUARDANDO_FECHAMENTO: 'aguardando_fechamento',
  CANCELADA: 'cancelada',
  CONTESTADA: 'contestada',
  DISPONIVEL: 'disponivel_pagamento',
  INFORMADO: 'pagamento_informado',
  PAGA: 'paga',
  PARCIAL: 'pagamento_parcial',
  RECUSADA: 'recusada',
});

const LABELS = {
  aceita: 'aceita',
  aguardando_aceite: 'aguardando aceite',
  aguardando_fechamento: 'aguardando fechamento',
  cancelada: 'cancelada',
  contestada: 'contestada',
  disponivel_pagamento: 'disponível para pagamento',
  pagamento_informado: 'pagamento informado',
  pagamento_parcial: 'pagamento parcial',
  paga: 'paga',
  recusada: 'recusada',
};

const LEGACY_TO_ESTADO = {
  aceita: ESTADOS.ACEITA,
  cancelada: ESTADOS.CANCELADA,
  paga: ESTADOS.PAGA,
  pendente: ESTADOS.AGUARDANDO_ACEITE,
  recusada: ESTADOS.RECUSADA,
};

const ESTADO_TO_LEGACY = {
  aceita: 'aceita',
  aguardando_aceite: 'pendente',
  aguardando_fechamento: 'aceita',
  cancelada: 'cancelada',
  contestada: 'pendente',
  disponivel_pagamento: 'aceita',
  pagamento_informado: 'aceita',
  pagamento_parcial: 'aceita',
  paga: 'paga',
  recusada: 'recusada',
};

const ACEITE = Object.freeze({
  ACEITA: 'aceita',
  AGUARDANDO: 'aguardando',
  CANCELADA: 'cancelada',
  // Contestada sem dizer o valor certo: quem cobrou precisa corrigir.
  CORRECAO: 'aguardando_correcao',
  CONTESTADA: 'contestada',
  RECUSADA: 'recusada',
});

const PAGAMENTO = Object.freeze({
  ABERTO: 'aberto',
  INFORMADO: 'informado',
  PAGO: 'pago',
  PARCIAL: 'parcial',
});

const FATURA = Object.freeze({
  ABERTA: 'aberta',
  FECHADA: 'fechada',
  SEM_FATURA: 'sem_fatura',
});

const INVOICE_STATES = new Set([ESTADOS.AGUARDANDO_FECHAMENTO, ESTADOS.DISPONIVEL]);
const FINAL_STATES = new Set([ESTADOS.PAGA, ESTADOS.RECUSADA, ESTADOS.CANCELADA]);
const PAYABLE_STATES = new Set([
  ESTADOS.AGUARDANDO_ACEITE,
  ESTADOS.ACEITA,
  ESTADOS.AGUARDANDO_FECHAMENTO,
  ESTADOS.DISPONIVEL,
  ESTADOS.PARCIAL,
]);

// As cobranças de antes guardavam só o momento da resposta, e recusar também é responder.
const wasAccepted = (charge) => Boolean(charge?.aceitaEm ||
  (charge?.respondedAt && charge.estado !== ESTADOS.RECUSADA && charge.status !== 'recusada'));

function storedEstado(charge) {
  const estado = LABELS[charge?.estado] ? charge.estado : LEGACY_TO_ESTADO[charge?.status] || ESTADOS.AGUARDANDO_ACEITE;

  // Antes, a conta dividida no cartão já nascia esperando a fatura, sem ninguém ter reconhecido a despesa.
  // Sem a resposta de quem recebeu, ela ainda espera o aceite, com a fatura aberta ou fechada.
  return INVOICE_STATES.has(estado) && !wasAccepted(charge) ? ESTADOS.AGUARDANDO_ACEITE : estado;
}

// Estado efetivo: "aguardando fechamento" vira "disponível" quando a data estimada chega.
function estadoDe(charge, todayIso = null) {
  const estado = storedEstado(charge);

  if (estado === ESTADOS.AGUARDANDO_FECHAMENTO && todayIso && charge?.fechamentoPrevisto &&
    String(charge.fechamentoPrevisto) <= String(todayIso)) {
    return ESTADOS.DISPONIVEL;
  }

  return estado;
}

function legacyStatusFor(estado) {
  return ESTADO_TO_LEGACY[estado] || 'pendente';
}

function valorCobradoCents(charge) {
  return toCents(charge?.valorCobrado);
}

function valorPagoCents(charge) {
  if (storedEstado(charge) === ESTADOS.PAGA && (charge?.valorPago === undefined || charge?.valorPago === null)) {
    return valorCobradoCents(charge);
  }

  return toCents(charge?.valorPago || 0);
}

function saldoCents(charge) {
  return Math.max(0, valorCobradoCents(charge) - valorPagoCents(charge));
}

function saldo(charge) {
  return fromCents(saldoCents(charge));
}

function isOpen(charge, todayIso = null) {
  return !FINAL_STATES.has(estadoDe(charge, todayIso));
}

function isPayable(charge, todayIso = null) {
  return PAYABLE_STATES.has(estadoDe(charge, todayIso)) && saldoCents(charge) > 0;
}

function label(estado) {
  return LABELS[estado] || estado;
}

const hasInvoice = (charge) => Boolean(charge?.cartaoId && charge?.fechamentoPrevisto);

// Para onde a cobrança volta quando o aceite, a contestação ou um pagamento informado se resolvem.
function baseEstado(charge, todayIso = null) {
  if (!wasAccepted(charge)) {
    return ESTADOS.AGUARDANDO_ACEITE;
  }

  if (valorPagoCents(charge) > 0) {
    return saldoCents(charge) > 0 ? ESTADOS.PARCIAL : ESTADOS.PAGA;
  }

  if (hasInvoice(charge)) {
    return todayIso && String(charge.fechamentoPrevisto) <= String(todayIso) ? ESTADOS.DISPONIVEL : ESTADOS.AGUARDANDO_FECHAMENTO;
  }

  return ESTADOS.ACEITA;
}

function aceiteDe(charge) {
  switch (storedEstado(charge)) {
    case ESTADOS.AGUARDANDO_ACEITE: return ACEITE.AGUARDANDO;
    case ESTADOS.CANCELADA: return ACEITE.CANCELADA;
    case ESTADOS.CONTESTADA: return charge.contestacao?.valorSugerido ? ACEITE.CONTESTADA : ACEITE.CORRECAO;
    case ESTADOS.RECUSADA: return ACEITE.RECUSADA;
    // Quem informou um pagamento, ou já pagou, reconheceu a despesa.
    default: return ACEITE.ACEITA;
  }
}

function pagamentoDe(charge) {
  switch (storedEstado(charge)) {
    case ESTADOS.INFORMADO: return PAGAMENTO.INFORMADO;
    case ESTADOS.PAGA: return PAGAMENTO.PAGO;
    default: return valorPagoCents(charge) > 0 ? PAGAMENTO.PARCIAL : PAGAMENTO.ABERTO;
  }
}

function faturaDe(charge, todayIso) {
  if (!hasInvoice(charge)) {
    return FATURA.SEM_FATURA;
  }

  return String(charge.fechamentoPrevisto) <= String(todayIso) ? FATURA.FECHADA : FATURA.ABERTA;
}

// As três respostas de uma vez, mais o que o tempo muda sozinho: a cobrança reconhecida e vencida.
function situationOf(charge, todayIso) {
  const aceite = aceiteDe(charge);
  const pagamento = pagamentoDe(charge);

  return {
    aceite,
    estado: estadoDe(charge, todayIso),
    fatura: faturaDe(charge, todayIso),
    pagamento,
    vencida: aceite === ACEITE.ACEITA && pagamento !== PAGAMENTO.PAGO && Boolean(charge.vencimento) && String(charge.vencimento) < String(todayIso),
  };
}

module.exports = {
  ACEITE,
  ESTADOS,
  FATURA,
  FINAL_STATES,
  PAGAMENTO,
  aceiteDe,
  baseEstado,
  estadoDe,
  hasInvoice,
  isOpen,
  isPayable,
  label,
  legacyStatusFor,
  saldo,
  saldoCents,
  situationOf,
  storedEstado,
  valorCobradoCents,
  valorPagoCents,
  wasAccepted,
};
