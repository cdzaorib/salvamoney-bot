'use strict';

const { getContext } = require('../ai/request-context');
const { requestIdOf, sum } = require('../social/charge-ledger');
const { planOf } = require('../social/charge-plan');
const { PAY_OPTIONS, amountText, detailsText, informedCents, itemLine, named, parcelLines, shortDate } = require('../social/charge-texts');
const { groupBy, isContested, isInformed } = require('../social/charge-view');
const { numberOf, readPlan, readPlanAnswer } = require('./agreement-commands');
const { computeCycle, isoFrom, parseIso } = require('./card-cycle');
const { createChargeAnswers } = require('./charge-answers');
const { createChargeBoard, sideOf } = require('./charge-board');
const { MONEY, parseObligationCommand, readPromise, speaksOf } = require('./charge-commands');
const { chargeTitle, createChargeNumbers } = require('./charge-list');
const { createChargeLists } = require('./charge-lists');
const { NOT_FOUND, planProblem, replyTo } = require('./charge-replies');
const { ESTADOS, hasInvoice, isOpen, isPayable, label, saldoCents, storedEstado, valorCobradoCents, wasAccepted } = require('./charge-state');
const { formatCents, joinNames, normalizedCommand, parsePositiveMoney, toCents } = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { readAsSaid } = require('./open-question');
const { takePeriod } = require('./period-text');
const { takeNext } = require('./relative-date');
const { hasOpenQuestion, sessionTag } = require('./user-data');

// A conversa sobre as contas com os amigos: entende de qual conta a pessoa fala, pergunta quando há dúvida e escolhe
// as palavras. As regras (quem pode o quê, o dinheiro, os avisos) ficam em src/social, que o painel web também usa.
//
// Nada que envolva dinheiro é adivinhado: com duas contas possíveis, o bot pergunta qual é.
const QUESTIONS = new Set(['charge_choice', 'charge_confirm', 'charge_count', 'charge_date', 'charge_open', 'charge_pick', 'charge_value']);
// As perguntas de antes desta versão, que podem estar abertas durante uma atualização do servidor.
const OLD_QUESTIONS = new Set(['approve_suggestion', 'cancel_charge', 'confirm_receipt', 'inform_payment']);
const RECENT_MS = 48 * 60 * 60 * 1000;
const NOTHING_CHANGED = 'Tudo bem, não mudei nada.';
const KEPT = 'Sem problema, fica guardado. Quando quiser resolver: *pendências*';
const CHANGED = 'Essa conta mudou enquanto a gente conversava.';
const GONE = 'Essa conta já foi resolvida. Para ver o que está em aberto: *cobranças*';
const NO_SPLIT = 'Não encontrei essa divisão entre as que estão em aberto. Veja: *contas que dividi*';

// O nome de cada ação, do jeito que o leitor de frases (charge-commands.js) a chama.
const ACTION_OF = {
  accept: 'aceitar', approve_suggestion: 'concordar', cancel: 'cancelar', confirm_receipt: 'recebi', contest: 'contestar', deny_receipt: 'nao_recebi',
  details: 'detalhes', inform_payment: 'paguei', keep: 'manter', promise: 'prometer', propose: 'propor', refuse: 'recusar', remind: 'lembrar', silence: 'silenciar',
};
// Sem nenhuma conta que sirva para a ação, e sem outro assunto possível para a frase.
const NOTHING_TO = {
  aceitar: 'Não encontrei nenhuma cobrança esperando a sua resposta.',
  cancelar: 'Não encontrei essa cobrança entre as que você enviou. Veja: *cobranças*',
  concordar: 'Não há contestação esperando a sua resposta.',
  contestar: 'Não encontrei essa cobrança entre as que você deve. Veja: *cobranças*',
  lembrar: 'Não encontrei cobrança em aberto com essa pessoa. Veja: *cobranças*',
  manter: 'Não há contestação esperando a sua resposta.',
  nao_recebi: 'Não há pagamento informado aguardando sua confirmação.',
  parcelar: 'Não encontrei essa dívida entre as contas com os seus amigos. Veja: *cobranças*',
  paguei: 'Não encontrei cobrança em aberto para informar pagamento. Veja: *cobranças*',
  propor: 'Não encontrei essa cobrança entre as que você enviou. Veja: *cobranças*',
  recebi: 'Não encontrei cobrança em aberto para confirmar recebimento. Veja: *cobranças*',
  recusar: 'Não encontrei nenhuma cobrança esperando a sua resposta.',
  silenciar: 'Você não tem cobranças em aberto.',
};
const VALUE_ANSWER = new RegExp(`^(?:(?:nao|na verdade|acho que|mas|seria|era|foi|e|eh|deu|uns|so|apenas|de|para|pra|cobrar?|pode ser|o (?:valor )?certo (?:e|eh|seria|era)|(?:a )?minha parte (?:e|eh|era|foi|seria)),? )*(${MONEY})(?: reais| conto| pila)?(?: (por (?:mes|parcela)|cada(?: parcela)?|no total|ao todo|tudo))?$`);
const DONT_KNOW = /^(?:nao (?:sei|lembro|tenho certeza)|sei la|so sei que .+|prefiro nao dizer|nao faco ideia|(?:ele|ela|voces?) (?:que )?(?:sabe|decide)m?)(?: (?:o valor|ainda|dizer|agora))?$/;

const idsOf = (entries) => [].concat(entries).flatMap(({ charges }) => charges.map(({ id }) => id));
// O que as regras precisam para achar a conta de novo. `alvo` é um grupo de cobranças escolhido na conversa.
const idOf = (entry) => entry.alvo ?? (entry.section === 'futuras' ? idsOf(entry) : entry.id ?? entry.ref);
// O que a pessoa pode ver de um período só: "cobranças de outubro", "contas com a Bia na semana passada".
const BY_PERIOD = new Set(['history', 'list', 'list_with', 'pending', 'splits']);

function readDuring(text, day) {
  const { period, rest } = takePeriod(text, day);
  const command = period && parseObligationCommand(rest);

  return command && BY_PERIOD.has(command.action) ? { ...command, period } : null;
}

