'use strict';

const { ESTADOS, estadoDe, isOpen, storedEstado } = require('./charge-state');
const { toCents } = require('./finance-utils');
const { userPath } = require('./user-data');

const NUMBER_VALID_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT_NOTICE_MS = 48 * 60 * 60 * 1000;

// O nome da cobrança como aparece nas listas e nos avisos: "Sofá (2/3)".
function chargeTitle(charge) {
  const suffix = Number(charge?.parcelaTotal) > 1 ? ` (${charge.parcelaNum}/${charge.parcelaTotal})` : '';

  return `${charge?.descricao || 'Cobrança'}${suffix}`;
}

// As parcelas de uma divisão nascem no mesmo instante e só o fim do código muda (…_1, …_2, …_10).
// Comparar os números como números mantém a 2/12 antes da 10/12.
function byCreation(a, b) {
  return String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
    String(a.id || '').localeCompare(String(b.id || ''), 'en', { numeric: true });
}

// A lista numerada que a pessoa vê em "cobranças": primeiro o que ela paga, depois o que recebe e,
// por último, o que ainda espera a fatura fechar. Os comandos usam esse mesmo número.
function numberOpen({ received = [], sent = [] }, day) {
  const entries = [
    ...[...received].sort(byCreation).filter((charge) => isOpen(charge, day)).map((charge) => ({ charge, role: 'devedor' })),
    ...[...sent].sort(byCreation).filter((charge) => isOpen(charge, day)).map((charge) => ({ charge, role: 'credor' })),
  ].map((entry) => ({ ...entry, estado: estadoDe(entry.charge, day) }));
  const isWaiting = ({ estado }) => estado === ESTADOS.AGUARDANDO_FECHAMENTO;

  return [
    ...entries.filter((entry) => !isWaiting(entry) && entry.role === 'devedor'),
    ...entries.filter((entry) => !isWaiting(entry) && entry.role === 'credor'),
    ...entries.filter(isWaiting),
  ].map((entry, index) => ({ ...entry, index: index + 1 }));
}

// As cobranças de um nó do banco, com o código de cada uma.
function chargesIn(node) {
  return Object.entries(node || {})
    .filter(([, charge]) => charge && typeof charge === 'object')
    .map(([id, charge]) => ({ ...charge, id: charge.id || id }));
}

// Cada pagamento que quem cobrou confirmou. A cobrança antiga, paga de uma vez, só guarda quando foi paga.
function confirmedPayments(charge) {
  const payments = Object.values(charge?.pagamentos || {}).filter((payment) => payment?.confirmadoEm);

  if (payments.length) {
    return payments.map(({ confirmadoEm, valor }) => ({ cents: toCents(valor), em: confirmadoEm }));
  }

  return storedEstado(charge) === ESTADOS.PAGA && charge.paidAt ? [{ cents: toCents(charge.valorCobrado), em: charge.paidAt }] : [];
}

// Reparte centavos em partes iguais sem perder nenhum: as primeiras ficam com o que sobra (como nas parcelas).
function shareOut(cents, count) {
  const base = Math.floor(cents / count);

  return Array.from({ length: count }, (_, index) => base + (index < cents - base * count ? 1 : 0));
}

// Reparte centavos na proporção dos pesos, também sem perder nenhum. Sem peso nenhum, em partes iguais.
function shareByWeight(cents, weights) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let [given, seen] = [0, 0];

  if (total <= 0) {
    return shareOut(cents, weights.length);
  }

  return weights.map((weight) => {
    seen += weight;

    const part = Math.round((cents * seen) / total) - given;

    given += part;

    return part;
  });
}

