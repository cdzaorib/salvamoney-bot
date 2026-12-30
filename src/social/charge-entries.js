'use strict';

const { addMonthsIso } = require('../bot/card-cycle');
const { detectarCategoria } = require('../bot/categories');
const { chargeTitle, shareByWeight, shareOut } = require('../bot/charge-list');
const { ESTADOS, legacyStatusFor, saldoCents, valorCobradoCents, valorPagoCents, wasAccepted } = require('../bot/charge-state');
const { fromCents, toCents } = require('../bot/finance-utils');
const { userPath } = require('../bot/user-data');

const sentPath = (tag, id) => `${userPath(tag)}/cobrancasEnviadas/${id}`;
const receivedPath = (tag, id) => `${userPath(tag)}/cobrancasRecebidas/${id}`;
const chargeExpenseId = (chargeId) => `cob_${String(chargeId || '').replace(/[.#$[\]/]/g, '_')}`;

// Aplica campos na cópia em memória. Um campo como "pagamentos/pg01" entra dentro do objeto.
function withFields(record, fields) {
  const next = { ...record };

  Object.entries(fields).forEach(([key, value]) => {
    const [name, inner] = key.split('/');

    if (inner) {
      next[name] = { ...(next[name] || {}), [inner]: value };
    } else {
      next[name] = value;
    }
  });

  return next;
}

