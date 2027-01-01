'use strict';

const { getContext } = require('../ai/request-context');
const { DEFAULT_GROUP } = require('../services/user-service');
const { addDaysIso } = require('./card-cycle');
const { formatDateBr, formatMoney, fromCents, normalizedCommand } = require('./finance-utils');
const { createSerialQueue } = require('./serial-queue');
const { sessionTag } = require('./user-data');

// O que aconteceu na conta da própria pessoa enquanto ela não estava na conversa: bateu uma meta pelo painel, o banco
// trouxe uma compra que passou do limite, a fatura vence em dois dias.
//
// Tudo entra na lista de notificações do painel. No WhatsApp só chega para quem pediu (*ativar avisos*), de dia, até dois
// por dia, uma vez por acontecimento, e nunca o que já foi respondido na conversa. A conversa do painel não é repassada.
const SUBJECT = 'conta';
const PREFERENCE = 'preferencias/avisosConta';
const MAX_PER_DAY = 2;
const DUE_DAYS = 2;
const KINDS = { fatura: 'fatura_vence', limite: 'limite_passado', meta: 'meta_alcancada' };

const TAIL = '(?: (?:automaticos?|d[aeo] (?:minha )?conta|sobre (?:a )?minha conta|d[eo] (?:painel|app|aplicativo|site)|(?:aqui )?(?:no|pelo) (?:whatsapp|zap)))*';
const WHAT = `(?:os |as |meus |minhas )?(?:avisos?|notificac(?:ao|oes))${TAIL}`;
const ON = new RegExp(`^(?:ativar|ativa|ligar|liga|reativar|quero(?: receber)?|receber|pode (?:me )?(?:mandar|enviar)|me (?:mande|manda|envie)) ${WHAT}$`);
const OFF = new RegExp(`^(?:desativar|desativa|desligar|desliga|parar|para|cancelar|silenciar|nao quero(?: mais)?(?: receber)?|(?:para|pare|parar) (?:com|de (?:me )?(?:mandar|enviar))|chega de) ${WHAT}$`);
const STATUS = new RegExp(`^(?:status (?:dos |das )?|configurar |como estao )${WHAT}$`);

function parseNoticeCommand(text) {
  const plain = normalizedCommand(text);

  return ON.test(plain) ? 'on' : OFF.test(plain) ? 'off' : STATUS.test(plain) ? 'status' : null;
}