// "A cobrança do almoço" e "minha parte" só podem ser sobre uma conta dividida.
const IS_SHARE = /\bcobrancas?\b|\bminha parte\b/;
const daysBefore = (iso, days) => new Date(Date.parse(`${iso}T12:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
const joinLines = (...lines) => lines.filter(Boolean).join('\n');
const numberedLines = (options) => options.map(({ label, nome }, index) => `${index + 1}. ${label || nome}`).join('\n');

function createObligationService({
  // As propostas e as divisões de todo mês que também entram na lista de pendências (ver charge-lists.js).
  agreements = null,
  center, charges, dateUtils, db, firebaseOps, friendService, now = () => new Date(),
  // Mostra um convite de amizade com as opções dele. Quem sabe é a mesa de avisos.
  openNotice = async () => null,
  plans = null,
  // Este servidor envia lembretes sozinho? Só então o bot diz "eu te lembro".
  reminds = false,
  // A divisão mensal de onde uma conta veio (ver recurring-splits.js).
  ruleOf = async () => null,
  splits, userData,
}) {
  const today = () => dateUtils.todayIso(now());
  const dateOf = (iso) => dateUtils.todayIso(new Date(iso));
  const numbers = createChargeNumbers({ db, firebaseOps, now, today });
  const board = createChargeBoard({ charges, db, firebaseOps, nicknamesOf: friendService.nicknamesOf, now, numbers, todayIso: today, userData });
  const lists = createChargeLists({ agreements, board, center, dateOf, friendService, now, splits, userData });
  const answers = createChargeAnswers({ today });
  const { fitting } = board;

  const open = async (session) => ({ session, world: await board.load(session) });
  const nameOf = ({ names }, view) => names.get(view.other) || view.otherName?.split(' ')[0] || 'Alguém';

  // O resultado das regras, em palavras.
  function say({ world }, result, { why = null } = {}) {
    const view = result.charges?.length ? charges.view(result.charges, world.tag) : null;
    const message = replyTo({ dateOf, day: world.day, reminds, result, view, who: view ? nameOf(world, view) : 'essa pessoa', why });

    return result.code === 'busy' ? { busy: true, message } : message;
  }

  // As linhas de uma mesma compra (a parcela de agora e as próximas) viram uma conta só.
  function merged(world, entries) {
    const [first] = entries;

    return entries.length > 1 && new Set(entries.flatMap(({ charges: list }) => list.map(requestIdOf))).size === 1
      ? [{ ...board.entryOf(world, { ...first, charges: entries.flatMap(({ charges: list }) => list) }), alvo: idsOf(entries) }] : entries;
  }

  // ─── MOSTRAR UMA CONTA ────────────────────────────────────
  // A conta com o que dá para fazer com ela. A resposta seguinte ("1", "já paguei") é para esta conta.
  async function openEntry({ world }, entry, { details = false, lead = null } = {}) {
    const described = await charges.describe(world.tag, entry);
    const full = details || entry.kind === 'acerto' || entry.kind === 'receber';
    const options = described.options.filter(({ action }) => !full || action !== 'detalhes');
    const body = full ? detailsText(entry.view, entry.who, { dateOf, day: world.day, viewer: world.tag }) : described.text;

    if (!options.length) {
      return [lead, body].filter(Boolean).join('\n\n');
    }

    return {
      message: [lead, full ? `${body}\n\nO que você quer fazer?` : body, numberedLines(options)].filter(Boolean).join('\n\n'),
      pendingAction: {
        acoes: options.map(({ action }) => action),
        alvo: entry.alvo ?? entry.ref,
        assunto: entry.kind,
        conta: labelOf(entry),
        pergunta: `${named(entry.view, entry.who)}, ${amountText(entry.view.values)}. O que você quer fazer?\n\n${numberedLines(options)}`,
        tipo: 'charge_open',
      },
    };
  }

  // O nome da conta com o de quem está do outro lado: é por ele que a pessoa a cita ("contestar o mercado da Ana").
  const labelOf = ({ view, who }) => `${view.title} ${who}`;

  // ─── PERGUNTAR ────────────────────────────────────────────
  // "Qual delas?" `extra` são respostas que valem para todas ("Tudo: R$ 180,00").
  async function pick({ world }, action, entries, { data = {}, extra = [], lead = 'Encontrei mais de uma cobrança. Qual delas?' } = {}) {
    const lines = await board.numbered(world, entries);
    const options = [...entries.map((entry) => ({ alvo: entry.ref, nome: itemLine(entry, entry.view, entry.who) })), ...extra];

    return {
      message: [lead, '', ...lines, ...extra.map(({ nome }, index) => `${lines.length + index + 1}. ${nome}`)].join('\n'),
      pendingAction: { acao: action, dados: data, opcoes: options, tipo: 'charge_pick' },
    };
  }

  // Quanto falta nas contas de uma pergunta. A pergunta guarda o que mostrou: se esse valor mudar antes da resposta (a
  // conta foi paga pelo painel, por exemplo), o "sim" era sobre outra conta.
  function balanceOf({ lists: all }, alvo) {
    const codes = new Set([].concat(alvo));

    return sum([...all.received, ...all.sent].filter((charge) => codes.has(charge.id) || codes.has(requestIdOf(charge)) || codes.has(charge.pagamentoInformado?.id)), saldoCents);
  }

  // Uma linha `null` não aparece; uma linha vazia separa os assuntos.
  const confirm = ({ world }, action, alvo, dados, lines) => ({
    message: lines.filter((line) => line !== null).join('\n'),
    pendingAction: { acao: action, alvo, dados, saldo: balanceOf(world, alvo), tipo: 'charge_confirm' },
  });

  // Uma escolha entre poucos caminhos ("por parcela ou no total?"). `chave` permite responder com palavras.
  const choose = ({ world }, action, alvo, question, options, dados = {}) => ({
    message: `${question}\n\n${numberedLines(options)}`,
    pendingAction: { acao: action, alvo, dados, opcoes: options, saldo: balanceOf(world, alvo), tipo: 'charge_choice' },
  });

  function askValue(entry, action, lead = null) {
    const { view, who } = entry;
    const current = amountText(view.values);

    return {
      message: [lead, action === 'contestar'
        ? `Qual seria o valor certo da sua parte em *${view.title}*? Hoje está em ${current}.\nSe não souber, responda *não sei*.`
        : `Quanto você quer cobrar de ${who} em *${view.title}*? Hoje está em ${current}.`].filter(Boolean).join('\n\n'),
      pendingAction: { acao: action, alvo: entry.alvo ?? entry.ref, tipo: 'charge_value' },
    };
  }

  const askDate = (entry) => ({
    message: `Combinado. Que dia você pretende pagar ${entry.aviso && entry.charges.length > 1 ? 'essas contas' : `*${entry.view.title}*`} para ${entry.who}? Pode ser *amanhã*, *sexta* ou *dia 10*.\nSe ainda não souber, responda *não sei*.`,
    pendingAction: { alvo: entry.aviso ? idsOf(entry) : entry.alvo ?? entry.ref, tipo: 'charge_date' },
  });

  // ─── PAGAMENTOS ───────────────────────────────────────────
  // Até quanto um pagamento desta conta pode ser: o que alguém já informou ou, sem isso, o que falta.
  const roomFor = (entry) => (entry.kind === 'pagamento' ? informedCents(entry.charges) : board.balance([entry]));
  const payableOf = (entries, day) => entries.flatMap((entry) => entry.charges.filter((charge) => isPayable(charge, day)))
    .sort((a, b) => String(a.vencimento || a.data || '').localeCompare(String(b.vencimento || b.data || '')) || (Number(a.parcelaNum) || 0) - (Number(b.parcelaNum) || 0));

  // Para onde vai um pagamento que cobre mais de uma conta, da que vence primeiro para a última.
  function spread(list, cents) {
    let left = cents;

    return list.map((charge) => {
      const part = Math.min(left, saldoCents(charge));

      left -= part;

      return part ? `• ${chargeTitle(charge)}: ${formatCents(part)}${part < saldoCents(charge) ? ` de ${formatCents(saldoCents(charge))}` : ''}` : null;
    }).filter(Boolean);
  }

  function confirmPayment(ctx, action, entries, cents, { unsure = false } = {}) {
    const [{ charges: all, kind, view, who }] = entries;
    const list = kind === 'pagamento' ? all : payableOf(entries, ctx.world.day);
    const total = sum(list, saldoCents);
    const ids = idsOf(entries);
    const several = list.length > 1;
    const told = kind === 'pagamento' ? informedCents(all) : 0;
    const unanswered = action === 'recebi' && list.some((charge) => !wasAccepted(charge));

    return action === 'paguei'
      ? confirm(ctx, action, ids, { cents }, [
        several ? `Informar pagamento de ${formatCents(cents)} para ${who}?` : `Informar pagamento de ${formatCents(cents)} em ${named(view, who)} (saldo ${formatCents(total)})?`,
        ...(several ? spread(list, cents) : []),
        unsure ? `Se foi um gasto seu, é só me dizer o valor, como *50 de ${view.title.toLowerCase()}*.` : null,
        'Responda SIM para avisar quem recebe ou CANCELAR.',
      ])
      : confirm(ctx, action, ids, { cents }, [
        `Confirmar recebimento de ${formatCents(cents)} de ${who}?`,
        told && told !== cents ? `O aviso foi de ${formatCents(told)}.` : null,
        ...(several ? spread(list, cents) : [`${view.title}: saldo ${formatCents(total)} → ${formatCents(total - cents)}${total === cents ? ' (quitada)' : ''}`]),
        unanswered ? `${who} ainda não respondeu a essa cobrança e vai poder dizer se reconhece o pagamento.` : null,
        'Responda SIM para confirmar ou CANCELAR.',
      ]);
  }

  // Quem escreveu "paguei" ou "recebi": de qual conta, quanto, e se falta confirmar antes de avisar alguém.
  // `explicit` diz que a pessoa apontou a conta (um aviso, um item aberto, um número); `sure`, que ela já confirmou.
  async function payment(ctx, action, found, data = {}) {
    const { day } = ctx.world;
    const { all = false, asks = false, explicit = false, half = false, left = false, sure = false, unsure = false } = data;
    const core = action === 'paguei' ? charges.reportPayment : charges.confirmPayment;
    let { cents = null } = data;
    let entries = found;

    if (data.of) {
      // "30 daqueles 100": a conta que vale (ou ainda deve) 100.
      const worth = entries.filter(({ charges: list, view }) => [sum(list, valorCobradoCents), view.remainingCents, view.purchaseCents, ...list.map(valorCobradoCents)].includes(data.of));

      entries = worth.length ? worth : entries;
    }

    if (left) {
      // "O resto" fala de uma conta que já começou a ser paga.
      const started = entries.filter(({ view }) => view.paidCents > 0);

      entries = started.length ? started : entries;
    }

    if (action === 'recebi') {
      const informed = entries.filter(({ kind }) => kind === 'pagamento');
      const same = informed.filter((entry) => cents === null || informedCents(entry.charges) === cents);

      entries = same.length ? same : entries;
    }

    entries = entries.some(({ kind }) => kind === 'pagamento') ? entries : merged(ctx.world, entries);

    if (entries.length > 1) {
      const isOnePerson = new Set(entries.map(({ view }) => view.other)).size === 1;
      const total = board.balance(entries);

      if (left && cents === null) {
        return await pick(ctx, action, entries, { lead: 'O resto de qual delas?' });
      }

      if (all && cents === null && isOnePerson) {
        return confirmPayment(ctx, action, entries, total);
      }

      if (half) {
        return await pick(ctx, action, entries, { data: { half }, lead: 'Metade de qual delas?' });
      }

      if (cents === null && isOnePerson && entries.every(({ kind }) => kind !== 'pagamento')) {
        return await pick(ctx, action, entries, {
          extra: [{ alvo: idsOf(entries), cents: total, nome: `Tudo: ${formatCents(total)}`, todas: true }],
          lead: `Você tem ${entries.length} contas em aberto com ${entries[0].who}. ${action === 'paguei' ? 'Qual delas você pagou?' : 'Qual delas foi paga?'}`,
        });
      }

      if (cents === null) {
        return await pick(ctx, action, entries);
      }

      const exact = entries.filter((entry) => board.balance([entry]) === cents);

      if (exact.length === 1) {
        entries = exact;
      } else if (!isOnePerson) {
        const fits = entries.filter((entry) => roomFor(entry) >= cents);

        if (fits.length !== 1) {
          return fits.length ? await pick(ctx, action, fits, { data: { cents } }) : null;
        }

        entries = fits;
      }
    }

    const [entry] = entries;
    const list = payableOf(entries, day);
    const balance = sum(list, saldoCents);
    const informed = entry.kind === 'pagamento';
    const target = entries.length > 1 ? idsOf(entries) : idOf(entry);

    // Quem recebe disse outro valor. "Era 75", para quem avisou 40, pode ser o preço da conta, e não o que chegou.
    if (action === 'recebi' && informed && cents !== null && !sure && cents <= sum(entry.charges, saldoCents)) {
      const told = informedCents(entry.charges);

      if (cents > told && unsure) {
        return await openEntry(ctx, entry, { lead: `O aviso foi de ${formatCents(told)}, e não de ${formatCents(cents)}. Quanto chegou?` });
      }

      if (asks || cents > told || (unsure && cents < told)) {
        return confirmPayment(ctx, action, [entry], cents);
      }
    }

    // Já informado, já pago, contestado: a regra explica.
    if (!list.length || (informed && !half)) {
      return say(ctx, await core(ctx.world.me, target, { cents }));
    }

    if (half) {
      cents = Math.ceil(balance / 2);
    }

    if (cents === null && list.length > 1 && !all) {
      const next = saldoCents(list[0]);
      const verb = action === 'paguei' ? 'Você pagou' : `${entry.who} pagou`;

      return choose(ctx, action, idsOf(entries), `${verb} só a próxima parcela de *${entry.view.description}* ou tudo o que falta?`, [
        { cents: next, chave: 'uma', nome: `Só a próxima: ${formatCents(next)}` },
        { cents: balance, chave: 'todas', nome: `Tudo: ${formatCents(balance)}` },
      ]);
    }

    const amount = cents ?? balance;

    if (amount > balance || amount <= 0) {
      return say(ctx, { balanceCents: balance, charges: list, code: amount > 0 ? 'too_high' : 'invalid' });
    }

    // Um valor sem dizer a conta, metade, ou dinheiro que chegou sem ninguém avisar: confirma antes.
    if (!sure && (half || unsure || action === 'recebi' || (cents !== null && !explicit) || (!explicit && !data.name && !isRecent(entry) && !hasListOpen(ctx.session)))) {
      return confirmPayment(ctx, action, entries, amount, { unsure });
    }

    return say(ctx, await core(ctx.world.me, target, { cents: amount }));
  }

  // Alguma coisa aconteceu com essa conta nos últimos dois dias: um "paguei" sozinho só pode ser sobre ela.
  const isRecent = ({ charges: list }) => list.some((charge) => now().getTime() - Date.parse(charge.updatedAt || charge.createdAt) <= RECENT_MS);

  // A pessoa acabou de ver a lista, e só uma conta dela serve para o que ela disse.
  const hasListOpen = (session) => hasOpenQuestion(session, now()) && session.pendingAction?.tipo === 'charge_pick' && session.pendingAction.acao === 'abrir';

  // ─── AS OUTRAS AÇÕES ──────────────────────────────────────
  // O valor dito é o que já está valendo, na conta toda ou em cada parcela?
  const isValueOf = ({ charges: list }, cents, per = null) => cents !== null && (cents === sum(list, valorCobradoCents) ||
    (per !== 'total' && list.length > 1 && list.every((charge) => valorCobradoCents(charge) === cents)));

  // Um valor novo, dito por quem deve (contestar) ou por quem cobrou (propor).
  async function revalue(ctx, action, entry, { agrees = false, cents = null, per = null, reason = null, same = false, sure = false, unsure = false }) {
    const { me } = ctx.world;
    const total = sum(entry.charges, valorCobradoCents);

    if (cents === null && !same) {
      return askValue(entry, action);
    }

    // "Aceito 75" e "é 75 mesmo", para uma conta de 75, não contestam nada.
    if (action === 'contestar' && entry.kind === 'cobranca' && isValueOf(entry, cents, per)) {
      return agrees ? await ACTIONS.aceitar(ctx, entry) : confirm(ctx, 'aceitar', entry.alvo ?? entry.ref, {}, [
        `${formatCents(total)} é mesmo a sua parte em *${entry.view.title}*. Quer aceitar?`, 'Responda SIM ou CANCELAR.',
      ]);
    }

    if (unsure && !sure) {
      return confirm(ctx, action, entry.alvo ?? entry.ref, { cents, per }, [
        action === 'contestar' ? `Quer contestar, dizendo que a sua parte em *${entry.view.title}* é ${formatCents(cents)}?` : `Quer cobrar ${formatCents(cents)} de ${entry.who} em *${entry.view.title}*?`,
        'Responda SIM ou CANCELAR.',
      ]);
    }

    const values = { cents: same ? total : cents, per: same ? 'total' : per, reason };
    const result = action === 'contestar' ? await charges.contest(me, idOf(entry), values) : await charges.propose(me, idOf(entry), values);

    if (result.code === 'needs_scope') {
      const typed = result.options.find((option) => option.per === 'total').cents;

      return choose(ctx, action, entry.alvo ?? entry.ref, `${formatCents(typed)} por parcela ou no total?`, result.options.map((option) => ({
        cents: option.cents,
        chave: option.per === 'total' ? 'todas' : 'uma',
        nome: option.per === 'total' ? `No total: ${formatCents(option.cents)}` : `Por parcela: ${result.count}x de ${formatCents(typed)} (${formatCents(option.cents)} no total)`,
      })), { reason });
    }

    // O valor não serve: a pergunta continua, para a pessoa só mandar outro número.
    return ['below_paid', 'invalid', 'same_value', 'too_high'].includes(result.code) ? askValue(entry, action, say(ctx, result)) : say(ctx, result, { why: reason });
  }

  // Acertar uma dívida em parcelas. Quem recebe o pedido de uma conta também pode aceitar já dizendo em quantas vezes.
  // Nada muda até a outra pessoa concordar.
  async function inParcels(ctx, entry, { confirmed = false, count = null, first = null }) {
    const { day, me } = ctx.world;
    const { view, who } = entry;
    const accepting = entry.kind === 'cobranca';
    const alvo = entry.alvo ?? entry.ref;
    const explain = (result) => planProblem({ day, result, view, who });

    if (!count) {
      return { message: `Em quantas vezes você quer acertar *${view.title}*? São ${formatCents(view.remainingCents)}, e a primeira fica para daqui a um mês, a não ser que você diga outro dia.`, pendingAction: { alvo, dados: { first }, tipo: 'charge_count' } };
    }

    const planned = await plans.preview(me, idOf(entry), { accepting, count, first });

    if (planned.code !== 'plan') {
      return ['invalid_count', 'invalid_date'].includes(planned.code)
        ? { message: explain(planned), pendingAction: { alvo, dados: planned.code === 'invalid_count' ? { first } : { count }, tipo: 'charge_count' } } : explain(planned);
    }

    if (!confirmed) {
      return confirm(ctx, 'parcelar', alvo, { count, first }, [
        accepting ? `Aceitar *${view.title}*, de ${who}, e propor o acerto em ${planned.parcels.length} vezes:` : `Acertar ${named(view, who)} em ${planned.parcels.length} vezes:`,
        ...parcelLines(planned.parcels),
        '',
        planOf(entry.charges[0]) ? `Esse combinado entra no lugar do que já existe, se ${who} concordar.` : `Só vale quando ${who} concordar.`,
        'Posso mandar a proposta?',
      ]);
    }

    const accepted = accepting ? await charges.accept(me, idOf(entry)) : null;

    if (accepted && !['accepted', 'adjusted', 'recognized'].includes(accepted.code)) {
      return say(ctx, accepted);
    }

    const result = await plans.propose(me, idOf(entry), { count, first });
    const done = result.code === 'proposed' ? `Proposta enviada para ${who} ✅ Eu te conto a resposta. Até lá, a conta continua como está.` : explain(result);

    return [accepted ? `Cobrança aceita ✅ ${named(view, who)}.` : '', result.notified === false ? 'O aviso não saiu agora: vou tentar de novo daqui a pouco.' : done].filter(Boolean).join('\n');
  }

  const ACTIONS = {
    // "Pago 75" aceita uma conta de 75. Com outro valor, o bot mostra as opções de novo.
    aceitar: async (ctx, entry, { cents = null } = {}) => (cents === null || isValueOf(entry, cents)
      ? say(ctx, await charges.accept(ctx.world.me, idOf(entry))) : await openEntry(ctx, entry)),

    async cancelar(ctx, entry, { confirmed = false, whole = null }) {
      const { day, lists: all, me } = ctx.world;
      const request = all.sent.filter((charge) => isOpen(charge, day) && requestIdOf(charge) === requestIdOf(entry.charges[0]));
      const mine = request.filter((charge) => entry.charges.some(({ id }) => id === charge.id));

      if (confirmed || !request.length) {
        const result = await charges.cancel(me, idOf(entry));

        return result.code === 'cancelled_now' ? joinLines(say(ctx, result), await stillRepeats(ctx, result.charges)) : say(ctx, result);
      }

      // Uma parcela de uma compra maior: só ela, ou tudo o que ainda falta?
      if (whole === null && mine.length < request.length) {
        return choose(ctx, 'cancelar', entry.ref, `Cancelar só essa parcela de *${entry.view.description}* ou todas as que faltam?`, [
          { alvo: mine.map(({ id }) => id), chave: 'uma', nome: `Só ${chargeTitle(mine[0])}: ${formatCents(sum(mine, saldoCents))}` },
          { alvo: request.map(({ id }) => id), chave: 'todas', nome: `Todas as ${request.length} que faltam: ${formatCents(sum(request, saldoCents))}` },
        ]);
      }

      const paid = sum(mine, (charge) => valorCobradoCents(charge) - saldoCents(charge));
      const informed = informedCents(mine.filter(isInformed));

      return confirm(ctx, 'cancelar', idsOf(entry), {}, [
        `Cancelar a cobrança ${named(entry.view, entry.who)} (saldo ${formatCents(sum(mine, saldoCents))})?`,
        informed ? `${entry.who} já disse que pagou ${formatCents(informed)}.` : null,
        paid ? `Os ${formatCents(paid)} que você já recebeu continuam no histórico.` : null,
        'Responda SIM para confirmar ou CANCELAR.',
      ]);
    },

    async concordar(ctx, entry) {
      const result = await charges.approve(ctx.world.me, idOf(entry));

      return result.code === 'needs_value' ? askValue(entry, 'propor', `${entry.who} não disse qual seria o valor certo.`) : say(ctx, result);
    },

    contestar: async (ctx, entry, data) => (data.withoutValue
      ? say(ctx, await charges.contest(ctx.world.me, idOf(entry), { reason: data.reason })) : await revalue(ctx, 'contestar', entry, data)),

    detalhes: async (ctx, entry) => await openEntry(ctx, entry, { details: true }),

    ficar: async (ctx, entry) => say(ctx, await charges.absorb(ctx.world.me, idOf(entry))),
    lembrar: async (ctx, entry) => say(ctx, await charges.remind(ctx.world.me, idOf(entry))),
    manter: async (ctx, entry) => say(ctx, await charges.keep(ctx.world.me, idOf(entry))),
    nao_recebi: async (ctx, entry) => say(ctx, await charges.denyPayment(ctx.world.me, idOf(entry))),
    outro_dia: async (ctx, entry) => askDate(entry),
    prometer: async (ctx, entry, { date }) => (date ? say(ctx, await charges.promise(ctx.world.me, idOf(entry), { date })) : askDate(entry)),
    parcelar: async (ctx, entry, data) => await inParcels(ctx, entry, data),

    // Para quem contestou 75 e sugeriu 50: "era 75 mesmo" mantém o valor, e "50 então" concorda com a sugestão.
    async propor(ctx, entry, data) {
      const isContest = entry.kind === 'contestacao' && data.cents !== null;

      if (isContest && isValueOf(entry, data.cents, data.per)) {
        return await ACTIONS.manter(ctx, entry);
      }

      const suggested = sum(entry.charges, (charge) => toCents(charge.contestacao?.valorSugerido || 0));

      return isContest && data.cents === suggested ? await ACTIONS.concordar(ctx, entry) : await revalue(ctx, 'propor', entry, data);
    },

    recusar: async (ctx, entry, { reason = null }) => say(ctx, await charges.refuse(ctx.world.me, idOf(entry), { reason }), { why: reason }),

    // Repartir o que alguém recusou entre quem ficou. Quem já tinha aceitado precisa concordar com o novo valor.
    async redistribuir(ctx, entry, { confirmed = false, plano = null }) {
      const { me, names } = ctx.world;
      const request = requestIdOf(entry.charges[0]);
      const result = confirmed ? await charges.shareRefused(me, request, { key: plano }) : await charges.planSharing(me, request);

      if (result.code === 'no_one') {
        return 'Não há mais ninguém com a conta em aberto para dividir essa parte. Você pode *deixar com você* ou *cobrar outro valor*.';
      }

      if (result.code === 'changed') {
        return `${CHANGED} Veja como ficou em *pendências*.`;
      }

      if (result.code !== 'plan') {
        return say(ctx, result);
      }

      return confirm(ctx, 'redistribuir', entry.ref, { plano: result.key }, [
        `Dividindo os ${formatCents(result.cents)} de *${entry.view.title}* entre quem ficou:`,
        '',
        ...(result.mineCents ? [`• Você: mais ${formatCents(result.mineCents)}`] : []),
        ...result.others.map(({ fromCents: from, tag, toCents: to, charges: list }) =>
          `• ${names.get(tag) || list[0].nomeDestino || 'Alguém'}: de ${formatCents(from)} para ${formatCents(to)}`),
        '',
        'Posso enviar os novos valores?',
      ]);
    },

    silenciar: async (ctx, entry, { value = true }) => say(ctx, await charges.mute(ctx.world.me, idOf(entry), value)),
  };

  // Faz a ação na conta (ou nas contas) que a pessoa apontou.
  async function perform(ctx, action, entries, data = {}) {
    if (action === 'paguei' || action === 'recebi') {
      return await payment(ctx, action, entries, data);
    }

    const chosen = merged(ctx.world, entries);
    const all = action === 'cancelar' ? [{ acao: 'cancelar_qual', alvo: idsOf(chosen), nome: `Todas: ${formatCents(sum(chosen.flatMap(({ charges: list }) => list), saldoCents))}`, todas: true }] : [];

    return chosen.length > 1 ? await pick(ctx, action, chosen, { data, extra: all }) : await ACTIONS[action](ctx, chosen[0], data);
  }

  // ─── DE QUAL CONTA SE TRATA ───────────────────────────────
  // O número é de uma conta em que a pessoa está do outro lado: explica quem pode fazer aquilo.
  function wrongSide(action, entry, index) {
    const { view, who } = entry;
    const which = named(view, who);
    const n = index ? ` ${index}` : '';

    if (view.role === 'devedor') {
      return action === 'cancelar'
        ? `Só ${who} pode cancelar essa cobrança.${fitting([entry], 'recusar').length ? ` Se você não reconhece, envie *recusar${index ? ` cobrança${n}` : ` a cobrança de ${view.description}`}*.` : ''} Se o valor está errado, *contestar${index ? ` cobrança${n}` : ` ${view.description}`}*.`
        : `Nessa conta é você quem paga: ${which}.${action === 'recebi' ? ` Se já pagou, envie *paguei cobrança${n}*.` : ''}`;
    }

    return action === 'paguei'
      ? `Nessa conta é você quem recebe: ${which}. Se o dinheiro chegou, envie *recebi cobrança${n}*.`
      : `Essa cobrança foi você quem enviou: ${which}. Quem responde é ${who}.`;
  }

  // As contas de que a pessoa pode estar falando: { entries }, ou { reply } quando já há o que responder.
  async function find(ctx, command, action) {
    const { world } = ctx;

    if (command.index) {
      const { closed, entries: pointed, guess, other } = await board.byNumber(world, command.index);
      const side = sideOf(action);

      if (other) {
        return { other };
      }

      if (closed) {
        return { reply: action === 'detalhes' ? lists.details(world, closed) : say(ctx, { charges: closed.charges, code: closedCode(closed) }) };
      }

      if (!pointed.length) {
        return { reply: `Não encontrei a cobrança ${command.index}. Veja a lista: *cobranças*` };
      }

      // Sem uma lista recente, o número pode ser de outra conta: só vale se não houver outra possível.
      const possible = guess ? merged(world, fitting(world.entries, action)) : [];

      if (possible.length > 1 || (possible.length && !fitting(pointed, action).length)) {
        return { entries: possible };
      }

      if (side && pointed.every(({ view }) => view.role !== side)) {
        return { reply: wrongSide(action, pointed[0], command.index) };
      }

      const fits = fitting(pointed, action);

      return { entries: fits.length ? fits : pointed, explicit: true };
    }

    let entries = fitting(world.entries, action);

    if (command.name) {
      const { about, tags } = board.findPeople(world, command.name);

      if (!tags.length) {
        return { entries: [], unknown: true };
      }

      entries = entries.filter(({ view }) => tags.includes(view.other));
      entries = about ? entries.filter((entry) => board.isAbout(entry, about)) : entries;
    }

    if (!command.about) {
      return { entries };
    }

    const wanted = command.titled ? board.titled(entries, command.about) : board.matching(world, entries, command.about);

    if (wanted.length || !['aceitar', 'contestar', 'recusar'].includes(action)) {
      return { entries: wanted };
    }

    // "Recusar o mercado" depois de já ter respondido: a conta existe, e a regra diz como ela está.
    const known = board.titled(world.entries.filter(({ view }) => view.role === 'devedor'), command.about);

    // "Contestar a praia" sem nenhuma praia: nem a única conta em aberto serve sem a pessoa confirmar.
    return known.length ? { entries: known } : { entries: [], others: action === 'contestar' ? merged(world, entries) : [] };
  }

  function closedCode({ charges: [charge] }) {
    return { [ESTADOS.CANCELADA]: 'cancelled', [ESTADOS.RECUSADA]: 'refused_before' }[storedEstado(charge)] || 'paid_before';
  }

  // "Ele já me mandou 20": quem estava na última conta que a pessoa enviou. Eram duas? O bot pergunta qual.
  function lastPeople({ entries, lists: all }) {
    const recent = all.sent.filter((charge) => isOpen(charge) && now().getTime() - Date.parse(charge.createdAt) <= RECENT_MS);
    const newest = recent.reduce((last, charge) => (String(charge.createdAt) > String(last?.createdAt || '') ? charge : last), null);

    return new Set(newest ? recent.filter(({ createdAt }) => createdAt === newest.createdAt).map(({ tagDestino }) => tagDestino)
      : entries.filter(({ kind }) => kind === 'receber' || kind === 'pagamento').map(({ view }) => view.other));
  }

  // ─── O QUE A PESSOA PEDIU ─────────────────────────────────
  async function process(session, text) {
    const command = (plans && readPlan(normalizedCommand(text), today())) || readDuring(text, today()) || parseObligationCommand(text);

    if (!command) {
      return null;
    }

    // Consultar também atualiza as faturas que fecharam. O aviso sai depois, pelo caminho dele.
    await charges.closeInvoices(sessionTag(session), { tellPeople: false });

    return await run(await open(session), command);
  }

  async function run(ctx, command) {
    switch (command.action) {
      case 'history': return await lists.history(ctx, command);
      case 'list': return await lists.list(ctx, command);
      case 'list_with': return await lists.list(ctx, command);
      case 'mark_paid_auto': return await markPaid(ctx, command);
      case 'pending': return await lists.pending(ctx, command);
      case 'plan': return await planned(ctx, command);
      case 'splits': return await lists.shared(ctx, command);
      case 'accept':
      case 'refuse': return command.all ? await answerAll(ctx, ACTION_OF[command.action], command) : await decide(ctx, command);
      case 'cancel': return command.all ? await cancelAll(ctx, command) : await decide(ctx, command);
      case 'confirm_receipt':
      case 'inform_payment': return await paid(ctx, command);
      case 'promise': return await promised(ctx, command);
      case 'remind': return await remind(ctx, command);
      case 'silence': return await silence(ctx, command);
      default: return ACTION_OF[command.action] ? await decide(ctx, command) : null;
    }
  }

  // "Parcelar a dívida com o Carlos em 3 vezes". A frase precisa falar de uma conta com um amigo: "parcelar a TV em 10x"
  // é outro assunto.
  async function planned(ctx, { about, count, first, index, soft }) {
    const possible = fitting(ctx.world.entries, 'parcelar');
    const found = index ? await find(ctx, { index }, 'parcelar') : { entries: about ? board.explaining(ctx.world, possible, about).entries : possible };

    return found.reply || (found.entries?.length ? await perform(ctx, 'parcelar', found.entries, { count, first }) : soft ? null : NOTHING_TO.parcelar);
  }

  // "Minha parte era 50", sem nenhuma conta em que a pessoa deva alguma coisa.
  const noShare = ({ entries }) => (entries.some(({ view }) => view.role === 'credor')
    ? 'Não encontrei nenhuma cobrança com a sua parte em aberto. Se você quer mudar o que cobrou de alguém, envie, por exemplo, *a parte do Carlos é 50*.'
    : 'Não encontrei nenhuma cobrança com a sua parte em aberto. Se foi um gasto seu, me diga com o quê: *50 de almoço*.');

  async function decide(ctx, asked) {
    const { session, world } = ctx;
    const action = ACTION_OF[asked.action];

    // "Aceito" e "não chegou", soltos: só respondem ao que está mesmo esperando essa resposta, e nunca por cima de
    // outra pergunta.
    if (asked.natural) {
      const kind = action === 'nao_recebi' ? 'pagamento' : 'cobranca';
      const waiting = hasOpenQuestion(session, now()) ? [] : world.entries.filter((entry) => entry.kind === kind);

      return waiting.length ? await perform(ctx, action, waiting, { reason: asked.reason }) : null;
    }

    let command = asked;

    // "Contestar 50": sem esse número na lista, é o valor.
    if (command.ambiguousNumber) {
      const { closed, entries } = await board.byNumber(world, command.index);

      command = entries.length || closed ? command : { ...command, index: null, suggested: command.index };
    }

    const found = await find(ctx, command, action);

    if (found.other) {
      return found.other.kind !== 'divisao' ? await openNotice(session, found.other.kind, found.other.id) || GONE
        : action === 'detalhes' ? await lists.split(ctx, found.other.id) : NOT_FOUND;
    }

    if (found.reply) {
      return found.reply;
    }

    const amount = command.amount ?? command.suggested ?? null;
    const data = { cents: amount === null ? null : toCents(amount), explicit: Boolean(found.explicit), per: command.per || null, reason: command.reason || null };

    if (!found.entries.length) {
      const otherSide = { cancelar: 'devedor', contestar: 'credor' }[action];
      const [mine] = otherSide && command.about ? board.matching(world, world.entries.filter(({ view }) => view.role === otherSide), command.about) : [];

      return mine ? wrongSide(action, mine)
        : found.others?.length ? await pick(ctx, action, found.others, { data, lead: 'Não achei essa conta entre as que você deve. É uma destas?' })
          : command.soft ? null : command.own ? noShare(world) : NOTHING_TO[action] || NOT_FOUND;
    }

    return await perform(ctx, action, found.entries, data);
  }

  // "Recusar o cinema", sem nenhuma conta com esse nome, ou "aceito" sem nada esperando resposta. Convites, metas e propostas
  // também se aceitam pelo nome, e já tiveram a vez deles.
  async function unread(session, text) {
    const command = parseObligationCommand(text);
    const action = ACTION_OF[command?.action];

    if (!['aceitar', 'recusar'].includes(action) || !(command.about || command.natural) || hasOpenQuestion(session, now())) {
      return null;
    }

    const ctx = await open(session);
    const waiting = merged(ctx.world, ctx.world.entries.filter(({ kind }) => kind === 'cobranca'));

    if (waiting.length) {
      const { tags = [] } = command.about ? board.findPeople(ctx.world, command.about) : {};
      const theirs = waiting.filter(({ view }) => tags.includes(view.other));

      return await pick(ctx, action, theirs.length ? theirs : waiting, {
        data: { reason: command.reason || null },
        lead: theirs.length ? `É ${theirs.length > 1 ? 'uma destas' : 'esta'}?` : 'Não achei essa conta entre as que esperam a sua resposta. É uma destas?',
      });
    }

    // "Não reconheço essa compra" também se diz de um gasto do extrato.
    return /\breconheco\b/.test(normalizedCommand(text)) ? null
      : `Não ${command.about ? 'encontrei nada com esse nome' : 'há nada'} esperando a sua resposta${command.about ? '' : ' agora'}. Para ver o que está em aberto: *pendências*`;
  }

  // "Paguei 50 pro Carlos" e "recebi 600" também são um gasto e dinheiro que entrou: sem conta em que o valor caiba,
  // a frase segue para o resto do bot.
  async function paid(ctx, raw) {
    const { session, world } = ctx;
    const action = ACTION_OF[raw.action];
    let command = raw;

    if (command.natural) {
      return await naturalReceipt(ctx, command);
    }

    // "Recebi 2" é o número da lista. Sem esse número na lista, é o valor.
    if (command.ambiguousNumber) {
      const pointed = await board.byNumber(world, command.index);

      command = pointed.entries.length || pointed.closed ? { ...command, ambiguousNumber: false } : { ...command, amount: command.index, ambiguousNumber: false, index: null };
    }

    if (command.about) {
      return await settled(ctx, command, action);
    }

    if (command.pronoun) {
      const people = hasOpenQuestion(session, now()) || action === 'paguei' ? new Set() : lastPeople(world);
      const entries = fitting(world.entries, action).filter(({ view }) => people.has(view.other));

      return entries.length ? await payment(ctx, action, entries, amounts(command)) : null;
    }

    const saysValue = Boolean(command.amount) && !command.index && !(raw.ambiguousNumber && command.amount < 10);
    const found = await find(ctx, command, action);

    // O que vem depois de "paguei o" também pode ser a conta, e não a pessoa: "paguei o cinema pra Bia".
    if (found.unknown) {
      return await settled(ctx, { about: command.name, amount: command.amount, loose: Boolean(command.amount), sure: IS_SHARE.test(command.name) }, action);
    }

    if (found.reply || found.other) {
      return found.reply || null;
    }

    // Sem dizer de quem, só conta a cobrança em que esse valor caiba.
    const entries = saysValue && !command.name ? found.entries.filter((entry) => toCents(command.amount) <= roomFor(entry)) : found.entries;

    if (!entries.length) {
      return !saysValue && (command.index || command.amount || command.name || command.confirming) ? alreadyInformed(ctx, command, action) || NOTHING_TO[action] : null;
    }

    return await payment(ctx, action, entries, { ...amounts(command), explicit: Boolean(found.explicit), name: command.name });
  }

  // "Paguei o cinema pra Bia", "fiz o pix do almoço": a conta é a que explica a frase inteira. Sem nenhuma, pode ser
  // um gasto ("paguei o mercado"), e a frase segue. Quando podia ser as duas coisas, o bot confirma antes.
  async function settled(ctx, { about, all = false, amount, left = false, loose = false, onlyNamed = false, sure }, action) {
    const { world } = ctx;
    const cents = amount ? toCents(amount) : null;
    const { bare, entries, named } = board.explaining(world, fitting(world.entries, action), about);
    const isSure = sure || named || (left && entries.length === 1 && entries[0].view.paidCents > 0);

    // "Paguei a conta", sem dizer qual: só "minha parte" e "tudo" falam das contas com os amigos.
    if ((bare && !all && !IS_SHARE.test(about) && !/\bmetade\b/.test(about)) || (onlyNamed && !named)) {
      return null;
    }

    if (!entries.length) {
      const waiting = action === 'paguei' ? board.explaining(world, world.entries.filter(({ charges: list, kind }) => kind === 'acerto' && list.some(isInformed)), about) : { entries: [] };

      return waiting.entries.length && (sure || waiting.named) ? say(ctx, { charges: waiting.entries[0].charges, code: 'payment_waiting' })
        : IS_SHARE.test(about) ? NOTHING_TO[action] : null;
    }

    // "Paguei 50 no mercado" é um gasto, mesmo com uma conta chamada Mercado em aberto.
    if (!isSure && (loose || (cents !== null && cents > board.balance(entries)))) {
      return null;
    }

    return await payment(ctx, action, entries, { all, cents, half: /\bmetade\b/.test(about), left, name: named, unsure: !isSure });
  }

  const amounts = ({ amount, half, of }) => ({ cents: amount ? toCents(amount) : null, half: Boolean(half), of: of ? toCents(of) : null });

  // "Paguei o Carlos" quando o pagamento já foi informado e só falta ele confirmar.
  function alreadyInformed(ctx, { name }, action) {
    const { tags } = name && action === 'paguei' ? board.findPeople(ctx.world, name) : { tags: [] };
    const waiting = ctx.world.entries.find(({ charges: list, kind, view }) => kind === 'acerto' && tags.includes(view.other) && list.some(isInformed));

    return waiting ? say(ctx, { charges: waiting.charges, code: 'payment_waiting' }) : null;
  }

  // "Chegou" e "o Carlos pagou". Sem o Carlos ter avisado, vale para a conta dele que já pode ser paga, com confirmação.
  async function naturalReceipt(ctx, { name }) {
    const { session, world } = ctx;
    const { tags } = name ? board.findPeople(world, name) : { tags: null };

    if (hasOpenQuestion(session, now()) || (tags && !tags.length)) {
      return null;
    }

    const mine = fitting(world.entries, 'recebi').filter(({ view }) => !tags || tags.includes(view.other));
    const informed = mine.filter(({ kind }) => kind === 'pagamento');
    const entries = informed.length || !tags ? informed : mine;

    return entries.length ? await payment(ctx, 'recebi', entries, {}) : null;
  }

  async function markPaid(ctx, { index }) {
    const { closed, entries } = await board.byNumber(ctx.world, index);

    if (closed) {
      return say(ctx, { charges: closed.charges, code: closedCode(closed) });
    }

    return entries.length
      ? await paid(ctx, { action: entries[0].view.role === 'devedor' ? 'inform_payment' : 'confirm_receipt', amount: null, index, name: null })
      : `Não encontrei a cobrança ${index}. Veja a lista: *cobranças*`;
  }

  // "Aceitar todas" e "recusar todas".
  async function answerAll(ctx, action, { reason = null }) {
    const waiting = ctx.world.entries.filter(({ kind }) => kind === 'cobranca');

    if (waiting.length < 2) {
      return waiting.length ? await ACTIONS[action](ctx, waiting[0], { reason }) : NOTHING_TO[action];
    }

    return confirm(ctx, `${action}_todas`, waiting.map(({ ref }) => ref), { reason }, [
      `${action === 'aceitar' ? 'Aceitar' : 'Recusar'} estas ${waiting.length} cobranças?`, ...waiting.map((entry) => `• ${itemLine(entry, entry.view, entry.who)}`), 'Responda SIM para confirmar ou CANCELAR.',
    ]);
  }

  async function doAnswerAll(ctx, action, alvo, { reason = null }) {
    const done = [];

    for (const entry of currentOf(ctx.world, alvo).filter(({ kind }) => kind === 'cobranca')) {
      const result = action === 'aceitar' ? await charges.accept(ctx.world.me, idOf(entry)) : await charges.refuse(ctx.world.me, idOf(entry), { reason });

      done.push(['accepted', 'adjusted', 'recognized', 'refused'].includes(result.code) ? `${action === 'aceitar' ? '✅' : '•'} ${named(entry.view, entry.who)}` : say(ctx, result));
    }

    return done.length ? [action === 'aceitar' ? 'Prontinho:' : 'Recusei, e avisei quem enviou:', ...done].join('\n') : GONE;
  }

  // ─── DESISTIR DA CONTA INTEIRA ────────────────────────────
  // Cada pedido uma vez só, mesmo quando as parcelas dele aparecem em mais de uma linha.
  const byRequest = (world, entries) => [...groupBy(entries, ({ charges: [first] }) => requestIdOf(first)).values()].flatMap((list) => merged(world, list));

  // Cancelar a conta deste mês não para as próximas: a pessoa fica sabendo como.
  async function stillRepeats({ world }, list) {
    const ids = [...new Set(list.map((charge) => requestIdOf(charge).slice(0, -`_${charge.tagDestino}`.length)))];
    const rules = (await Promise.all(ids.map((id) => ruleOf(world.tag, id)))).filter(Boolean);

    return rules.length ? `${rules.length > 1 ? 'Essas contas se repetem' : 'Essa conta se repete'} todo mês. Para parar as próximas: ${
      joinNames([...new Set(rules.map(({ modelo }) => `*parar de repetir ${modelo.description.toLowerCase()}*`))])}.` : '';
  }

  function confirmCancelAll(ctx, entries) {
    const list = entries.flatMap(({ charges: some }) => some);
    const received = sum(list, (charge) => valorCobradoCents(charge) - saldoCents(charge));
    const names = new Set(entries.map(({ view }) => view.description));

    return confirm(ctx, 'cancelar_todas', idsOf(entries), {}, [
      names.size === 1 && entries.every(({ view }) => view.splitId) ? `Cancelar a divisão *${[...names][0]}* inteira?` : `Cancelar estas ${entries.length} cobranças?`,
      ...entries.map((entry) => `• ${itemLine(entry, entry.view, entry.who)}`),
      received ? `Os ${formatCents(received)} que você já recebeu continuam no histórico.` : null,
      'Responda SIM para confirmar ou CANCELAR.',
    ]);
  }

  // "Cancelar as cobranças da pizza", "desfazer a divisão do almoço", "não quero mais cobrar o Carlos". Vale para tudo o que ainda está
  // em aberto. A parte que alguém recusou também se resolve: ela fica com quem pagou.
  async function cancelAll(ctx, { about, isSplit = false, name = null, pronoun = false, soft = false }) {
    const { world } = ctx;
    const isCancellable = (entry) => entry.kind === 'recusa' || fitting([entry], 'cancelar').length > 0;
    const { about: detail = '', tags = null } = name ? board.findPeople(world, name) : { tags: pronoun ? [...lastPeople(world)] : null };
    const topic = about || detail;
    const ofPerson = world.entries.filter(({ view }) => !tags || tags.includes(view.other));
    const wanted = topic ? board.matching(world, ofPerson, topic) : ofPerson;
    let found = wanted.filter((entry) => isCancellable(entry) && (!isSplit || entry.view.splitId));

    if (!found.length) {
      const [mine] = topic || name ? wanted.filter(({ view }) => view.role === 'devedor') : [];

      return mine ? wrongSide('cancelar', mine) : soft ? null : isSplit ? NO_SPLIT : NOTHING_TO.cancelar;
    }

    const groups = [...groupBy(found, ({ view }) => view.splitId).values()];

    if (isSplit && groups.length > 1) {
      if (topic) {
        return choose(ctx, 'cancelar_qual', idsOf(found), 'Qual divisão você quer cancelar?', groups.map((entries, index) => ({
          alvo: idsOf(entries), chave: String(index + 1),
          nome: `${entries[0].view.description} de ${shortDate(entries[0].view.date || world.day)}, com ${joinNames(byRequest(world, entries).map(({ charges: [first], who }) => `${who} (${label(storedEstado(first))})`))}`,
        })));
      }

      // Sem dizer qual, é a que a pessoa acabou de fazer.
      found = groups.reduce((last, entries) => (String(entries[0].charges[0].createdAt) > String(last[0].charges[0].createdAt) ? entries : last));
    }

    const entries = byRequest(world, found);

    return entries.length === 1 && entries[0].kind !== 'recusa' ? await ACTIONS.cancelar(ctx, entries[0], { whole: true }) : confirmCancelAll(ctx, entries);
  }

  // Cancela cada pedido e conta para onde foi o dinheiro.
  async function doCancelAll(ctx, alvo) {
    const { me } = ctx.world;
    const lines = [];
    const moved = new Map();

    const entries = byRequest(ctx.world, currentOf(ctx.world, alvo));
    const results = await charges.cancelEach(me, entries.map(({ charges: list }) => list));

    entries.forEach((entry, index) => {
      const result = results[index];

      lines.push(result.code === 'cancelled_now' ? `✅ ${entry.who}: ${entry.view.title}` : result.code === 'absorbed' ? `✅ ${entry.who}: ${entry.view.title}, que já tinha recusado` : say(ctx, result));
      moved.set(entry.view.description, (moved.get(entry.view.description) || 0) + (result.moved?.cents || 0));
    });

    const back = [...moved].filter(([, cents]) => cents > 0).map(([title, cents]) => `Os ${formatCents(cents)} voltaram para o seu gasto de ${title}.`);

    return lines.length ? joinLines('Cancelado:', ...lines, ...back, await stillRepeats(ctx, results.flatMap(({ charges: list = [] }) => list))) : GONE;
  }

  // "Vou pagar o Carlos amanhã". A pessoa precisa ter uma conta com o Carlos: "pago a luz amanhã" é outro assunto.
  async function promised(ctx, { raw }) {
    const { due, rest } = takeNext(readPromise(normalizedCommand(raw)).rest, ctx.world.day);
    const name = rest.replace(/^(?:com|para|pra|pro|ao?|o)\s+/, '').trim();
    const { about, tags } = name ? board.findPeople(ctx.world, name) : { tags: [] };
    const possible = fitting(ctx.world.entries, 'prometer');
    const entries = possible.filter((entry) => tags.includes(entry.view.other) && (!about || board.isAbout(entry, about)));

    if (entries.length || tags.length || !due || hasOpenQuestion(ctx.session, now())) {
      return entries.length ? await perform(ctx, 'prometer', entries, { date: due }) : null;
    }

    // "Vou pagar dia 30" e "vou pagar o cinema dia 30", sem dizer a quem: vale para a conta que acabou de aparecer na conversa
    // ou para a que tem esse nome. Como a outra pessoa vai ser avisada, o bot confirma antes.
    const meant = merged(ctx.world, possible.filter((entry) => (name ? board.isAbout(entry, name) : isRecent(entry))));

    if (meant.length > 1) {
      return await pick(ctx, 'prometer', meant, { data: { date: due }, lead: `Qual destas você vai pagar em ${shortDate(due)}?` });
    }

    // Repetir o mesmo dia não pergunta de novo: já está combinado.
    if (meant.length && meant[0].charges.every((charge) => charge.promessa?.data === due)) {
      return await perform(ctx, 'prometer', meant, { date: due });
    }

    return meant.length ? confirm(ctx, 'prometer', meant[0].alvo ?? idsOf(meant[0]), { date: due }, [
      `Posso avisar ${meant[0].who} que você paga *${meant[0].view.title}* em ${shortDate(due)}?`, '', 'Responda SIM para confirmar ou CANCELAR.',
    ]) : null;
  }

  // Um lembrete para a pessoa vale para tudo o que ela já aceitou. O que ainda espera resposta tem um pedido próprio.
  async function remind(ctx, command) {
    const found = await find(ctx, command, 'lembrar');

    if (found.reply || !found.entries?.length) {
      return found.reply || (command.soft ? null : NOTHING_TO.lembrar);
    }

    const accepted = found.entries.filter(({ section }) => section === 'receber');
    const isOnePerson = new Set(found.entries.map(({ view }) => view.other)).size === 1;

    return !command.index && isOnePerson && accepted.length > 1
      ? say(ctx, await charges.remind(ctx.world.me, idsOf(accepted))) : await perform(ctx, 'lembrar', found.entries);
  }

  async function silence(ctx, command) {
    if (command.index) {
      const found = await find(ctx, command, 'silenciar');

      return found.reply || await ACTIONS.silenciar(ctx, found.entries[0], command);
    }

    // Sem o número, vale para todas, e também para as que ainda vão chegar.
    return say(ctx, { code: (await charges.mute(ctx.world.me, null, command.value)).code });
  }

  // ─── A RESPOSTA A UM AVISO OU A UMA CONTA ABERTA ──────────
  async function respond(ctx, entry, reading, acoes) {
    const action = reading.action === 'opcao' ? acoes[reading.number - 1] : reading.action;
    const cents = reading.amount ? toCents(reading.amount) : null;
    // Um lembrete fala de várias contas de uma vez. Adiar ou calar vale para todas; pagar ou contestar, para uma delas.
    const each = entry.aviso && entry.charges.length > 1 && !['outro_dia', 'prometer', 'silenciar'].includes(action);
    const entries = each ? entry.charges.map((charge) => board.entryOf(ctx.world, { charges: [charge], id: charge.id, kind: entry.kind, section: entry.section })) : [entry];

    // "Paguei 40" depois do aviso de uma conta de 25, com outra maior em aberto: o valor diz que não é só dela que se fala.
    if (action === 'paguei' && cents > board.balance([entry])) {
      const open = fitting(ctx.world.entries, 'paguei');
      const owedTo = (other) => board.balance(open.filter(({ view }) => view.other === other));
      const possible = open.filter(({ view }) => owedTo(view.other) >= cents);
      const reply = possible.length > 1 || (possible.length && possible[0].id !== entry.id) ? await payment(ctx, 'paguei', possible, { cents }) : null;

      if (reply) {
        return reply;
      }
    }

    switch (action) {
      case undefined: return await openEntry(ctx, entry, { lead: 'Esse número não está entre as opções.' });
      case 'adiar': return KEPT;
      case 'ciente': return 'Combinado. Quando pagar, é só me dizer *já paguei*.';
      case 'mostrar': return each ? await perform(ctx, 'detalhes', entries) : await openEntry(ctx, entry);
      default: return await perform(ctx, action, entries, { ...reading, cents, explicit: true, sure: entry.kind === 'receber' && !cents });
    }
  }

  // Os avisos sobre contas que esperam resposta, para a mesa de avisos (notice-desk.js).
  const perMessage = new WeakMap();

  async function waitingOn(session) {
    const world = await board.load(session);
    const decisions = world.entries.filter(({ section }) => section === 'responder' || section === 'decidir');
    // Um lembrete espera resposta enquanto alguma das contas dele puder ser paga.
    const reminders = (await friendService.inbox.open(world.tag, 'acerto')).map(({ id, itens = [] }) => {
      const list = world.lists.received.filter((charge) => itens.includes(charge.id) && wasAccepted(charge) && isPayable(charge, world.day) && !isContested(charge));

      return list.length ? { ...board.entryOf(world, { charges: list, id, kind: 'acerto', section: 'pagar' }), aviso: id, id: list.map((charge) => charge.id) } : null;
    }).filter(Boolean);

    return { entries: [...decisions, ...reminders], world };
  }

  // Uma mensagem pode servir para vários assuntos: as contas são lidas uma vez só por mensagem.
  async function waitingNow(session) {
    const context = getContext();

    if (!context) {
      return await waitingOn(session);
    }

    if (!perMessage.has(context)) {
      perMessage.set(context, waitingOn(session));
    }

    return await perMessage.get(context);
  }

  const noticeOf = (kind) => ({
    kind,
    read: (text, said) => answers.read(kind, text, said),
    speaksOf: ({ entry }, about) => speaksOf(labelOf(entry), about),

    async waiting(session) {
      const { entries, world } = await waitingNow(session);

      return await Promise.all(entries.filter((entry) => entry.kind === kind).map(async (entry) => ({
        entry,
        id: entry.aviso || entry.id,
        label: itemLine(entry, entry.view, entry.who),
        ...(entry.aviso
          ? { options: PAY_OPTIONS, text: [`Contas para acertar com *${entry.who}*:`, ...entry.charges.map((charge) => `• ${chargeTitle(charge)}: ${formatCents(saldoCents(charge))}`)].join('\n') }
          : await charges.describe(world.tag, entry)),
      })));
    },

    async answer(session, item, reading) {
      const tag = sessionTag(session);
      const saved = (await friendService.inbox.open(tag, kind)).find(({ id }) => id === item.id);
      const ctx = await open(session);
      const reply = await respond(ctx, item.entry, reading, Object.values(saved?.acoes || item.options.map(({ action }) => action)));

      // O lembrete respondido sai da fila. Os outros avisos quem fecha é a própria regra, quando a decisão é tomada.
      if (kind === 'acerto' && typeof reply === 'string') {
        await friendService.inbox.close(tag, kind, item.id);
      }

      return reply;
    },
  });

  // A resposta para a conta que a pessoa abriu. "Contestar o cinema", com o mercado aberto, é sobre outra.
  function readOpen({ assunto, conta = '' }, text, said) {
    const reading = readAsSaid((typed, answer) => answers.read(assunto, typed, answer), text, said);

    return reading?.about && !speaksOf(conta, reading.about) ? null : reading;
  }

  // A mensagem responde à pergunta que esta parte deixou aberta? Usado pela mesa de avisos, antes de procurar a
  // qual aviso a pessoa responde.
  function isAnswerTo(pending, said) {
    const command = normalizedCommand(said.text);

    switch (pending?.tipo) {
      case 'charge_choice': return Boolean(readChoice(pending, command));
      case 'charge_confirm': return said.yes || said.no || isEcho(pending, command);
      case 'charge_count': return Boolean(readCount(command));
      case 'charge_date': return Boolean(readDate(command));
      case 'charge_open': return Boolean(readOpen(pending, said.text, said));
      case 'charge_pick': return Boolean(pickedNumber(command));
      case 'charge_value': return VALUE_ANSWER.test(command);
      default: return false;
    }
  }

  // ─── AS PERGUNTAS QUE ESTA PARTE ABRE ─────────────────────
  // Devolve null quando a mensagem não responde à pergunta. `once` roda a ação uma única vez por pergunta.
  async function answer(session, pending, said, once = async (execute) => await execute()) {
    const { no, text } = said;
    const command = normalizedCommand(text);
    const act = async (work) => {
      const result = await once(async () => await work(await open(session)));

      // Outra mudança na mesma conta ainda estava em andamento: a pergunta continua valendo.
      return result?.busy ? { message: result.message, pendingAction: { ...pending, id: undefined } } : result ?? GONE;
    };

    // A resposta só vale para a conta que a pergunta mostrou. Uma pergunta feita antes desta regra não tem `saldo`.
    const ifSame = (work) => async (ctx) => {
      if (pending.saldo === undefined || pending.saldo === balanceOf(ctx.world, pending.alvo)) {
        return await work(ctx);
      }

      const found = merged(ctx.world, currentOf(ctx.world, pending.alvo));

      return found.length > 1 ? await pick(ctx, 'abrir', found, { lead: `${CHANGED} Agora está assim. Qual delas você quer ver?` })
        : found.length ? await openEntry(ctx, found[0], { lead: `${CHANGED} Agora ela está assim:` }) : GONE;
    };

    if (OLD_QUESTIONS.has(pending.tipo)) {
      return no ? NOTHING_CHANGED : said.yes ? await act((ctx) => executeOld(ctx, pending)) : null;
    }

    if (pending.tipo === 'charge_open') {
      const reading = readOpen(pending, text, said);

      return reading ? await act((ctx) => answerOpen(ctx, pending, reading)) : null;
    }

    if (pending.tipo === 'charge_pick') {
      return pending.acao === 'abrir' ? await answerList(session, command, said) : await answerPick(pending, command, said, act);
    }

    if (pending.tipo === 'charge_choice') {
      const option = readChoice(pending, command);

      return option ? await act(ifSame((ctx) => again(ctx, pending, option.alvo || pending.alvo, { ...pending.dados, cents: option.cents ?? null, per: 'total', sure: true, whole: true })))
        : no ? NOTHING_CHANGED : null;
    }

    if (pending.tipo === 'charge_value') {
      return await answerValue(pending, command, said, act);
    }

    if (pending.tipo === 'charge_count') {
      const plan = readCount(command) || (pending.dados?.count && readDate(command) ? { first: readDate(command) } : null);

      return plan ? await act((ctx) => again(ctx, { acao: 'parcelar' }, pending.alvo, { ...pending.dados, ...Object.fromEntries(Object.entries(plan).filter(([, value]) => value)) }))
        : no ? NOTHING_CHANGED : null;
    }

    if (pending.tipo === 'charge_date') {
      const date = readDate(command);

      return date ? await act((ctx) => again(ctx, { ...pending, acao: 'prometer' }, pending.alvo, { date }))
        : no || DONT_KNOW.test(command) ? 'Sem problema. Quando pagar, é só me dizer *já paguei*.' : null;
    }

    // charge_confirm
    if (no) {
      return NOTHING_CHANGED;
    }

    if (said.yes || isEcho(pending, command)) {
      return await act(ifSame((ctx) => again(ctx, pending, pending.alvo, { ...pending.dados, confirmed: true, sure: true })));
    }

    // "Não, foi 40": o mesmo pagamento, com o valor certo.
    const [, value] = ['paguei', 'recebi'].includes(pending.acao) ? command.match(VALUE_ANSWER) || [] : [];

    return value ? await act((ctx) => again(ctx, pending, pending.alvo, { cents: toCents(parsePositiveMoney(value)) })) : null;
  }

  // "Confirmar recebimento?" — "recebi". Repetir o verbo da pergunta também é um sim.
  const isEcho = ({ acao }, command) => ({ paguei: /^(?:sim )?(?:ja )?paguei(?: sim)?$/, recebi: /^(?:sim )?(?:ja )?recebi(?: sim)?$/ })[acao]?.test(command.replace(/,/g, '')) || false;

  // "3", "em 3 vezes", "umas quatro", "3 a partir do dia 10".
  function readCount(command) {
    const [, alone] = command.match(/^(?:(?:em|umas?|uns|de|pode ser|acho que|quero|tipo) )*([a-z]+|\d{1,2})(?: vezes| parcelas)?$/) || [];
    const count = alone ? numberOf(alone) || null : null;

    return count ? { count } : readPlanAnswer(command.replace(/^(\d{1,2}) (?=a partir|comecando)/, 'em $1 vezes '), today());
  }

  // "Sexta", "lá pro dia 10", "acho que amanhã".
  function readDate(command) {
    const { due, rest } = takeNext(command, today());

    return answers.readDay(command) || (due && !rest.replace(/\b(?:so|la|para|pra|pro|no|na|em|acho que|talvez|pode ser|pago|vou pagar)\b/g, ' ').trim() ? due : null);
  }

  // A conta de que a pergunta falava, como ela está agora.
  function currentOf({ entries }, alvo) {
    const codes = new Set([].concat(alvo));

    return entries.filter(({ charges: list, ref }) => codes.has(ref) || list.some((charge) => codes.has(charge.id) || codes.has(requestIdOf(charge)) || codes.has(charge.pagamentoInformado?.id)));
  }

  // Segue com a ação depois da resposta. Se a conta mudou no meio tempo, a regra diz como ela está.
  async function again(ctx, { acao }, alvo, data) {
    const { me, day, lists: all } = ctx.world;

    if (acao === 'cancelar_todas') {
      return await doCancelAll(ctx, alvo);
    }

    if (acao === 'cancelar_qual') {
      const entries = byRequest(ctx.world, currentOf(ctx.world, alvo));

      return entries.length ? confirmCancelAll(ctx, entries) : GONE;
    }

    if (acao === 'aceitar_todas' || acao === 'recusar_todas') {
      return await doAnswerAll(ctx, acao.split('_')[0], alvo, data);
    }

    const ids = new Set([].concat(alvo));
    const mine = { credor: all.sent, devedor: all.received }[sideOf(acao)] || [...all.received, ...all.sent];
    const chosen = mine.filter((charge) => ids.has(charge.id) || ids.has(requestIdOf(charge)) || ids.has(charge.pagamentoInformado?.id));

    if (!chosen.length) {
      return GONE;
    }

    if (acao === 'paguei' || acao === 'recebi') {
      const core = acao === 'paguei' ? charges.reportPayment : charges.confirmPayment;
      const list = chosen.filter((charge) => isPayable(charge, day) || isInformed(charge));
      const entries = [...new Set(list.map((charge) => currentOf(ctx.world, charge.id)[0]))].filter(Boolean);

      return data.sure || !entries.length ? say(ctx, await core(me, chosen.map(({ id }) => id), { cents: data.cents ?? null })) : await payment(ctx, acao, entries, data);
    }

    const known = currentOf(ctx.world, alvo)[0] || { kind: null, section: null };

    return await ACTIONS[acao](ctx, { ...board.entryOf(ctx.world, { ...known, charges: chosen }), alvo }, data);
  }

  async function answerOpen(ctx, pending, reading) {
    const found = currentOf(ctx.world, pending.alvo);
    const same = merged(ctx.world, found.filter(({ kind }) => kind === pending.assunto));

    if (same.length !== 1) {
      return found.length ? await openEntry(ctx, found[0], { lead: `${CHANGED} Agora ela está assim:` }) : GONE;
    }

    return await respond(ctx, same[0], reading, Object.values(pending.acoes || {}));
  }

  const pickedNumber = (command) => Number(command.match(/^(?:(?:o|a|numero|opcao|cobranca|conta) )*(\d{1,2})[ªº]?$/)?.[1]) || null;

  // "Qual delas você quer resolver?" Só mostra a conta: nada é decidido aqui.
  async function answerList(session, command, { no }) {
    const number = pickedNumber(command);
    const words = normalizeNickname(command);

    if (no) {
      return KEPT;
    }

    if (number) {
      return await openNumber(await open(session), number);
    }

    // "A do Carlos", "o restaurante": vale quando uma conta só tem esse nome.
    if (words.length < 3 || words.split(' ').length > 5) {
      return null;
    }

    const ctx = await open(session);
    const matches = ctx.world.entries.filter((entry) => board.isAbout(entry, words));

    return matches.length === 1 ? await openEntry(ctx, matches[0]) : null;
  }

  async function answerPick(pending, command, { no }, act) {
    const number = pickedNumber(command);
    const words = normalizeNickname(command);
    const isShort = words && words.split(' ').length <= 5;
    const options = Object.values(pending.opcoes || {});
    const all = options.find(({ todas }) => todas);
    const about = words.replace(/^(?:(?:[oa]s?|d[oae]s?|foi|era|e|eh) )+/, '');
    const matches = isShort && about.length > 2 ? options.filter(({ nome, todas }) => !todas && ` ${normalizeNickname(nome)} `.includes(` ${about} `)) : [];
    const option = number ? options[number - 1] : all && /^(?:foi |paguei |pagou |recebi )?(?:tudo|todas?|todos|as duas|os dois|as tres|as contas)$/.test(command) ? all : matches.length === 1 ? matches[0] : null;

    if (!option) {
      return no ? NOTHING_CHANGED : null;
    }

    return await act(async (ctx) => {
      // A opção mostrou a conta e o valor: escolher já é confirmar, a não ser que a pessoa tenha dito outro valor.
      const data = { ...pending.dados, ...(option.cents ? { cents: option.cents } : {}), explicit: true, sure: !pending.dados?.cents && !pending.dados?.half };

      if (option.todas) {
        return await again(ctx, { ...pending, acao: option.acao || pending.acao }, option.alvo, data);
      }

      const entries = fitting(currentOf(ctx.world, option.alvo), pending.acao);

      return entries.length ? await perform(ctx, pending.acao, entries, data) : GONE;
    });
  }

  async function openNumber(ctx, number) {
    const { closed, entries, other } = await board.byNumber(ctx.world, number);

    if (other) {
      return other.kind === 'divisao' ? await lists.split(ctx, other.id) : await openNotice(ctx.session, other.kind, other.id) || 'Isso já foi resolvido. 🙂';
    }

    if (closed) {
      return lists.details(ctx.world, closed);
    }

    return entries.length ? await openEntry(ctx, entries[0]) : 'Esse número não está na lista. Veja de novo: *pendências*';
  }

  function readChoice({ opcoes }, command) {
    const options = Object.values(opcoes || {});
    const [, number] = command.match(/^(?:(?:o|a|numero|opcao) )*(\d)[ªº]?$/) || [];

    if (number) {
      return options[Number(number) - 1] || null;
    }

    if (command.split(' ').length > 6) {
      return null;
    }

    const key = /\b(?:total|tudo|todas?|inteir[oa]|ao todo)\b/.test(command) ? 'todas' : /\b(?:parcela|mes|proxima|uma|essa|esta|cada|primeira)\b/.test(command) ? 'uma' : null;

    return (key && options.find(({ chave }) => chave === key)) || null;
  }

  async function answerValue(pending, command, { later, leave, no }, act) {
    const [, value, scope] = command.match(VALUE_ANSWER) || [];

    if (value) {
      const per = /mes|parcela|cada/.test(scope || '') ? 'parcela' : scope ? 'total' : null;

      return await act((ctx) => again(ctx, pending, pending.alvo, { cents: toCents(parsePositiveMoney(value)), per }));
    }

    if (later || leave) {
      return NOTHING_CHANGED;
    }

    if (no || DONT_KNOW.test(command)) {
      return pending.acao === 'contestar' ? await act((ctx) => again(ctx, pending, pending.alvo, { withoutValue: true })) : NOTHING_CHANGED;
    }

    return null;
  }

  // ─── O QUE AS OUTRAS PARTES DO BOT USAM ───────────────────
  async function executeOld(ctx, { amount, chargeId, tipo }) {
    const { me } = ctx.world;
    const cents = amount ? toCents(amount) : null;
    const work = {
      approve_suggestion: () => charges.approve(me, chargeId),
      cancel_charge: () => charges.cancel(me, chargeId),
      confirm_receipt: () => charges.confirmPayment(me, chargeId, { cents }),
      inform_payment: () => charges.reportPayment(me, chargeId, { cents }),
    }[tipo];

    return say(ctx, await work());
  }

  // O fluxo antigo (cobrança pelo código, sem amizade) entrega aqui as cobranças que já nasceram com as regras novas.
  // `action`: accept, refuse, cancel ou paid (quem deve informa o pagamento; quem cobrou confirma que recebeu).
  async function actOn(session, chargeId, action) {
    const ctx = await open(session);
    const { lists: all, me } = ctx.world;
    const charge = [...all.received, ...all.sent].find(({ id }) => id === chargeId);

    if (!charge) {
      return NOT_FOUND;
    }

    const isDebtor = charge.tagDestino === me.tag;
    const work = {
      accept: () => charges.accept(me, chargeId),
      cancel: () => charges.cancel(me, chargeId),
      paid: () => (isDebtor ? charges.reportPayment(me, chargeId) : charges.confirmPayment(me, chargeId)),
      refuse: () => charges.refuse(me, chargeId),
    }[action];

    if (action !== 'paid' && isDebtor !== (sideOf(ACTION_OF[action]) === 'devedor')) {
      return wrongSide(ACTION_OF[action], board.closed(ctx.world, chargeId));
    }

    return say(ctx, await work());
  }

  // A fatura do cartão fechou em outro dia. A deste ciclo muda para a data real, e as próximas seguem o novo dia.
  async function closeCardCycle(session, card, closingIso) {
    const tag = sessionTag(session);
    const { sent } = await charges.listOf(tag);
    // Também muda a data do que ainda espera resposta, mas não a de uma fatura que já ficou para trás.
    const isOfCycle = (charge) => storedEstado(charge) === ESTADOS.AGUARDANDO_FECHAMENTO ||
      ([ESTADOS.AGUARDANDO_ACEITE, ESTADOS.CONTESTADA, ESTADOS.INFORMADO].includes(storedEstado(charge)) && String(charge.fechamentoPrevisto) >= daysBefore(closingIso, 10));
    const pending = sent.filter((charge) => charge.cartaoId === card.id && isOpen(charge) && hasInvoice(charge) && isOfCycle(charge))
      .sort((a, b) => String(a.fechamentoPrevisto).localeCompare(String(b.fechamentoPrevisto)));

    if (!pending.length || Date.parse(pending[0].fechamentoPrevisto) > Date.parse(closingIso) + 40 * 86400000) {
      return { closed: 0 };
    }

    const first = pending[0].fechamentoPrevisto;
    const cycle = computeCycle(card, daysBefore(closingIso, 1));
    const dates = new Map(pending.map((charge) => {
      const planned = parseIso(charge.fechamentoPrevisto);

      return [charge.id, charge.fechamentoPrevisto === first
        ? { fechamentoPrevisto: closingIso, vencimento: cycle?.vencimento || charge.vencimento }
        : { fechamentoPrevisto: isoFrom(planned.year, planned.monthIndex, Number(card.diaFechamento)) }];
    }));

    await charges.reschedule(tag, dates);

    return await charges.closeInvoices(tag, { force: new Set(pending.filter((charge) => charge.fechamentoPrevisto === first).map(({ id }) => id)) });
  }

  // O que há entre a pessoa e um amigo, para o perfil da amizade.
  async function relationship(tag, friendTag) {
    const world = await board.load({ tag });

    return { lines: await lists.profile(world, friendTag) };
  }

  // O número do fluxo antigo só vale aqui para uma cobrança que já nasceu com as regras novas.
  async function notedEntry(tag, index) {
    const { entries } = await board.byNumber(await board.load({ tag }), index);

    return entries.length ? { charge: entries[0].charges[0], index, role: entries[0].view.role } : null;
  }

  return {
    actOn,
    answer,
    board,
    closeCardCycle,
    forgetNumbers: numbers.forget,
    isAnswerTo,
    listCharges: charges.listOf,
    notedEntry,
    notices: ['cobranca', 'contestacao', 'pagamento', 'recusa', 'acerto', 'receber'].map(noticeOf),
    process,
    processClosingsFor: async (tag, { notifyParties = true } = {}) => await charges.closeInvoices(tag, { tellPeople: notifyParties }),
    processDueRemindersFor: charges.dueReminders,
    questions: new Set([...QUESTIONS, ...OLD_QUESTIONS]),
    relationship,
    unread,
  };
}

module.exports = {
  createObligationService,
  parseObligationCommand,
};
