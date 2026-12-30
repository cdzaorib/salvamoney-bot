'use strict';

const { requestIdOf, sum } = require('../social/charge-ledger');
const { itemLine, sectionTitle } = require('../social/charge-texts');
const { SECTIONS, isContested, isInformed, isUnrecognized, openItems, paymentIdOf, viewRequest } = require('../social/charge-view');
const { subjectWords } = require('./charge-commands');
const { isPayable, saldoCents, wasAccepted } = require('./charge-state');
const { firstName, normalizedCommand } = require('./finance-utils');
const { normalizeNickname, tokenize } = require('./friend-matcher');
const { sessionTag, userPath } = require('./user-data');

// O quadro das contas com os amigos: o que está em aberto, a lista numerada que a pessoa vê e de qual conta ela
// está falando quando diz um número, um nome ou "a do almoço".
//
//   usuarios/{tag}/ultimaLista   { em, itens: [código, ...] }
//
// O número vale para a última lista mostrada: se uma conta fecha no meio do caminho, "cobrança 3" continua sendo a
// mesma. O código é o da cobrança, o do pedido (várias parcelas) ou, para o que não é uma cobrança, o assunto e o
// código dele: `amizade:{pessoa}`, `divisao:{código}`, `compensacao:{código}`, `prazo:{pedido}`, `recorrente:{código}`.
const LIST_VALID_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LINES = 30;
const OTHER_SUBJECT = /^(amizade|compensacao|divisao|prazo|recorrente):/;

function refOf({ charges }) {
  return charges.length === 1 ? charges[0].id
    : new Set(charges.map(requestIdOf)).size === 1 ? requestIdOf(charges[0]) : paymentIdOf(charges[0]);
}

const isAt = (ref) => (charge) => charge.id === ref || requestIdOf(charge) === ref || charge.pagamentoInformado?.id === ref;

// O que dá para fazer com cada linha, pela situação dela. `day` separa o que já dá para pagar.
const isMine = ({ kind }) => kind === 'acerto' || kind === 'cobranca';
const canPay = ({ charges, day }) => charges.some((charge) => isPayable(charge, day));
const FITS = {
  aceitar: ({ charges, kind }) => kind === 'cobranca' || (kind === 'acerto' && charges.some(isContested)),
  cancelar: ({ kind }) => ['contestacao', 'pagamento', 'receber'].includes(kind),
  concordar: ({ kind }) => kind === 'contestacao',
  contestar: (entry) => isMine(entry) && !entry.charges.every(isUnrecognized) && !entry.charges.some(isInformed),
  detalhes: () => true,
  lembrar: ({ kind }) => kind === 'receber',
  manter: ({ kind }) => kind === 'contestacao',
  nao_recebi: ({ kind }) => kind === 'pagamento',
  paguei: (entry) => isMine(entry) && canPay(entry),
  parcelar: ({ kind }) => ['acerto', 'cobranca', 'receber'].includes(kind),
  prometer: (entry) => isMine(entry) && canPay(entry),
  propor: ({ kind }) => ['contestacao', 'receber', 'recusa'].includes(kind),
  recebi: (entry) => entry.kind === 'pagamento' || (entry.kind === 'receber' && canPay(entry)),
  recusar: ({ charges, kind }) => kind === 'cobranca' || (kind === 'acerto' && charges.some(isContested) && !charges.some(wasAccepted)),
  silenciar: isMine,
};
// De que lado a pessoa precisa estar para cada ação.
const DEBTOR = new Set(['aceitar', 'contestar', 'paguei', 'prometer', 'recusar', 'silenciar']);
const ANY_SIDE = new Set(['detalhes', 'parcelar']);
const sideOf = (action) => (ANY_SIDE.has(action) ? null : DEBTOR.has(action) ? 'devedor' : 'credor');

