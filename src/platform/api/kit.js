'use strict';

const { createHash } = require('node:crypto');

// O que as rotas de gastos e de contas entre amigos usam: um formato só de erro, a conferência do que chegou, a paginação e
// a proteção contra o mesmo pedido enviado duas vezes.

// ─── ERROS ────────────────────────────────────────────────
// O código é estável e é ele que o painel compara. A mensagem já vem pronta para mostrar.
const MESSAGES = {
  account_closed: 'Essa pessoa não tem mais conta no SalvaMoney.',
  already_accepted: 'Essa cobrança já foi aceita.',
  already_paid: 'Essa cobrança já está paga.',
  amount_too_high: 'O valor é maior do que pode ser.',
  awaiting_acceptance: 'Essa cobrança ainda espera uma resposta.',
  below_paid: 'O valor não pode ser menor do que já foi pago.',
  blocked_by_you: 'Você bloqueou essa pessoa. Desbloqueie antes de convidar.',
  busy: 'Outra mudança nessas contas ainda está terminando. Tente de novo em alguns segundos.',
  card_bill: 'Pagamento de fatura não entra como gasto, porque as compras do cartão já contam. Se foi uma compra, diga o que foi.',
  changed: 'Essas contas mudaram enquanto você decidia. Confira de novo.',
  charge_cancelled: 'Essa cobrança foi cancelada.',
  charge_contested: 'O valor dessa cobrança está em discussão.',
  charge_refused: 'Essa cobrança foi recusada.',
  daily_limit: 'Você chegou ao limite de hoje. Tente de novo amanhã.',
  different_people: 'Escolha cobranças de uma pessoa só.',
  expense_imported: 'Esse gasto veio do banco ou da fatura: aqui só a categoria muda.',
  expense_in_installments: 'O valor e a data de uma compra parcelada não mudam. Apague as parcelas e anote de novo.',
  expense_shared: 'Esse gasto é a sua parte de uma conta com outra pessoa: ele acompanha a cobrança.',
  expense_unavailable: 'Esse gasto mudou, foi apagado ou já é de uma divisão.',
  expired: 'Esse pedido já não vale mais.',
  idempotency_conflict: 'Essa chave de repetição já foi usada em um pedido diferente.',
  idempotency_key_required: 'Falta o cabeçalho Idempotency-Key.',
  invalid_amount: 'Valor inválido.',
  invalid_fields: 'Confira os campos do pedido.',
  invalid_people: 'Confira quem participa dessa conta.',
  invalid_shares: 'As partes não fecham com o total da conta.',
  in_progress: 'O envio anterior deste pedido ainda está terminando. Tente de novo em alguns segundos.',
  installments_not_allowed: 'Essa conta não pode ser parcelada agora.',
  limit_reached: 'Você chegou ao limite permitido.',
  needs_amount: 'Diga qual é o valor certo.',
  nickname_taken: 'Você já tem um amigo com esse apelido.',
  no_account: 'Esse número ainda não tem conta no SalvaMoney.',
  no_one_left: 'Não há com quem dividir essa parte.',
  not_allowed: 'Não é possível fazer isso com essa pessoa.',
  not_found: 'Não encontrado.',
  not_due: 'Ainda não é o dia dessa divisão.',
  not_friends: 'Vocês precisam ser amigos para isso.',
  not_your_role: 'Só a outra pessoa pode fazer isso.',
  nothing_to_answer: 'Não há nada esperando essa resposta.',
  nothing_to_settle: 'Não há contas dos dois lados para juntar.',
  payment_awaiting_confirmation: 'Há um pagamento esperando confirmação.',
  person_not_found: 'Não encontrei essa pessoa.',
  proposal_open: 'Já existe uma proposta esperando resposta.',
  reminders_muted: 'Essa pessoa preferiu não receber lembretes dessa conta.',
  same_amount: 'Esse já é o valor da cobrança.',
  too_soon: 'Ainda é cedo para repetir isso.',
  yourself: 'Esse PIN ou número é seu.',
};