// O que uma cobrança escreve nas contas das duas pessoas:
// - quem deve só ganha um gasto depois de aceitar. O que falta pagar fica pendente, e cada pagamento
//   confirmado vira um gasto pago;
// - quem pagou a conta tem no gasto só a parte dele. O que um amigo recusa volta para esse gasto.
function createChargeEntries({ dateUtils, db, firebaseOps, now = () => new Date(), today }) {
  const { get, ref, update } = firebaseOps;
  const read = async (path) => (await get(ref(db, path))).val();
  const monthKeyFor = (iso) => dateUtils.monthKey(new Date(`${iso}T12:00:00.000Z`));

  // O dia do gasto de quem deve: o da compra, ou o do vencimento quando é uma parcela.
  function expenseDate(charge) {
    const bought = charge.data || today();

    return Number(charge.parcelaTotal) > 1 ? charge.vencimento || addMonthsIso(bought, (Number(charge.parcelaNum) || 1) - 1) : bought;
  }

  function newDebtorExpense(charge, legacy, cents, at) {
    return {
      cancelado: false,
      cat: detectarCategoria(charge.descricao || '') || 'Outros',
      cobrancaId: charge.id,
      cobrancaStatus: legacy,
      createdAt: charge.createdAt || at,
      date: expenseDate(charge),
      desc: `${legacy === 'paga' ? 'Pagamento cobrança' : 'Cobrança aceita'} - ${chargeTitle(charge)}`,
      origem: 'cobranca',
      pendente: legacy !== 'paga',
      updatedAt: at,
      user: charge.tagDestino,
      value: fromCents(cents),
    };
  }

  // Junta tudo o que uma mudança altera, dos dois lados, e grava de uma vez só: ou muda tudo, ou nada muda.
  async function open({ creditor, debtors, ids }) {
    const at = now().toISOString();
    const multipath = {};
    const created = new Map();
    const months = new Map();
    const splits = new Map();
    const sent = (await read(`${userPath(creditor)}/cobrancasEnviadas`)) || {};
    const received = Object.fromEntries(await Promise.all([...new Set(debtors)].map(async (tag) =>
      [tag, (await read(`${userPath(tag)}/cobrancasRecebidas`)) || {}])));
    // Quem apagou a conta não tem mais a sua cópia, e gravar nela traria a conta de volta pela metade.
    const sides = new Map();
    const charges = ids.map((id) => {
      const [mine, theirs] = [sent[id], debtors.map((tag) => received[tag][id]).find(Boolean)];

      sides.set(id, { received: Boolean(theirs), sent: Boolean(mine) });

      return mine || theirs ? { ...(theirs || {}), ...(mine || {}), id } : null;
    }).filter(Boolean);

    function edit(path, fields) {
      if (created.has(path)) {
        created.set(path, withFields(created.get(path), fields));
        return;
      }

      Object.entries(fields).forEach(([key, value]) => {
        multipath[`${path}/${key}`] = value;
      });
    }

    function editCharge(charge, fields) {
      const { received: hasDebtor, sent: hasCreditor } = sides.get(charge.id);

      if (hasCreditor) {
        edit(sentPath(charge.tagOrigem, charge.id), fields);
      }

      if (hasDebtor) {
        edit(receivedPath(charge.tagDestino, charge.id), fields);
      }

      return withFields(charge, fields);
    }

    // Uma cobrança nova, com a cópia de cada lado. Já aceita, ela também entra nos gastos de quem deve.
    async function createCharge(charge) {
      sides.set(charge.id, { received: true, sent: true });
      created.set(sentPath(charge.tagOrigem, charge.id), charge);
      created.set(receivedPath(charge.tagDestino, charge.id), charge);
      charges.push(wasAccepted(charge) ? await writeDebtorExpense(charge) : charge);
    }

    // ─── O GASTO DE QUEM DEVE ─────────────────────────────
    async function monthOf(tag, monthKey) {
      const path = `${userPath(tag)}/gastos/${monthKey}`;

      if (!months.has(path)) {
        months.set(path, (await read(path)) || {});
      }

      return { items: months.get(path), path };
    }

    async function writeDebtorExpense(charge, paymentId) {
      const { received: hasDebtor } = sides.get(charge.id);
      const legacy = legacyStatusFor(charge.estado);
      const closed = [ESTADOS.CANCELADA, ESTADOS.RECUSADA].includes(charge.estado);

      // Sem aceite, nada entra na conta de quem recebeu a cobrança, nem que quem cobrou diga que já recebeu.
      if (!hasDebtor || (!wasAccepted(charge) && !closed)) {
        return charge;
      }

      const monthKey = charge.pendenteGastoMes || monthKeyFor(expenseDate(charge));
      const expenseId = charge.pendenteGastoId || chargeExpenseId(charge.id);
      const { items, path } = await monthOf(charge.tagDestino, monthKey);
      const existing = items[expenseId] || null;

      if (existing?.cobrancaId && existing.cobrancaId !== charge.id) {
        throw new Error('gasto vinculado pertence a outra cobrança');
      }

      if (!existing && !wasAccepted(charge)) {
        return charge;
      }

      const settled = charge.estado === ESTADOS.PAGA;
      // O que já foi pago e já tem o seu gasto pago (os pagamentos parciais de antes).
      const recorded = Object.entries(items)
        .filter(([id, item]) => id !== expenseId && item?.origem === 'cobranca' && item.cobrancaId === charge.id && item.cancelado !== true)
        .reduce((total, [, item]) => total + toCents(item.value), 0);
      // Ao quitar, o próprio gasto pendente vira o último pagamento: não nasce outro gasto.
      const mainCents = settled ? Math.max(valorCobradoCents(charge) - recorded, 0) : saldoCents(charge);
      const unrecorded = settled ? 0 : valorPagoCents(charge) - recorded;
      const mainPath = `${path}/${expenseId}`;

      if (!existing && !closed) {
        const expense = { ...newDebtorExpense(charge, settled ? 'paga' : 'aceita', mainCents, at), ...(settled ? { paidAt: at } : {}) };

        created.set(mainPath, expense);
        items[expenseId] = expense;
      } else if (existing) {
        const fields = {
          cancelado: closed,
          cobrancaStatus: closed || settled ? legacy : 'aceita',
          pendente: !closed && !settled,
          updatedAt: at,
          value: fromCents(mainCents),
          ...(settled ? { desc: `Pagamento cobrança - ${chargeTitle(charge)}`, paidAt: at } : {}),
        };

        edit(mainPath, fields);
        items[expenseId] = { ...existing, ...fields };
      }

      if (unrecorded > 0) {
        const paidId = `${expenseId}_${paymentId || 'pg00'}`;
        const expense = {
          ...newDebtorExpense(charge, 'paga', unrecorded, at),
          cat: existing?.cat || detectarCategoria(charge.descricao || '') || 'Outros',
          date: existing?.date || expenseDate(charge),
          paidAt: at,
        };

        created.set(`${path}/${paidId}`, expense);
        items[paidId] = expense;
      }

      return editCharge(charge, { pendenteGastoId: expenseId, pendenteGastoMes: monthKey });
    }

    // ─── O GASTO DE QUEM PAGOU ────────────────────────────
    // Os gastos da conta dividida, na ordem das parcelas.
    async function payerItems(charge) {
      if (!splits.has(charge.divisaoId)) {
        const base = `${userPath(charge.tagOrigem)}/gastos`;
        const all = (await read(base)) || {};

        splits.set(charge.divisaoId, Object.entries(all)
          .flatMap(([monthKey, items]) => Object.entries(items || {}).map(([id, item]) => ({ item, path: `${base}/${monthKey}/${id}` })))
          .filter(({ item }) => item?.origem === 'divisao' && item.divisaoId === charge.divisaoId)
          .sort((a, b) => (Number(a.item.parcelaNum) || 0) - (Number(b.item.parcelaNum) || 0) ||
            String(a.item.date || '').localeCompare(String(b.item.date || '')) || a.path.localeCompare(b.path)));
      }

      return splits.get(charge.divisaoId);
    }

    // Quem pagou sem ter parte na conta não tinha gasto anotado: o que não vai receber passa a ser gasto dele.
    async function addPayerExpenses(charge, cents, items) {
      const split = await read(`${userPath(charge.tagOrigem)}/divisoes/${charge.divisaoId}`);

      // Com parte própria e sem o gasto, foi a pessoa que apagou: ele não volta a aparecer.
      if (!split?.data || (split.gastoIds || []).length) {
        return null;
      }

      const count = Number(split.parcelas) || 1;
      const gross = shareOut(toCents(split.valorTotal), count);
      const wanted = count > 1 && charge.parcelaNum ? [Number(charge.parcelaNum) - 1] : gross.map((_, index) => index);
      const parts = shareByWeight(cents, wanted.map((index) => gross[index]));
      const desc = split.descricao || charge.descricao || 'Divisão';

      wanted.forEach((index, position) => {
        const date = addMonthsIso(split.data, index);
        const path = `${userPath(charge.tagOrigem)}/gastos/${monthKeyFor(date)}/${charge.divisaoId}_p${index + 1}`;
        const item = {
          cat: detectarCategoria(desc) || 'Outros',
          compartilhado: true,
          createdAt: split.criadoEm || at,
          date,
          desc: count > 1 ? `${desc} (${index + 1}/${count}x)` : desc,
          divisaoId: charge.divisaoId,
          origem: 'divisao',
          updatedAt: at,
          user: charge.tagOrigem,
          value: fromCents(parts[position]),
          valorBruto: fromCents(gross[index]),
          viaBot: true,
          // Só existe por causa do que voltou: se a cobrança for refeita, ele sai de novo.
          voltou: true,
          ...(split.meioPagamento ? { meioPagamento: split.meioPagamento } : {}),
          ...(split.cartaoId ? { cartaoId: split.cartaoId } : {}),
          ...(count > 1 ? { parcelaId: charge.divisaoId, parcelaNum: index + 1, parcelaTotal: count } : {}),
        };

        created.set(path, item);
        items.push({ item, path });
      });

      return { cents, created: true };
    }

    // `cents` positivo deixa de ser cobrado do amigo e volta para o gasto de quem pagou. Negativo faz o caminho
    // contrário: passou a ser cobrado e sai do gasto. Cobrança direta não tem gasto para onde ir.
    async function movePayer(charge, cents) {
      if (!charge.divisaoId || !cents || !sides.get(charge.id).sent) {
        return null;
      }

      const own = await payerItems(charge);
      const sameInstallment = own.filter(({ item }) => charge.parcelaNum && Number(item.parcelaNum) === Number(charge.parcelaNum));
      const targets = sameInstallment.length ? sameInstallment : own;

      if (!targets.length) {
        return cents > 0 ? await addPayerExpenses(charge, cents, own) : null;
      }

      // Cada parcela recebe de volta o que os amigos deviam nela (o valor cheio de nenhuma parcela muda) e
      // devolve na proporção do que tem.
      const weights = targets.map(({ item }) => (cents > 0 ? Math.max(toCents(item.valorBruto ?? item.value) - toCents(item.value), 0) : toCents(item.value)));

      shareByWeight(Math.abs(cents), weights).forEach((part, index) => {
        const target = targets[index];
        const value = Math.max(toCents(target.item.value) + (cents > 0 ? part : -part), 0);
        const fields = {
          updatedAt: at,
          value: fromCents(value),
          ...(target.item.valorBruto !== undefined && toCents(target.item.valorBruto) < value ? { valorBruto: fromCents(value) } : {}),
        };

        if (!value && target.item.voltou) {
          remove(target.path);
          own.splice(own.indexOf(target), 1);
        } else {
          edit(target.path, fields);
          target.item = { ...target.item, ...fields };
        }
      });

      return { cents, created: false };
    }

    function remove(path) {
      created.delete(path);
      Object.keys(multipath).filter((key) => key.startsWith(`${path}/`)).forEach((key) => delete multipath[key]);
      multipath[path] = null;
    }

    // Leva a cobrança para outro estado e acerta os dois lados. `returned`: centavos que deixam de ser cobrados.
    async function move(charge, estado, fields = {}, { paymentId = null, returned = 0 } = {}) {
      const next = editCharge(charge, { ...fields, estado, status: legacyStatusFor(estado), updatedAt: at });
      const moved = await movePayer(charge, returned);
      const after = await writeDebtorExpense(next, paymentId);
      const index = charges.findIndex(({ id }) => id === charge.id);

      charges[index] = after;

      return { charge: after, moved };
    }

    return {
      at,
      charges,
      create: (path, value) => created.set(path, value),
      createCharge,
      edit,
      editCharge,
      hasCreditor: (charge) => sides.get(charge.id).sent,
      hasDebtor: (charge) => sides.get(charge.id).received,
      // Tudo o que esta mudança grava, para quem precisa juntar duas mudanças em uma gravação só.
      changes: () => ({ ...multipath, ...Object.fromEntries(created) }),
      move,
      // Todas as cobranças de quem cobrou, como estavam ao abrir: servem para ver o resto da mesma divisão.
      sent,
      async save(extra = {}) {
        const changes = { ...this.changes(), ...extra };

        if (Object.keys(changes).length) {
          await update(ref(db), changes);
        }
      },
    };
  }

  return { expenseDate, monthKeyFor, open };
}

module.exports = { chargeExpenseId, createChargeEntries, receivedPath, sentPath, withFields };
