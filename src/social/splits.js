'use strict';

const { sameMerchant } = require('../bank/merchant');
const { addMonthsIso, computeCycle } = require('../bot/card-cycle');
const { detectarCategoria } = require('../bot/categories');
const { shareByWeight, shareInInstallments, shareOut } = require('../bot/charge-list');
const { ESTADOS, isOpen, legacyStatusFor, saldoCents, storedEstado, valorCobradoCents } = require('../bot/charge-state');
const { fromCents, toCents } = require('../bot/finance-utils');
const { userPath } = require('../bot/user-data');
const { requestIdOf, splitLedger, sum } = require('./charge-ledger');
const { groupBy } = require('./charge-view');

// Dividir uma conta: grava o gasto de quem pagou (só a parte dele), pede a parte de cada amigo e guarda a divisão.
// Tudo entra em uma gravação só, com os avisos. Ninguém passa a dever nada aqui: isso só acontece no aceite.
const MAX_PEOPLE = 20;
const MAX_INSTALLMENTS = 48;
const safeId = (id) => String(id || '').replace(/[.#$[\]/:\s]/g, '_');

// Quanto fica com quem pagou e quanto cada amigo deve, parcela por parcela. Por parcela, a parte de cada um
// acompanha a fatura. Pelo total, os amigos acertam de uma vez só.
function partsOf({ installmentMode, installments, participants, payerCents }) {
  const count = installments && installmentMode !== 'unica' ? installments : 1;
  const [own, ...owed] = installmentMode === 'parcela' && count > 1
    ? shareInInstallments([payerCents, ...participants.map(({ cents }) => cents)], count)
    : [shareOut(payerCents || 0, count), ...participants.map(({ cents }) => [cents])];

  return { count, owed, own };
}

// O que vale para toda divisão, venha ela de uma frase ou do painel. `small` é quem ficaria com uma parcela zerada: cada
// parcela vira uma cobrança, e nenhuma pode sair sem valor.
function settleDraft(wanted) {
  const draft = { ...wanted, payment: { ...wanted.payment } };

  if (draft.kind === 'charge') {
    Object.assign(draft, { installments: null, payment: { cardId: null, cardName: null, tipo: null } });
  }

  // No Pix e no débito não há parcela.
  if (draft.installments && ['debito', 'pix'].includes(draft.payment.tipo)) {
    draft.installments = null;
  }

  draft.installmentMode = draft.installments ? (draft.installmentMode === 'total' ? 'total' : 'parcela') : 'unica';

  return { draft, small: draft.installmentMode === 'parcela' ? draft.participants.find(({ cents }) => cents < draft.installments) || null : null };
}

function createSplits({ cardOf = async () => null, categoryFor = async (me, text) => detectarCategoria(text), charges, dateUtils, isFriend, now = () => new Date(), todayIso, userData }) {
  const monthKeyFor = (iso) => dateUtils.monthKey(new Date(`${iso}T12:00:00.000Z`));

  // Confere a conta antes de qualquer gravação: as partes precisam somar exatamente o total.
  function check(me, { installments, kind, participants, payerCents, totalCents }) {
    const tags = participants.map(({ tag }) => tag);
    const count = installments || 1;

    if (!participants.length || participants.length > MAX_PEOPLE || new Set(tags).size !== tags.length || tags.includes(me.tag)) {
      return 'invalid_people';
    }

    if (count > MAX_INSTALLMENTS || participants.some(({ cents }) => !Number.isInteger(cents) || cents < count)) {
      return 'invalid_value';
    }

    return kind === 'split' && payerCents + sum(participants, ({ cents }) => cents) !== totalCents ? 'invalid_total' : null;
  }

  function newCharge({ card, cents, creditor, debtor, draft, index, people, splitId, timestamp, total }) {
    const cycle = card ? computeCycle(card, draft.date, index) : null;
    // Parcela sem cartão cadastrado não tem fatura: cada uma vence um mês depois da outra.
    const due = cycle?.vencimento || (total > 1 ? addMonthsIso(draft.date, index + 1) : null);
    const value = fromCents(cents);

    return {
      aceitaEm: null,
      cartaoId: card?.id || null,
      createdAt: timestamp,
      data: draft.date,
      descricao: draft.description,
      divisaoId: draft.kind === 'split' ? splitId : null,
      estado: ESTADOS.AGUARDANDO_ACEITE,
      fechamentoPrevisto: cycle?.fechamento || null,
      grupoParcelasId: total > 1 ? splitId : null,
      historico: { h001: { em: timestamp, por: creditor.tag, tipo: 'criada', valor: value } },
      id: `${splitId}_${debtor.tag}_${index + 1}`,
      meioPagamento: draft.payment?.tipo || null,
      modelo: 3,
      nomeDestino: debtor.firstName,
      nomeOrigem: creditor.firstName,
      origem: draft.kind === 'split' ? 'divisao' : 'cobranca_amigo',
      parcelaNum: total > 1 ? index + 1 : null,
      parcelaTotal: total > 1 ? total : null,
      pedidoId: `${splitId}_${debtor.tag}`,
      pessoas: people,
      respondedAt: null,
      status: legacyStatusFor(ESTADOS.AGUARDANDO_ACEITE),
      tagDestino: debtor.tag,
      tagOrigem: creditor.tag,
      updatedAt: timestamp,
      valorCobrado: value,
      valorOriginal: value,
      valorPago: 0,
      valorTotal: draft.totalCents === null || draft.totalCents === undefined ? value : fromCents(draft.totalCents),
      vencimento: due,
    };
  }

  // O gasto de quem pagou, uma linha por parcela, com o valor cheio ao lado da parte dele.
  function payerExpenses({ category, count, draft, own, splitId, tag, timestamp }) {
    const gross = shareOut(draft.totalCents, count);

    return own.map((cents, index) => {
      const date = addMonthsIso(draft.date, index);

      return {
        expense: {
          cat: category || 'Outros',
          compartilhado: true,
          createdAt: timestamp,
          date,
          desc: count > 1 ? `${draft.description} (${index + 1}/${count}x)` : draft.description,
          divisaoId: splitId,
          origem: 'divisao',
          user: tag,
          value: fromCents(cents),
          valorBruto: fromCents(gross[index]),
          viaBot: true,
          ...(draft.payment?.tipo ? { meioPagamento: draft.payment.tipo } : {}),
          ...(draft.payment?.cardId ? { cartaoId: draft.payment.cardId } : {}),
          ...(count > 1 ? { parcelaId: splitId, parcelaNum: index + 1, parcelaTotal: count } : {}),
        },
        id: `${splitId}_p${index + 1}`,
        monthKey: monthKeyFor(date),
      };
    });
  }

  // Uma compra que já estava anotada: o mesmo gasto passa a mostrar só a parte da pessoa. Não nasce outro.
  function shareExisting(work, { draft, expenses, splitId, tag }) {
    const gross = expenses.map(({ item }) => toCents(item.value));
    const own = shareByWeight(draft.payerCents, gross);

    expenses.forEach(({ id, monthKey }, index) => work.edit(`${userPath(tag)}/gastos/${monthKey}/${id}`, {
      compartilhado: true,
      divisaoId: splitId,
      origem: 'divisao',
      origemAnterior: expenses[index].item.origem || null,
      updatedAt: work.at,
      value: fromCents(own[index]),
      valorBruto: fromCents(gross[index]),
    }));
  }

  // Os gastos que a divisão vai aproveitar, como estão agora. Null quando algum mudou ou já foi dividido.
  async function loadExisting(tag, refs) {
    const found = await Promise.all(refs.map(async ({ id, monthKey }) => ({ id, item: await userData.readChild(tag, `gastos/${monthKey}/${id}`), monthKey })));

    return found.every(({ item }) => item && !item.divisaoId && item.origem !== 'cobranca') ? found : null;
  }

  async function create(me, draft) {
    const splitId = safeId(draft.id);
    const problem = splitId ? check(me, draft) : 'invalid';

    if (problem) {
      return { code: problem };
    }

    const strangers = [];

    for (const person of draft.participants) {
      if (!(await isFriend(me.tag, person.tag))) {
        strangers.push(person);
      }
    }

    if (strangers.length) {
      return { code: 'not_friends', people: strangers };
    }

    const isSplit = draft.kind === 'split';
    const card = draft.payment?.tipo === 'cartao' && draft.payment.cardId ? await cardOf(me.tag, draft.payment.cardId) : null;
    const [creditor, category, ...debtors] = await Promise.all([
      userData.getContact(me.tag),
      isSplit && !draft.expenseRefs ? categoryFor(me, draft.description) : null,
      ...draft.participants.map(({ tag }) => userData.getContact(tag)),
    ]);
    const { count, owed, own } = partsOf(draft);
    const people = isSplit ? draft.participants.length + (draft.includePayer ? 1 : 0) + (draft.outsiders || 0) : null;
    const phone = String(me.phone || creditor?.phone || '').replace(/\D/g, '');

    const result = await charges.change({ creditor: me.tag, debtors: [], ids: [] }, async (work, tell) => {
      const already = work.sent[`${splitId}_${draft.participants[0].tag}_1`] || (isSplit && await userData.readChild(me.tag, `divisoes/${splitId}`));

      // A mesma confirmação chegou duas vezes: a divisão já existe, e nada é criado de novo.
      if (already) {
        return { code: 'created_before' };
      }

      const existing = draft.expenseRefs?.length ? await loadExisting(me.tag, draft.expenseRefs) : null;

      if (draft.expenseRefs?.length && !existing) {
        return { code: 'expense_changed' };
      }

      const expenseIds = [];

      if (existing) {
        shareExisting(work, { draft, expenses: existing, splitId, tag: me.tag });
        expenseIds.push(...existing.map(({ id }) => id));
      } else if (isSplit && draft.payerCents > 0) {
        payerExpenses({ category, count, draft, own, splitId, tag: me.tag, timestamp: work.at }).forEach(({ expense, id, monthKey }) => {
          const path = `${userPath(me.tag)}/gastos/${monthKey}/${id}`;

          work.create(path, expense);
          expenseIds.push(id);

          if (phone) {
            work.create(`transactionsByUser/${phone}/${monthKey}/${id}`, {
              ...expense, legacyExpenseId: id, legacyGroup: 'SALVAMONEY', legacyUser: me.tag, migrated: false, sourcePath: path,
            });
          }
        });
      }

      const chargeIds = [];

      for (const [position, person] of draft.participants.entries()) {
        for (const [index, cents] of owed[position].entries()) {
          const charge = newCharge({
            card, cents, creditor: { firstName: creditor?.firstName || 'Alguém', tag: me.tag },
            debtor: { firstName: debtors[position]?.firstName || person.apelido || 'Alguém', tag: person.tag },
            draft, index, people, splitId, timestamp: work.at, total: owed[position].length,
          });

          await work.createCharge(charge);
          chargeIds.push(charge.id);
        }

        tell({ dados: { lado: 'devedor' }, de: me.tag, para: person.tag, pedido: `${splitId}_${person.tag}`, tipo: 'cobranca_nova', valor: fromCents(person.cents) });
      }

      if (isSplit) {
        work.create(`${userPath(me.tag)}/divisoes/${splitId}`, {
          cartaoId: card?.id || null,
          cobrancaIds: chargeIds,
          criadoEm: work.at,
          data: draft.date,
          descricao: draft.description,
          gastoIds: expenseIds,
          meioPagamento: draft.payment?.tipo || null,
          modoParcelamento: count > 1 ? draft.installmentMode : null,
          pagadorParticipa: Boolean(draft.includePayer),
          parcelas: count,
          participantes: Object.fromEntries(draft.participants.map((person) => [person.tag, fromCents(person.cents)])),
          pessoas: people,
          valorLiquidoPagador: fromCents(draft.payerCents),
          valorTotal: fromCents(draft.totalCents),
        });
      }

      return { code: 'created' };
    });

    return { ...result, splitId };
  }

  // "O João pagou, eu devo 45 para ele": quem deve anota a própria dívida, então ela já nasce aceita. Para o
  // João é um valor a receber, e ele pode cancelar se não for isso. `promised` é o dia em que ela pretende pagar.
  async function declareDebt(me, { cents, date = todayIso(), description, id, promised = null, to }) {
    const splitId = safeId(id);

    if (!splitId || !Number.isInteger(cents) || cents <= 0 || to === me.tag) {
      return { code: 'invalid' };
    }

    if (!(await isFriend(me.tag, to))) {
      return { code: 'not_friends' };
    }

    const [creditor, debtor] = await Promise.all([userData.getContact(to), userData.getContact(me.tag)]);

    return await charges.change({ creditor: to, debtors: [me.tag], ids: [] }, async (work, tell) => {
      if (work.sent[`${splitId}_${me.tag}_1`]) {
        return { code: 'created_before' };
      }

      const base = newCharge({
        card: null, cents, creditor: { firstName: creditor?.firstName || 'Alguém', tag: to }, debtor: { firstName: debtor?.firstName || 'Alguém', tag: me.tag },
        draft: { date, description, kind: 'charge', totalCents: null }, index: 0, people: null, splitId, timestamp: work.at, total: 1,
      });

      await work.createCharge({
        ...base,
        aceitaEm: work.at,
        criadaPor: me.tag,
        estado: ESTADOS.ACEITA,
        historico: {
          h001: { em: work.at, por: me.tag, tipo: 'divida_anotada', valor: base.valorCobrado },
          ...(promised ? { h002: { data: promised, em: work.at, por: me.tag, tipo: 'promessa' } } : {}),
        },
        origem: 'divida_anotada',
        ...(promised ? { promessa: { data: promised, em: work.at } } : {}),
        respondedAt: work.at,
        status: legacyStatusFor(ESTADOS.ACEITA),
      });
      tell({ dados: { lado: 'credor', ...(promised ? { promessa: promised } : {}) }, de: me.tag, para: to, pedido: base.pedidoId, tipo: 'divida_anotada', valor: base.valorCobrado });

      return { code: 'created' };
    });
  }

  // A mesma conta pode já existir: o João cobrou os 45, e agora quem deve conta de novo, com as palavras dele.
  async function sameDebt(me, { cents, to }) {
    const { received } = await charges.listOf(me.tag);
    const requests = groupBy(received.filter((charge) => charge.tagOrigem === to && isOpen(charge, todayIso())), requestIdOf);

    return [...requests.values()].filter((list) => sum(list, saldoCents) === cents).at(-1) || null;
  }

  // A pessoa já dividiu esta mesma conta hoje, com as mesmas pessoas e os mesmos valores? Pode ser outra compra igual, mas quase sempre é
  // um pedido repetido: quem mostra a prévia avisa antes. O que já foi cancelado ou recusado não conta.
  async function sameSplit(me, { date, description, participants }) {
    const { sent } = await charges.listOf(me.tag);
    const isAlive = (charge) => isOpen(charge, todayIso()) || storedEstado(charge) === ESTADOS.PAGA;
    const requests = [...groupBy(sent.filter((charge) => charge.data === date && isAlive(charge)), requestIdOf).values()];
    const same = participants.map(({ cents, tag }) => requests.find((list) => list[0].tagDestino === tag && sum(list, valorCobradoCents) === cents &&
      sameMerchant(list[0].descricao, description)));

    return participants.length && same.every(Boolean) ? { at: same[0][0].createdAt, splitId: same[0][0].divisaoId || null } : null;
  }

  // Uma divisão da pessoa, com a conta de cada um e para onde foi cada centavo.
  async function get(me, splitId) {
    const [split, { sent }] = await Promise.all([userData.readChild(me.tag, `divisoes/${safeId(splitId)}`), charges.listOf(me.tag)]);

    if (!split) {
      return null;
    }

    const own = sent.filter((charge) => charge.divisaoId === safeId(splitId));

    return {
      ...split,
      id: safeId(splitId),
      ledger: splitLedger(split, own),
      requests: [...groupBy(own, requestIdOf).values()],
    };
  }

  async function list(me) {
    const [splits, { sent }] = await Promise.all([userData.readChild(me.tag, 'divisoes'), charges.listOf(me.tag)]);

    return Object.entries(splits || {})
      .filter(([, split]) => split?.valorTotal)
      .map(([id, split]) => {
        const own = sent.filter((charge) => charge.divisaoId === id);

        return { ...split, id, ledger: splitLedger(split, own), requests: [...groupBy(own, requestIdOf).values()] };
      })
      .sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')) || b.id.localeCompare(a.id));
  }

  return { create, declareDebt, get, list, sameDebt, sameSplit };
}

module.exports = { MAX_INSTALLMENTS, MAX_PEOPLE, createSplits, partsOf, safeId, settleDraft };