// `extra` vai ao lado de `error` na resposta: o limite, a cobrança como ela está agora.
class ApiError extends Error {
  constructor(status, code, { fields = null, retryAfterSeconds = null, ...extra } = {}) {
    super(MESSAGES[code] || code);
    Object.assign(this, { code, extra, fields, retryAfterSeconds, status });
  }
}

// ─── O QUE CHEGOU NO PEDIDO ───────────────────────────────
// Cada campo diz como se lê. O que estiver errado volta tudo de uma vez, com o caminho de cada campo, e um campo que a
// rota não conhece é um erro: um "amount" no lugar de "amountCents" não pode passar em silêncio.
const MAX_CENTS = 10_000_000_00;
const CONTROL = /[\p{Cc}\p{Cf}]/gu;

const field = (convert) => ({ fallback = null, required = false, ...options } = {}) => (raw, fail) => {
  if (raw === undefined || raw === null || raw === '') {
    return required ? fail('required') : fallback;
  }

  return convert(raw, fail, options);
};

function isDay(value) {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00.000Z`) : null;

  return Boolean(at) && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

const number = (raw) => (typeof raw === 'string' && /^\d{1,12}$/.test(raw) ? Number(raw) : raw);
const matching = (fits) => field((raw, fail, options) => (typeof raw === 'string' && fits(raw, options) ? raw : fail('invalid')));
const whole = field((raw, fail, { max = Number.MAX_SAFE_INTEGER, min = 0 }) => {
  const value = number(raw);

  return !Number.isInteger(value) ? fail('invalid') : value < min ? fail('too_small') : value > max ? fail('too_big') : value;
});

const is = {
  bool: field((raw, fail) => (typeof raw === 'boolean' ? raw : ['true', 'false'].includes(raw) ? raw === 'true' : fail('invalid'))),
  cents: (options = {}) => whole({ max: MAX_CENTS, min: 1, ...options }),
  day: matching(isDay),
  integer: whole,
  // Uma lista. `of` lê cada item, e o caminho do erro diz qual deles.
  list: field((raw, fail, { max = 100, min = 0, of }) => {
    if (!Array.isArray(raw)) {
      return fail('invalid');
    }

    return raw.length < min ? fail('too_small') : raw.length > max ? fail('too_big') : raw.map((item, index) => of(item, (problem, path = '') => fail(problem, `[${index}]${path}`)));
  }),
  month: matching((raw) => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(raw)),
  object: field((raw, fail, { shape }) => shaped(raw, shape, (problem, path) => fail(problem, path ? `.${path}` : ''))),
  oneOf: matching((raw, { values }) => values.includes(raw)),
  percent: field((raw, fail) => (typeof raw === 'number' && raw > 0 && raw <= 100 ? raw : fail('invalid'))),
  // Os valores aceitos separados por vírgula, como em ?status=paid,accepted.
  several: field((raw, fail, { values }) => {
    const list = String(raw).split(',').filter(Boolean);

    return list.length && list.every((item) => values.includes(item)) ? list : fail('invalid');
  }),
  // Um texto curto, em uma linha só. `label` é o nome de uma conta: sai nos avisos do WhatsApp de outra pessoa, então
  // não leva endereço de site nem marcas de negrito.
  text: field((raw, fail, { label = false, max = 200 }) => {
    if (typeof raw !== 'string') {
      return fail('invalid');
    }

    const clean = raw.replace(CONTROL, ' ').replace(label ? /[*_~`<>]/g : /$^/, ' ').replace(/\s+/g, ' ').trim();

    return !clean ? fail('invalid') : clean.length > max ? fail('too_long') : label && /:\/\/|\bwww\./i.test(clean) ? fail('invalid') : clean;
  }),
  token: matching((raw, { pattern }) => pattern.test(raw)),
};

function shaped(raw, shape, fail, { ignoreUnknown = false } = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('invalid', '');
  }

  if (!ignoreUnknown) {
    Object.keys(raw).filter((name) => !Object.hasOwn(shape, name)).forEach((name) => fail('unknown', name.slice(0, 40)));
  }

  return Object.fromEntries(Object.entries(shape).map(([name, read]) => [name, read(Object.hasOwn(raw, name) ? raw[name] : undefined, (problem, path = '') => fail(problem, `${name}${path}`))]));
}