function createAccountNotices({
  dateUtils,
  db,
  enabled = false,
  firebaseOps,
  // O que é verdade agora, na hora de escrever o aviso. Null: deixou de fazer sentido, e ele não sai.
  goalNow = async () => null,
  hours = { from: 9, until: 21 },
  invoicesNow = async () => [],
  limitNow = async () => null,
  localHour,
  logger = console,
  notify,
  now = () => new Date(),
  outbox,
  // Confere os limites de quem teve compras trazidas pelo banco. Cada limite que passou chega por `limitPassed`.
  passLimits = async () => {},
  remember = async () => {},
  userData,
}) {
  const { get, ref, update } = firebaseOps;
  const inOrder = createSerialQueue();
  const today = () => dateUtils.todayIso(now());
  const pathOf = (tag) => `grupos/${DEFAULT_GROUP}/usuarios/${tag}/${PREFERENCE}`;
  const preferenceOf = async (tag) => (await get(ref(db, pathOf(tag)))).val();
  const isOn = async (tag) => enabled && (await preferenceOf(tag))?.ativo === true;
  const sessionFor = (tag, phone) => ({ group: DEFAULT_GROUP, phone, tag, user: tag });
  let doneOn = '';

  // ─── A ESCOLHA DA PESSOA ──────────────────────────────────
  const settings = async (tag) => ({ available: enabled, hours, maxPerDay: MAX_PER_DAY, whatsapp: (await preferenceOf(tag))?.ativo === true });

  async function choose(session, whatsapp) {
    const tag = sessionTag(session);
    const current = await preferenceOf(tag);

    if (Boolean(current?.ativo) === whatsapp) {
      return { changed: false, settings: await settings(tag) };
    }

    await remember(session, [PREFERENCE]);
    await update(ref(db, pathOf(tag)), { ativo: whatsapp, mudouEm: now().toISOString() });

    return { changed: true, settings: await settings(tag) };
  }

  const RULES = `No máximo ${MAX_PER_DAY} por dia, entre ${hours.from}h e ${hours.until}h.`;

  // A resposta a "ativar avisos" e parecidos, ou null quando a mensagem é sobre outra coisa.
  async function process(session, text) {
    const command = parseNoticeCommand(text);

    if (!command) {
      return null;
    }

    if (command !== 'status') {
      await choose(session, command === 'on');
    }

    if (!enabled && command !== 'off') {
      return 'Os avisos da conta estão desligados neste momento, então não vou mandar nada por conta própria.';
    }

    if (!await isOn(sessionTag(session))) {
      return [
        command === 'off' ? '🔕 *Avisos desligados.*' : '🔕 Os avisos da sua conta estão desligados.',
        'Continuo escrevendo só quando um amigo mexe em uma conta de vocês ou quando alguém entra na sua conta.',
        'Para ligar: *ativar avisos*',
      ].join('\n');
    }

    return [
      command === 'on' ? '🔔 *Avisos ligados.*' : '🔔 Os avisos da sua conta estão ligados.',
      `Escrevo aqui quando você bater uma meta ou passar de um limite pelo painel ou pelo banco conectado, e ${DUE_DAYS} dias antes de uma fatura vencer.`,
      `${RULES} Para parar: *desativar avisos*`,
    ].join('\n');
  }

  // O convite para ligar os avisos sai uma vez só, junto com uma mensagem que a pessoa já ia receber.
  async function invite(tag) {
    if (!enabled || await preferenceOf(tag)) {
      return '';
    }

    await update(ref(db, pathOf(tag)), { convidadoEm: now().toISOString() });

    return 'Quer que eu avise aqui quando você bater uma meta, passar de um limite ou uma fatura estiver para vencer? Envie *ativar avisos*.';
  }

  // ─── UM ACONTECIMENTO ─────────────────────────────────────
  // À noite o aviso espera a manhã seguinte, e conta no dia em que vai sair.
  const sendingDay = () => (localHour() >= hours.until ? addDaysIso(today(), 1) : today());

  // `key` identifica o acontecimento: a mesma fatura, a mesma meta ou o mesmo limite no mês não avisam duas vezes.
  async function happened(session, tipo, { about = {}, key, title, valor = null }) {
    if (!enabled) {
      return;
    }

    const tag = sessionTag(session);
    const isAnswered = getContext()?.canal === 'whatsapp';

    try {
      const records = await inOrder(tag, async () => {
        const mine = (await outbox.list(tag, { limit: 500 })).items.filter(({ assunto }) => assunto === SUBJECT);

        if (mine.some((item) => item.pedido === key && item.tipo === tipo)) {
          return [];
        }

        const day = sendingDay();
        const goesOut = !isAnswered && await isOn(tag) && mine.filter(({ whatsapp }) => whatsapp === day).length < MAX_PER_DAY;
        const prepared = await outbox.prepare([{
          dados: about, de: tag, log: { titulo: title, ...(goesOut ? { whatsapp: day } : {}) }, para: tag, pedido: key, silent: !goesOut, subject: SUBJECT, tipo, valor,
        }]);

        await update(ref(db), prepared.changes);

        return prepared.records;
      });

      // O envio não segura a tela de quem está no painel. Se falhar, a fila tenta de novo.
      records.forEach((record) => void outbox.deliver(record).catch(() => logger.warn?.('[avisos] um aviso da conta ficou na fila.')));
    } catch {
      logger.error?.('[avisos] falha ao anotar um aviso da conta.');
    }
  }

  const goalReached = async (session, { alvoCents, id, nome }) => await happened(session, KINDS.meta, { about: { meta: id }, key: `${id}_${alvoCents}`, title: nome, valor: fromCents(alvoCents) });

  const limitPassed = async (session, { categoria = '', id }, total) => await happened(session, KINDS.limite, {
    about: { limite: id, mes: today().slice(0, 7) }, key: `${id}_${today().slice(0, 7)}`, title: categoria || 'gastos do mês', valor: total,
  });

  // ─── O TEXTO, NA HORA DE ENVIAR ───────────────────────────
  function dayWords(date) {
    const day = formatDateBr(date).slice(0, 5);

    return date === today() ? `hoje (${day})` : date === addDaysIso(today(), 1) ? `amanhã (${day})` : `em ${day}`;
  }

  const writers = {
    [KINDS.fatura]: async (session, { fatura, vence }) => {
      const invoice = vence >= today() && (await invoicesNow(session)).find(({ date, desc }) => date === vence && desc === fatura);

      return invoice?.cents > 0 ? [
        `💳 *${invoice.desc}* vence ${dayWords(vence)}: *${formatMoney(fromCents(invoice.cents))}*.`,
        'Já pagou? Me conte: *paguei a fatura*',
      ].join('\n') : null;
    },
    [KINDS.limite]: async (session, { limite, mes }) => (mes === today().slice(0, 7) ? await limitNow(session, limite) : null),
    [KINDS.meta]: async (session, { meta }) => await goalNow(session, meta),
  };

  outbox.register(SUBJECT, async ({ dados, para, tipo }) => {
    const phone = await isOn(para) ? (await userData.getContact(para))?.phone : null;
    const text = phone ? await writers[tipo]?.(sessionFor(para, phone), dados || {}) : null;

    return text ? await notify.tracked(phone, `${text}\n\nPara parar estes avisos: *desativar avisos*`) : null;
  });

  // ─── UMA VEZ POR DIA ──────────────────────────────────────
  async function checkOne(tag, phone) {
    const session = sessionFor(tag, phone);
    const last = addDaysIso(today(), DUE_DAYS);

    await passLimits(session);

    for (const { cents, date, desc } of await invoicesNow(session)) {
      if (cents > 0 && date >= today() && date <= last) {
        await happened(session, KINDS.fatura, {
          about: { fatura: desc, vence: date }, key: `${desc}_${date}`.slice(0, 80), title: `${desc} vence em ${formatDateBr(date).slice(0, 5)}`, valor: fromCents(cents),
        });
      }
    }

    await update(ref(db, pathOf(tag)), { conferidoEm: today() });
  }

  // As faturas que vencem logo e os limites que o banco fez passar, só de quem ligou os avisos.
  async function runDue() {
    const day = today();

    if (!enabled || doneOn === day || localHour() < hours.from || localHour() >= hours.until) {
      return { checked: 0 };
    }

    const users = (await get(ref(db, `grupos/${DEFAULT_GROUP}/usuarios`))).val() || {};
    const wanting = Object.entries(users).filter(([, user]) => {
      const { ativo, conferidoEm } = user?.preferencias?.avisosConta || {};

      return ativo === true && conferidoEm !== day && user.phone;
    });
    let failed = 0;

    for (const [tag, { phone }] of wanting) {
      try {
        await checkOne(tag, String(phone));
      } catch {
        failed += 1;
        logger.error?.('[avisos] falha ao conferir uma conta.');
      }
    }

    // Quem falhou é conferido de novo na próxima passada.
    doneOn = failed ? '' : day;

    return { checked: wanting.length - failed, ...(failed ? { failed } : {}) };
  }

  return { choose, goalReached, invite, isOn, limitPassed, process, runDue, settings };
}

module.exports = { SUBJECT, createAccountNotices, parseNoticeCommand };