function createChargeBoard({ charges, db, firebaseOps, nicknamesOf, now, numbers, todayIso, userData }) {
  const { ref, update } = firebaseOps;

  // Tudo o que está em aberto agora, com o nome de cada pessoa como quem está falando a conhece.
  async function load(session) {
    const tag = sessionTag(session);
    const [lists, names] = await Promise.all([charges.listOf(tag), nicknamesOf(tag)]);
    const day = todayIso();
    const world = { day, lists, me: { phone: session.phone, tag }, names, tag };

    world.entries = openItems(lists, { day, nowMs: now().getTime() }).map((item) => entryOf(world, item));

    return world;
  }

  function entryOf(world, item) {
    const view = viewRequest(item.charges, world.tag, world.day);

    return { ...item, day: world.day, ref: refOf(item), view, who: world.names.get(view.other) || firstName(view.otherName) || 'Alguém' };
  }

  const fitting = (entries, action) => entries.filter((entry) => FITS[action](entry));
  const balance = (entries) => sum(entries.flatMap((entry) => entry.charges.filter((charge) => isPayable(charge, entry.day))), saldoCents);

  // ─── A LISTA NUMERADA ─────────────────────────────────────
  async function remember(world, refs) {
    const saved = await userData.readChild(world.tag, 'ultimaLista');
    const same = saved && JSON.stringify(Object.values(saved.itens || {})) === JSON.stringify(refs) && now().getTime() - Date.parse(saved.em) < LIST_VALID_MS / 7;

    // Quem vê a lista passa a usar os números dela, não os de um aviso antigo.
    await numbers.forget(world.tag);

    if (!same) {
      await update(ref(db), { [`${userPath(world.tag)}/ultimaLista`]: { em: now().toISOString(), itens: refs } });
    }
  }

  // As linhas por seção. `groups` são os outros assuntos que esperam a pessoa (convites, propostas), que vêm na frente.
  async function show(world, entries, { groups = [] } = {}) {
    const ordered = SECTIONS.flatMap((section) => entries.filter((entry) => entry.section === section));
    const shown = ordered.slice(0, MAX_LINES);
    const lines = [];
    const refs = [];
    const add = (code, line) => {
      refs.push(code);
      lines.push(`${refs.length}. ${line}`);
    };

    groups.forEach(({ heading, items }) => {
      lines.push(...(lines.length ? [''] : []), heading);
      items.forEach(({ line, ref }) => add(ref, line));
    });

    SECTIONS.forEach((section) => {
      const items = shown.filter((entry) => entry.section === section);

      if (items.length) {
        lines.push(...(lines.length ? [''] : []), sectionTitle(section, ordered.filter((entry) => entry.section === section)));
        items.forEach((entry) => add(entry.ref, itemLine(entry, entry.view, entry.who)));
      }
    });

    if (ordered.length > shown.length) {
      lines.push('', `E mais ${ordered.length - shown.length}. Para ver por pessoa: *cobranças com ${shown[0].who}*`);
    }

    await remember(world, refs);

    return lines.join('\n');
  }

  // As opções de uma pergunta ("Qual delas?"), com a mesma numeração valendo para os comandos com número.
  async function numbered(world, entries) {
    await remember(world, entries.map((entry) => entry.ref));

    return entries.map((entry, index) => `${index + 1}. ${itemLine(entry, entry.view, entry.who)}`);
  }

  // ─── DE QUAL CONTA A PESSOA FALA ──────────────────────────
  // O número da última lista. `guess` diz que não havia lista recente, e o número é só a posição de agora.
  async function byNumber(world, number) {
    const [saved, note] = await Promise.all([userData.readChild(world.tag, 'ultimaLista'), numbers.noted(world.tag, number)]);
    const isValid = saved && now().getTime() - Date.parse(saved.em) <= LIST_VALID_MS;

    if (note && !isValid) {
      return { entries: byRef(world, note.charge.id) };
    }

    if (!isValid) {
      return { entries: [world.entries[number - 1]].filter(Boolean), guess: true };
    }

    const code = Object.values(saved.itens || {})[number - 1];

    if (!code) {
      return { entries: [] };
    }

    // Um convite, uma proposta ou uma divisão inteira: quem mostra é outra parte.
    const [, other] = code.match(OTHER_SUBJECT) || [];

    if (other) {
      return { entries: [], other: { id: code.slice(other.length + 1), kind: other } };
    }

    const entries = byRef(world, code);

    return { closed: entries.length ? null : closed(world, code), entries };
  }

  const byRef = (world, code) => world.entries.filter((entry) => entry.charges.some(isAt(code)));

  // Uma conta que já saiu da lista, para dizer o que aconteceu com ela.
  function closed(world, code) {
    const found = [world.lists.received, world.lists.sent].map((list) => list.filter(isAt(code))).find((list) => list.length);

    return found ? entryOf(world, { charges: found, id: code, kind: null, section: null }) : null;
  }

  // As pessoas com quem há alguma conta, em aberto ou não, e os amigos. Quem saiu da lista de amigos continua aqui.
  function people(world) {
    const all = new Map([...world.names].map(([tag, apelido]) => [tag, new Set([normalizeNickname(apelido)])]));

    [...world.lists.received.map((charge) => [charge.tagOrigem, charge.nomeOrigem]), ...world.lists.sent.map((charge) => [charge.tagDestino, charge.nomeDestino])]
      .forEach(([tag, name]) => all.set(tag, new Set([...(all.get(tag) || []), normalizeNickname(firstName(name))])));

    return all;
  }

  // "Carlos", "o Carlos", "o Carlos do almoço". O apelido vale antes do nome: dois Carlos têm apelidos diferentes.
  function findPeople(world, name) {
    const wanted = normalizeNickname(name).replace(/^(?:[oa]|pr[oa]|para|para [oa]) /, '');
    const known = [...people(world)];
    const byNickname = [...world.names].filter(([, apelido]) => normalizeNickname(apelido) === wanted).map(([tag]) => tag);
    const exact = byNickname.length ? byNickname : known.filter(([, names]) => names.has(wanted)).map(([tag]) => tag);

    if (exact.length) {
      return { about: '', tags: exact };
    }

    // "A Bia e o Carlos": vale quando cada nome é de alguém conhecido.
    const names = wanted.split(/ e (?:[oa] )?/);
    const each = names.length > 1 ? names.map((one) => findPeople(world, one).tags) : [];

    if (each.length && each.every((tags) => tags.length === 1)) {
      return { about: '', tags: [...new Set(each.flat())] };
    }

    const [, short, about] = wanted.match(/^(.+?) (?:d[oae]s?|n[oa]s?|pel[oa]s?) (.+)$/) || [];

    return short ? { about, tags: known.filter(([tag, names]) => names.has(short) || normalizeNickname(world.names.get(tag)) === short).map(([tag]) => tag) } : { about: '', tags: [] };
  }

  // "Cancelar a cobrança do almoço": procura no nome da conta e no de quem está do outro lado.
  function isAbout(entry, about) {
    const wanted = normalizedCommand(about).replace(/^(?:(?:d[oa]s?|de|com|para|pra|pro|[oa])\s+)+/, '');

    return Boolean(wanted) && normalizedCommand(`${entry.view.title} ${entry.who}`).includes(wanted);
  }

  // "O cinema pra Bia", "o almoço da Ana": as contas que explicam todas as palavras da frase, pelo nome delas ou da
  // pessoa. Uma palavra sobrando ("a luz da Ana") é outro assunto. `named` diz se a pessoa foi citada, e `bare`, se a
  // frase não citou nem a conta nem a pessoa ("minha parte").
  function explaining(world, entries, text) {
    const words = subjectWords(text);
    const known = people(world);
    const found = entries.map((entry) => {
      const names = new Set([...(known.get(entry.view.other) || [])].flatMap(tokenize));
      const title = new Set(tokenize(entry.view.title));

      return { entry, fits: words.every((word) => names.has(word) || title.has(word)), named: words.some((word) => names.has(word)) };
    }).filter(({ fits }) => fits);
    const byName = found.filter(({ named }) => named);

    return { bare: !words.length, entries: (byName.length ? byName : found).map(({ entry }) => entry), named: byName.length > 0 };
  }

  // "O mercado", "o mercado do Carlos": pelo nome da conta ou de quem está do outro lado, ou pelos dois na mesma frase.
  function matching(world, entries, about) {
    const named = entries.filter((entry) => isAbout(entry, about));

    return named.length || !subjectWords(about).length ? named : explaining(world, entries, about).entries;
  }

  // Só pelo nome da conta: "aceitar mercado". O nome da pessoa não basta ("aceitar Carlos" pode ser um convite de amizade).
  function titled(entries, about) {
    const words = subjectWords(about);

    return words.length ? entries.filter(({ view }) => words.every((word) => tokenize(view.title).includes(word))) : [];
  }

  return { balance, byNumber, byRef, closed, entryOf, explaining, findPeople, fitting, isAbout, load, matching, numbered, remember, show, titled };
}

module.exports = { createChargeBoard, refOf, sideOf };
