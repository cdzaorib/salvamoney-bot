'use strict';

const { ApiError } = require('./kit');

// O que as regras responderam quando não fizeram o que foi pedido, na língua da API: o status, o código estável e, em
// alguns casos, quanto esperar. Um código que não está aqui é um erro de programação, e não uma resposta.
const PROBLEMS = {
  accepted_before: [409, 'already_accepted'],
  alone: [409, 'account_closed'],
  answered_before: [409, 'nothing_to_answer'],
  awaiting_answer: [409, 'awaiting_acceptance'],
  below_paid: [422, 'below_paid'],
  busy: [503, 'busy', 2],
  cancelled: [409, 'charge_cancelled'],
  card_bill: [409, 'card_bill'],
  changed: [409, 'changed'],
  contested: [409, 'charge_contested'],
  expense_changed: [409, 'expense_unavailable'],
  expired: [409, 'expired'],
  imported: [409, 'expense_imported'],
  installments: [409, 'expense_in_installments'],
  invalid: [422, 'invalid_amount'],
  invalid_people: [422, 'invalid_people'],
  invalid_total: [422, 'invalid_shares'],
  invalid_value: [422, 'invalid_amount'],
  limit: [409, 'limit_reached'],
  needs_value: [422, 'needs_amount'],
  no_one: [409, 'no_one_left'],
  no_proposal: [409, 'nothing_to_answer'],
  not_allowed: [409, 'not_allowed'],
  not_due: [409, 'not_due'],
  not_found: [404, 'not_found'],
  not_friends: [409, 'not_friends'],
  nothing: [409, 'nothing_to_settle'],
  one_way: [409, 'nothing_to_settle'],
  own_proposal: [403, 'not_your_role'],
  paid_before: [409, 'already_paid'],
  payment_waiting: [409, 'payment_awaiting_confirmation'],
  refused_before: [409, 'charge_refused'],
  same_value: [409, 'same_amount'],
  shared: [409, 'expense_shared'],
  silenced: [409, 'reminders_muted'],
  too_high: [422, 'amount_too_high'],
};

function problemOf(code, extra = {}) {
  if (!PROBLEMS[code]) {
    throw new Error(`Resposta sem tradução na API: ${code}`);
  }

  const [status, name, retryAfterSeconds = null] = PROBLEMS[code];

  return new ApiError(status, name, { retryAfterSeconds, ...extra });
}

// Cedo demais para repetir: diz a partir de quando, e quantos segundos faltam.
const tooSoon = (until, nowMs, extra = {}) => new ApiError(429, 'too_soon', { retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(until) - nowMs) / 1000)), until, ...extra });

module.exports = { PROBLEMS, problemOf, tooSoon };