function read(raw, shape, options) {
  const fields = {};
  const values = shaped(raw ?? {}, shape, (problem, path) => {
    fields[path || 'body'] = problem;
  }, options);

  if (Object.keys(fields).length) {
    throw new ApiError(400, 'invalid_fields', { fields });
  }

  return values;
}

// Os filtros do endereço (?limit=20&status=paid). Aqui um nome desconhecido não atrapalha ninguém.
const readQuery = (req, shape) => read(req.query, shape, { ignoreUnknown: true });

// Um PATCH leva só o que muda, e pelo menos uma coisa.
function readChanges(req, shape) {
  const values = read(req.body, shape);

  if (Object.values(values).every((value) => value === null)) {
    throw new ApiError(400, 'invalid_fields', { fields: { body: 'required' } });
  }

  return values;
}

// ─── PÁGINAS ──────────────────────────────────────────────
// A próxima página começa depois do último item que já saiu, e não em uma posição: nada se repete nem some quando a
// lista muda entre uma página e outra. O cursor só leva datas e identificadores públicos.
const PAGE = { cursor: is.text({ max: 600 }), limit: is.integer({ fallback: 50, max: 100, min: 1 }) };

function compareKeys(a, b) {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] < b[index] ? -1 : 1;
    }
  }

  return 0;
}

function cursorFrom(raw, example) {
  let key = null;

  try {
    key = raw === null ? null : JSON.parse(Buffer.from(raw, 'base64url').toString());
  } catch {
    key = [];
  }

  if (key && (!Array.isArray(key) || (example && (key.length !== example.length || key.some((value, index) => typeof value !== typeof example[index]))))) {
    throw new ApiError(400, 'invalid_fields', { fields: { cursor: 'invalid' } });
  }

  return key;
}

function paginate(items, { cursor, descending = false, keyOf, limit }) {
  const direction = descending ? -1 : 1;
  const rows = items.map((item) => ({ item, key: keyOf(item) })).sort((a, b) => direction * compareKeys(a.key, b.key));
  const from = cursorFrom(cursor, rows[0]?.key);
  const rest = from ? rows.filter(({ key }) => direction * compareKeys(key, from) > 0) : rows;
  const page = rest.slice(0, limit);

  return { items: page.map(({ item }) => item), nextCursor: rest.length > limit ? Buffer.from(JSON.stringify(page.at(-1).key)).toString('base64url') : null };
}

// ─── O MESMO PEDIDO DUAS VEZES ────────────────────────────
const KEY = /^[\w-]{8,64}$/;
const IN_PROGRESS_SECONDS = 3;

// O navegador repete um pedido quando a rede cai ou a pessoa toca duas vezes. O cabeçalho Idempotency-Key diz que é o
// mesmo: a segunda vez não faz nada de novo. Nos pedidos que movem dinheiro ele é obrigatório.
function idempotencyKey(req, { required = false } = {}) {
  const key = req.get('idempotency-key') || null;

  if (!key && required) {
    throw new ApiError(400, 'idempotency_key_required');
  }

  if (key && !KEY.test(key)) {
    throw new ApiError(400, 'invalid_fields', { fields: { 'Idempotency-Key': 'invalid' } });
  }

  return key;
}

const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 32);

// Roda `work` uma vez por chave. Um erro solta a chave: o pedido não aconteceu e pode ser corrigido e repetido.
function createOnce(store) {
  return async function once(req, { required = false, route, tag }, work) {
    const key = idempotencyKey(req, { required });

    if (!key || !store) {
      return { repeated: false, result: await work() };
    }

    const { duplicate, mismatch, result, unfinished } = await store.run({ content: fingerprint(req.body), execute: work, key: `api:${route}:${key}`, scope: tag, tipo: `api ${route}` });

    if (mismatch) {
      throw new ApiError(409, 'idempotency_conflict');
    }

    if (unfinished) {
      throw new ApiError(503, 'in_progress', { retryAfterSeconds: IN_PROGRESS_SECONDS });
    }

    return { repeated: duplicate, result };
  };
}

module.exports = { ApiError, MAX_CENTS, MESSAGES, PAGE, createOnce, fingerprint, idempotencyKey, is, paginate, read, readChanges, readQuery };
