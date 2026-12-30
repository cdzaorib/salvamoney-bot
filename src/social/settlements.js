'use strict';

const { randomBytes } = require('node:crypto');
const { byCreation } = require('../bot/charge-list');
const { hasInvoice, isPayable, saldoCents, wasAccepted } = require('../bot/charge-state');
const { formatCents, fromCents, toCents } = require('../bot/finance-utils');
const { userPath } = require('../bot/user-data');
const { sum } = require('./charge-ledger');
const { isContested } = require('./charge-view');

// Quando os dois se devem, dá para simplificar: em vez de dois pagamentos, um só, com a diferença. Uma pessoa propõe,
// a outra concorda, e só então cada conta recebe a sua parte como paga. Nenhuma conta é apagada nem criada: o
// histórico de cada uma guarda quanto foi compensado.
//
//   usuarios/{tag}/acertos/{id}   a mesma proposta nas duas contas
//     { id, de, para, nomeDe, nomePara, estado, criadoEm, respondidoEm, contas: { [cobrança]: saldo }, deve: { [tag]: valor } }
const SUBJECT = 'compensacao';
const EXPIRES_MS = 14 * 24 * 60 * 60 * 1000;
const KEEP_MAX = 60;

function createSettlements({ charges, db, firebaseOps, inbox, isBlocked = async () => false, nicknamesOf, notify, now = () => new Date(), outbox, todayIso, userData }) {
  const { ref, update } = firebaseOps;
  const pathOf = (tag, id) => `${userPath(tag)}/acertos/${id}`;
  const isWaiting = (record) => record?.estado === 'proposto' && now().getTime() - Date.parse(record.criadoEm) < EXPIRES_MS;

  // Só o que já foi aceito e já dá para pagar. O que está na fatura aberta, em discussão ou com um pagamento
  // esperando confirmação fica de fora: esse valor ainda pode mudar.
  const isReady = (charge) => wasAccepted(charge) && isPayable(charge, todayIso()) && !isContested(charge) && !charge.ajuste &&
    !(hasInvoice(charge) && String(charge.fechamentoPrevisto) > todayIso());
  const byDue = (a, b) => String(a.vencimento || a.data || '').localeCompare(String(b.vencimento || b.data || '')) || byCreation(a, b);

  function planFor(me, other, { received, sent }) {
    const iOwe = received.filter((charge) => charge.tagOrigem === other && isReady(charge)).sort(byDue);
    const theyOwe = sent.filter((charge) => charge.tagDestino === other && isReady(charge)).sort(byDue);
    const [mine, theirs] = [sum(iOwe, saldoCents), sum(theyOwe, saldoCents)];

    return {
      iOwe,
      offsetCents: Math.min(mine, theirs),
      other,
      // Quem ainda paga alguma coisa depois da compensação, e quanto.
      restCents: Math.abs(mine - theirs),
      restDebtor: mine === theirs ? null : mine > theirs ? me : other,
      theyOwe,
      toPayCents: mine,
      toReceiveCents: theirs,
    };
  }

  // Como ficaria. Só mostra, não muda nada.
  async function preview(me, other) {
    const plan = planFor(me.tag, other, await charges.listOf(me.tag));

    return plan.offsetCents ? { code: 'plan', ...plan } : { code: plan.toPayCents || plan.toReceiveCents ? 'one_way' : 'nothing', ...plan };
  }

  async function list(tag) {
    return Object.values((await userData.readChild(tag, 'acertos')) || {}).filter(Boolean)
      .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
  }

  const waitingOn = async (tag) => (await list(tag)).filter((record) => record.para === tag && isWaiting(record));
  // As que esta pessoa propôs e ainda esperam a outra.
  const sentBy = async (tag) => (await list(tag)).filter((record) => record.de === tag && isWaiting(record));

  // As cobranças dos dois lados, lidas de novo com as duas pessoas travadas.
  async function withBoth(me, other, ids, decide) {
    const { received, sent } = await charges.listOf(me.tag);
    const idsOf = (items, tag, field) => items.filter((charge) => charge[field] === tag && (!ids || ids.has(charge.id))).map(({ id }) => id);

    return await charges.changeAll([
      { creditor: me.tag, debtors: [other], ids: idsOf(sent, other, 'tagDestino') },
      { creditor: other, debtors: [me.tag], ids: idsOf(received, other, 'tagOrigem') },
    ], async ([mine, theirs], tell) => await decide({ mine, plan: planFor(me.tag, other, { received: theirs.charges, sent: mine.charges }), tell, theirs }));
  }

  // Os acertos mais antigos saem da lista. O que foi compensado continua no histórico de cada conta.
  async function forgetOld(tag) {
    const old = (await list(tag)).filter((record) => !isWaiting(record)).slice(KEEP_MAX - 1);

    return Object.fromEntries(old.map(({ id }) => [pathOf(tag, id), null]));
  }

  // Já há uma proposta entre os dois esperando resposta, de um lado ou do outro?
  async function openWith(me, other) {
    const [open] = (await list(me.tag)).filter((record) => isWaiting(record) && [record.de, record.para].includes(other));

    return open ? { code: open.de === me.tag ? 'already_sent' : 'answer_theirs', record: open } : null;
  }

  // `expected` é quanto se compensaria na prévia que a pessoa viu. Se as contas mudaram depois, nada é enviado.
  async function propose(me, other, { expected = null } = {}) {
    if (await isBlocked(me.tag, other)) {
      return { code: 'not_allowed' };
    }

    const open = await openWith(me, other);

    if (open) {
      return open;
    }

    const [mine, theirs] = await Promise.all([userData.getContact(me.tag), userData.getContact(other)]);

    if (!theirs?.phone) {
      return { code: 'alone' };
    }

    return await withBoth(me, other, null, async ({ plan, tell }) => {
      // Dois toques no mesmo botão, ou os dois propondo ao mesmo tempo: a primeira proposta é a que fica.
      const made = await openWith(me, other);

      if (made) {
        return made;
      }

      if (!plan.offsetCents) {
        return { code: plan.toPayCents || plan.toReceiveCents ? 'one_way' : 'nothing', ...plan };
      }

      if (expected !== null && expected !== plan.offsetCents) {
        return { code: 'changed', ...plan };
      }

      const at = now();
      const id = `ac_${at.getTime().toString(36)}${randomBytes(3).toString('hex')}`;
      const record = {
        contas: Object.fromEntries([...plan.iOwe, ...plan.theyOwe].map((charge) => [charge.id, fromCents(saldoCents(charge))])),
        criadoEm: at.toISOString(),
        de: me.tag,
        deve: { [me.tag]: fromCents(plan.toPayCents), [other]: fromCents(plan.toReceiveCents) },
        estado: 'proposto',
        id,
        nomeDe: mine?.firstName || 'Alguém',
        nomePara: theirs.firstName || 'Alguém',
        para: other,
      };

      tell({ de: me.tag, para: other, pedido: id, subject: SUBJECT, tipo: 'compensacao_proposta', valor: fromCents(plan.offsetCents) });

      return { code: 'proposed', id, ...plan, saves: { ...await forgetOld(me.tag), ...await forgetOld(other), [pathOf(me.tag, id)]: record, [pathOf(other, id)]: record } };
    });
  }

  const find = async (tag, id) => await userData.readChild(tag, `acertos/${id}`);
  const statePaths = ({ de, id, para }, fields) => Object.fromEntries([de, para].flatMap((tag) => Object.entries(fields).map(([key, value]) => [`${pathOf(tag, id)}/${key}`, value])));

  // Reparte o que se compensa entre as contas de um lado, da que vence primeiro para a última.
  async function pay(work, items, cents, { by, id }) {
    let left = cents;

    for (const charge of items) {
      const part = Math.min(left, saldoCents(charge));

      if (part > 0) {
        await charges.settle(work, charge, part, { by, netted: id, payment: `${id}_${charge.id.slice(-6)}` });
        left -= part;
      }
    }
  }

  // Quem recebeu a proposta concorda. Se alguma conta mudou desde então, nada é compensado: a proposta era outra.
  async function accept(me, id) {
    const record = await find(me.tag, id);

    if (!record || record.para !== me.tag) {
      return { code: 'not_found' };
    }

    if (!isWaiting(record)) {
      return { code: record.estado === 'aceito' ? 'accepted_before' : 'expired', record };
    }

    const result = await withBoth(me, record.de, new Set(Object.keys(record.contas || {})), async ({ mine, plan, tell, theirs }) => {
      const current = await find(me.tag, id);

      if (!isWaiting(current)) {
        return { code: current?.estado === 'aceito' ? 'accepted_before' : 'expired', record };
      }

      const at = now().toISOString();
      const asked = record.contas || {};
      const same = [...plan.iOwe, ...plan.theyOwe].filter((charge) => saldoCents(charge) === toCents(asked[charge.id]));

      if (same.length !== Object.keys(asked).length) {
        return { code: 'changed', saves: statePaths(record, { estado: 'expirado', respondidoEm: at }) };
      }

      await pay(mine, plan.theyOwe, plan.offsetCents, { by: me.tag, id });
      await pay(theirs, plan.iOwe, plan.offsetCents, { by: me.tag, id });
      tell({ de: me.tag, para: record.de, pedido: id, subject: SUBJECT, tipo: 'compensacao_aceita', valor: fromCents(plan.offsetCents) });

      return { code: 'settled', ...plan, saves: statePaths(record, { compensado: fromCents(plan.offsetCents), estado: 'aceito', respondidoEm: at }) };
    });

    if (result.code !== 'busy') {
      await inbox.close(me.tag, SUBJECT, id);
    }

    return result;
  }

  // Recusar (quem recebeu) ou desistir (quem propôs). As contas continuam como estavam.
  async function close(me, id, estado) {
    const record = await find(me.tag, id);
    const isMine = record && (estado === 'recusado' ? record.para : record.de) === me.tag;

    if (!isMine || !isWaiting(record)) {
      return { code: isMine ? 'expired' : 'not_found', record };
    }

    await update(ref(db), statePaths(record, { estado, respondidoEm: now().toISOString() }));
    await inbox.close(record.para, SUBJECT, id);

    return { code: estado === 'recusado' ? 'declined' : 'withdrawn', record };
  }

  async function decline(me, id) {
    const result = await close(me, id, 'recusado');

    if (result.code === 'declined') {
      const { changes, records } = await outbox.prepare([{ de: me.tag, para: result.record.de, pedido: id, subject: SUBJECT, tipo: 'compensacao_recusada' }]);

      await update(ref(db), changes);

      for (const record of records) {
        result.notified = await outbox.deliver(record);
      }
    }

    return result;
  }

  // ─── OS AVISOS ────────────────────────────────────────────
  const OPTIONS = [{ action: 'concordar', label: 'Concordar', say: 'concordo' }, { action: 'recusar', label: 'Agora não', say: 'agora não' }];

  // A proposta, escrita para quem vai responder.
  function questionText(record, viewer, who) {
    const other = record.de === viewer ? record.para : record.de;
    const [mine, theirs] = [toCents(record.deve[viewer]), toCents(record.deve[other])];
    const rest = Math.abs(mine - theirs);

    return [
      `🔁 *${who}* quer simplificar as contas de vocês.`,
      '',
      `Hoje você deve ${formatCents(mine)} e tem ${formatCents(theirs)} a receber.`,
      rest ? `Juntando tudo, sobra um pagamento só: ${mine > theirs ? `você paga *${formatCents(rest)}* para ${who}` : `${who} te paga *${formatCents(rest)}*`}.` : 'Juntando tudo, vocês ficam quites.',
      '',
      'Cada conta continua no histórico, com o valor que foi compensado. Você concorda?',
    ].join('\n');
  }

  async function describe(viewer, record) {
    const other = record.de === viewer ? record.para : record.de;
    const who = (await nicknamesOf(viewer)).get(other) || (other === record.de ? record.nomeDe : record.nomePara) || 'Alguém';

    return { options: OPTIONS, text: questionText(record, viewer, who), who };
  }

  outbox.register(SUBJECT, async ({ para, pedido, tipo }) => {
    const [contact, record] = await Promise.all([userData.getContact(para), find(para, pedido)]);

    if (!contact?.phone || !record) {
      return null;
    }

    const { options, text, who } = await describe(para, record);

    if (tipo === 'compensacao_proposta') {
      return isWaiting(record) ? await inbox.ask(contact, { id: pedido, kind: SUBJECT, options, text }) : null;
    }

    const rest = toCents(record.deve[record.de]) - toCents(record.deve[record.para]);

    return await notify.tracked(contact.phone, (tipo === 'compensacao_aceita'
      ? [`✅ *${who}* concordou, e as contas de vocês foram simplificadas: ${formatCents(toCents(record.compensado))} se compensaram.`,
        rest ? `Agora ${rest > 0 ? `você deve ${formatCents(rest)} para ${who}` : `${who} te deve ${formatCents(-rest)}`}.` : 'Vocês estão quites.']
      : [`*${who}* preferiu não simplificar as contas agora. Nada mudou: cada conta continua como estava.`]).join('\n'));
  });

  // Quem apaga a conta não deixa uma proposta sem dono do outro lado. O que já foi compensado continua no histórico das contas.
  async function deletionPaths(tag) {
    const open = (await list(tag)).filter(({ estado }) => estado === 'proposto');

    return Object.fromEntries(open.map(({ de, id, para }) => [pathOf(de === tag ? para : de, id), null]));
  }

  return { accept, decline, deletionPaths, describe, find, list, preview, propose, sentBy, waitingOn, withdraw: async (me, id) => await close(me, id, 'cancelado') };
}

module.exports = { EXPIRES_MS, SUBJECT, createSettlements };