// Reparte a parte de cada pessoa entre as parcelas da compra. Cada linha soma a parte da pessoa, e cada parcela
// soma o valor que vem na fatura. A primeira pessoa é quem pagou: os centavos que sobram ficam com ela, e as
// parcelas de cada amigo são iguais, com a diferença nas primeiras.
function shareInInstallments(people, count) {
  const [payer, ...others] = people;
  const bills = shareOut(people.reduce((sum, cents) => sum + cents, 0), count);
  const friends = others.map((cents) => shareOut(cents, count));
  const own = bills.map((cents, index) => cents - friends.reduce((sum, row) => sum + row[index], 0));

  if (own.every((cents) => cents >= (payer >= count ? 1 : 0))) {
    return [own, ...friends];
  }

  // Sem folga na parte de quem pagou, a diferença anda entre os amigos. Valores pequenos demais para isso são
  // repartidos pessoa por pessoa.
  const parts = people.map(() => []);
  let [billed, before] = [0, people.map(() => 0)];

  bills.forEach((installment) => {
    billed += installment;

    const until = shareByWeight(billed, people);

    until.forEach((cents, index) => parts[index].push(cents - before[index]));
    before = until;
  });

  return parts.map((row, index) => (parts.every((other) => other.every((cents) => cents >= 0)) && row.every((cents) => cents > 0 || !people[index])
    ? row : shareOut(people[index], count)));
}

// O número de uma cobrança é a posição dela na lista, e a lista anda quando uma cobrança fecha. O número que um
// aviso mostrou continua valendo para a cobrança daquele aviso, até a pessoa ver a lista de novo.
function createChargeNumbers({ db, firebaseOps, now, today }) {
  const { get, ref, update } = firebaseOps;
  const notesPath = (tag) => `${userPath(tag)}/avisosCobranca`;
  const read = async (path) => (await get(ref(db, path))).val();
  const age = ({ em }) => now().getTime() - Date.parse(em);

  async function list(tag) {
    const [sent, received] = await Promise.all([read(`${userPath(tag)}/cobrancasEnviadas`), read(`${userPath(tag)}/cobrancasRecebidas`)]);

    return {
      received: chargesIn(received).filter((charge) => charge.tagDestino === undefined || charge.tagDestino === tag).sort(byCreation),
      sent: chargesIn(sent).filter((charge) => charge.tagOrigem === undefined || charge.tagOrigem === tag).sort(byCreation),
    };
  }

  async function numbered(tag) {
    return numberOpen(await list(tag), today());
  }

  async function notes(tag) {
    return Object.entries((await read(notesPath(tag))) || {})
      .filter(([, note]) => note?.id && age(note) <= NUMBER_VALID_MS)
      .map(([index, note]) => ({ ...note, index: Number(index) }));
  }

  // O número citado em um aviso fica guardado com a cobrança que ele indicava.
  async function quote(tag, chargeId) {
    const index = (await numbered(tag)).find(({ charge }) => charge.id === chargeId)?.index || null;

    if (index) {
      await update(ref(db), { [`${notesPath(tag)}/${index}`]: { em: now().toISOString(), id: chargeId } });
    }

    return index;
  }

  // A pessoa viu a lista: os números voltam a ser os de agora. Sem nada guardado, a consulta não grava nada.
  async function forget(tag) {
    if (await read(notesPath(tag))) {
      await update(ref(db), { [notesPath(tag)]: null });
    }
  }

  // A cobrança ainda aberta que o último aviso com esse número indicava.
  async function noted(tag, index, entries = null) {
    const note = (await notes(tag)).find((item) => item.index === index);

    return (note && (entries || await numbered(tag)).find(({ charge }) => charge.id === note.id)) || null;
  }

  // O que a pessoa quer dizer com o número: a cobrança do aviso, se continua aberta; senão, a posição de agora.
  async function find(tag, index, entries = null) {
    const open = entries || await numbered(tag);

    return (await noted(tag, index, open)) || open.find((entry) => entry.index === index) || null;
  }

  // O aviso mais recente dos últimos dois dias: é dele que a pessoa fala quando responde só "paguei".
  async function latest(tag) {
    return (await notes(tag)).filter((note) => age(note) <= RECENT_NOTICE_MS).sort((a, b) => b.em.localeCompare(a.em))[0] || null;
  }

  return {
    find,
    forget,
    latest,
    list,
    noted,
    numbered,
    quote,
  };
}

module.exports = {
  byCreation,
  chargeTitle,
  chargesIn,
  confirmedPayments,
  createChargeNumbers,
  numberOpen,
  shareByWeight,
  shareInInstallments,
  shareOut,
};
