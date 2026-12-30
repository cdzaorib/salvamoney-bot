'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { freeBalance } = require('../src/bot/free-balance');
const { parseObligationCommand } = require('../src/bot/obligation-service');
const { ALL_FEATURES, USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;

function sentCharges(harness, user = ana) {
  return Object.values(harness.userValue(user, 'cobrancasEnviadas') || {});
}

function receivedCharges(harness, user = carlos) {
  return Object.values(harness.userValue(user, 'cobrancasRecebidas') || {});
}

const userNode = (harness, user) => harness.firebase.data.grupos.SALVAMONEY.usuarios[user.tag];

// O Carlos e a Bia também são amigos: os dois podem cobrar um do outro.
function everyoneFriends() {
  const seed = friendsSeed();
  const users = seed.grupos.SALVAMONEY.usuarios;

  users[carlos.tag].amigos[bia.tag] = { apelido: 'Bia', estado: 'ativa' };
  users[bia.tag].amigos[carlos.tag] = { apelido: 'Carlos', estado: 'ativa' };

  return seed;
}

async function split(harness, text = 'dividir 150 do almoço no pix com Carlos', payer = ana) {
  await harness.say(payer, text);
  await harness.say(payer, 'sim');
  harness.takeSent();
  // Cada cobrança nasce em um minuto diferente, como na vida real: a ordem da lista não depende de sorte.
  harness.clock.now = new Date(harness.clock.now.getTime() + 60000);
}

// O andamento nas duas cópias: quem cobrou e quem deve precisam ver a mesma coisa.
function states(harness, creditor = ana, debtor = carlos) {
  return [...sentCharges(harness, creditor), ...receivedCharges(harness, debtor)].map(({ estado, status }) => `${estado}/${status}`);
}

// ─── COMANDOS CURTOS ──────────────────────────────────────
test('comandos curtos: o leitor entende as formas sem a palavra "cobrança" e sem o número', () => {
  assert.deepEqual(parseObligationCommand('aceitar 1'), { action: 'accept', index: 1 });
  assert.deepEqual(parseObligationCommand('Aceitar cobrança'), { action: 'accept', index: null });
  assert.deepEqual(parseObligationCommand('recusar 2 motivo: não fui'), { action: 'refuse', index: 2, reason: 'não fui' });
  assert.deepEqual(parseObligationCommand('recusar a cobrança'), { action: 'refuse', index: null, reason: '' });
  assert.deepEqual(parseObligationCommand('apagar cobrança 1'), { about: '', action: 'cancel', index: 1 });
  assert.deepEqual(parseObligationCommand('excluir a cobrança 3'), { about: '', action: 'cancel', index: 3 });
  assert.deepEqual(parseObligationCommand('cancelar cobrança do almoço'), { about: 'do almoco', action: 'cancel', index: null });
  assert.deepEqual(parseObligationCommand('cancelar cobrança'), { about: '', action: 'cancel', index: null });
  assert.equal(parseObligationCommand('recebi o pagamento da cobrança 1').action, 'confirm_receipt');
  assert.equal(parseObligationCommand('recebi o pagamento da cobrança 1').index, 1);
  assert.equal(parseObligationCommand('recebi o pagamento do Carlos').name, 'carlos');

  // Frases de outros assuntos continuam com quem cuida delas.
  ['aceitar ia', 'aceitar amigo 1111', 'recusar convite', 'apagar último', 'apagar almoço', 'excluir 1'].forEach((text) =>
    assert.equal(parseObligationCommand(text), null, text));
});

test('comandos curtos: "aceitar 1" e "recusar 1" mudam a cobrança nas duas cópias', async () => {
  const accepting = createHarness();

  await split(accepting);
  assert.match(await accepting.say(carlos, 'aceitar 1'), /Cobrança aceita ✅/);
  assert.deepEqual(states(accepting), ['aceita/aceita', 'aceita/aceita']);
  assert.match(await accepting.say(ana, 'cobranças'), /A receber \(R\$ 75,00\)\*\n1\. Carlos: Almoço, R\$ 75,00/);

  const refusing = createHarness();

  await split(refusing);
  assert.match(await refusing.say(carlos, 'recusar 1'), /recusada/);
  assert.deepEqual(states(refusing), ['recusada/recusada', 'recusada/recusada']);
  assert.match(await refusing.say(carlos, 'cobranças'), /não tem cobranças em aberto/);
  // Quem cobrou ainda decide o que fazer com a parte recusada.
  assert.match(await refusing.say(ana, 'cobranças'), /Carlos não reconheceu Almoço \(R\$ 75,00\)/);
});

test('comandos curtos: sem o número, uma cobrança só é respondida e várias viram uma lista numerada', async () => {
  const harness = createHarness({ seed: everyoneFriends() });

  assert.match(await harness.say(carlos, 'aceitar cobrança'), /Não encontrei/);
  await split(harness);
  assert.match(await harness.say(carlos, 'aceitar cobrança'), /Cobrança aceita ✅/);
  assert.equal(receivedCharges(harness)[0].estado, 'aceita');

  await split(harness, 'dividir 60 do cinema no pix com Carlos', bia);
  await split(harness, 'dividir 40 do uber no pix com Carlos');

  const choose = await harness.say(carlos, 'recusar cobrança');

  assert.match(choose, /Qual delas\?\n\n1\. Cinema: R\$ 30,00 para Bia\n2\. Uber: R\$ 20,00 para Ana$/);
  assert.doesNotMatch(choose, /Almoço/, 'a cobrança já aceita não espera resposta');
  assert.deepEqual(receivedCharges(harness).map(({ estado }) => estado).sort(), ['aceita', 'aguardando_aceite', 'aguardando_aceite']);
  assert.match(await harness.say(carlos, '1'), /recusada: \*Cinema\*/);
  assert.equal(sentCharges(harness, bia)[0].estado, 'recusada');

  // O número também vale dito por extenso, para a lista que a pessoa acabou de ver.
  await split(harness, 'dividir 60 do cinema no pix com Carlos', bia);
  assert.match(await harness.say(carlos, 'recusar cobrança'), /1\. Uber[^]*2\. Cinema/);
  assert.match(await harness.say(carlos, 'recusar cobrança 2'), /recusada: \*Cinema\*/);
  assert.deepEqual(sentCharges(harness).map(({ descricao, estado }) => `${descricao} ${estado}`), ['Almoço aceita', 'Uber aguardando_aceite']);
});

test('comandos curtos: "apagar", "excluir" e "cancelar cobrança <nome>" pedem confirmação e cancelam de verdade', async () => {
  for (const text of ['apagar cobrança 1', 'excluir cobrança 1', 'cancelar cobrança almoço', 'cancelar cobrança do Carlos', 'cancelar cobrança']) {
    const harness = createHarness();

    await split(harness);
    assert.match(await harness.say(ana, text), /Cancelar a cobrança \*Almoço\* — de Carlos \(saldo R\$ 75,00\)\?[^]*Responda SIM/, text);
    assert.deepEqual(states(harness), ['aguardando_aceite/pendente', 'aguardando_aceite/pendente'], text);
    assert.match(await harness.say(ana, 'sim'), /Cobrança cancelada/, text);
    assert.deepEqual(states(harness), ['cancelada/cancelada', 'cancelada/cancelada'], text);
    assert.match(await harness.say(carlos, 'cobranças'), /não tem cobranças em aberto/, text);
  }
});

test('comandos curtos: cancelar sem dizer qual, com mais de uma cobrança enviada, mostra uma lista numerada', async () => {
  const harness = createHarness();

  await split(harness);
  await split(harness, 'dividir 60 do cinema no pix com Bia');

  const choose = await harness.say(ana, 'cancelar cobrança');

  assert.match(choose, /Qual delas\?\n\n1\. Carlos ainda não respondeu: Almoço, R\$ 75,00\n2\. Bia ainda não respondeu: Cinema, R\$ 30,00$/);
  assert.match(await harness.say(ana, '2'), /Cancelar a cobrança \*Cinema\* — de Bia[^]*Responda SIM/);
  assert.match(await harness.say(ana, 'não'), /./);
  assert.match(await harness.say(ana, 'cancelar cobrança da Bia'), /Cancelar a cobrança \*Cinema\* — de Bia/);
  assert.match(await harness.say(ana, 'não'), /./);
  assert.match(await harness.say(ana, 'cancelar cobrança do mercado'), /Não encontrei essa cobrança entre as que você enviou/);
  assert.deepEqual(sentCharges(harness).map(({ estado }) => estado), ['aguardando_aceite', 'aguardando_aceite']);
});

test('comandos curtos: quem recebeu a cobrança não cancela, e fica sabendo como recusar', async () => {
  const harness = createHarness();

  await split(harness);

  const reply = await harness.say(carlos, 'apagar cobrança 1');

  assert.match(reply, /^Só Ana pode cancelar essa cobrança\./);
  assert.match(reply, /recusar cobrança 1/);
  assert.match(reply, /contestar cobrança 1/);
  assert.deepEqual(states(harness), ['aguardando_aceite/pendente', 'aguardando_aceite/pendente']);
});

test('comandos curtos: "recebi o pagamento da cobrança 1" passa pela confirmação e quita a cobrança', async () => {
  const harness = createHarness();

  await split(harness);
  await harness.say(carlos, 'aceitar cobrança 1');
  assert.match(await harness.say(ana, 'recebi o pagamento da cobrança 1'), /Confirmar recebimento de R\$ 75,00 de Carlos\?/);
  assert.deepEqual(states(harness), ['aceita/aceita', 'aceita/aceita']);
  assert.match(await harness.say(ana, 'sim'), /quitada/);
  assert.deepEqual(states(harness), ['paga/paga', 'paga/paga']);
  assert.equal(sentCharges(harness)[0].valorPago, 75);
  assert.match(await harness.say(ana, 'balanço'), /Valores a receber: R\$ 0,00 \(0\)/);
});

// ─── FLUXO ANTIGO ─────────────────────────────────────────
// Com os recursos novos desligados, quem responde é o serviço antigo de cobranças.
async function withoutNewFlow(prepare = split) {
  const harness = createHarness();

  await prepare(harness);

  const legacy = createHarness({ features: {}, seed: JSON.parse(JSON.stringify(harness.firebase.data)) });
  let count = 0;

  // A cópia do banco traz as mensagens que já foram registradas: as novas precisam de outro código.
  return { ...legacy, say: async (user, text) => await legacy.say(user, text, { messageId: `antigo-${count += 1}` }) };
}

test('fluxo antigo: cobrança criada no fluxo novo é aceita, recusada e cancelada sem ficar com o status sozinho', async () => {
  const accepting = await withoutNewFlow();

  assert.match(await accepting.say(carlos, 'aceitar cobrança 1'), /Cobrança aceita ✅ \*Almoço\* — para Ana, R\$ 75,00/);
  assert.deepEqual(states(accepting), ['aceita/aceita', 'aceita/aceita']);
  assert.equal(accepting.takeSent()[0].phone, ana.phone);

  const refusing = await withoutNewFlow();

  assert.match(await refusing.say(carlos, 'recusar cobrança 1'), /recusada/);
  assert.deepEqual(states(refusing), ['recusada/recusada', 'recusada/recusada']);

  const cancelling = await withoutNewFlow();

  assert.match(await cancelling.say(ana, 'cancelar cobrança 1'), /Cobrança cancelada/);
  assert.deepEqual(states(cancelling), ['cancelada/cancelada', 'cancelada/cancelada']);
  assert.equal(cancelling.takeSent()[0].phone, carlos.phone);
});

test('fluxo antigo: "paguei" só informa o pagamento, e a cobrança fecha quando quem cobrou confirma', async () => {
  const harness = await withoutNewFlow();

  assert.match(await harness.say(carlos, 'paguei cobrança 1'), /informado/);
  assert.deepEqual(states(harness), ['pagamento_informado/aceita', 'pagamento_informado/aceita']);
  assert.equal(sentCharges(harness)[0].valorPago, 0);
  assert.match(await harness.say(ana, 'recebi cobrança 1'), /quitada/);
  assert.deepEqual(states(harness), ['paga/paga', 'paga/paga']);
  assert.equal(sentCharges(harness)[0].valorPago, 75);
  assert.match(await harness.say(ana, 'recebi cobrança 1'), /já está quitada: \*Almoço\*/);
});

test('fluxo antigo: cobrança antiga, sem o andamento novo, continua como era', async () => {
  const old = {
    createdAt: '2026-09-01T10:00:00.000Z', descricao: 'Almoço antigo', id: 'cob_antiga', nomeDestino: 'Carlos Lima', nomeOrigem: 'Ana Souza',
    phoneDestino: carlos.phone, phoneOrigem: ana.phone, status: 'pendente', tagDestino: carlos.tag, tagOrigem: ana.tag, valorCobrado: 40, valorTotal: 80,
  };
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[ana.tag].cobrancasEnviadas = { cob_antiga: old };
  seed.grupos.SALVAMONEY.usuarios[carlos.tag].cobrancasRecebidas = { cob_antiga: old };

  const harness = createHarness({ features: {}, seed });

  assert.match(await harness.say(carlos, 'aceitar cobrança 1'), /Você aceitou a cobrança de R\$ 40,00/);
  assert.deepEqual(states(harness), ['undefined/aceita', 'undefined/aceita']);
  assert.match(await harness.say(carlos, 'paguei cobrança 1'), /Cobrança marcada como paga ✅/);
  assert.deepEqual(states(harness), ['undefined/paga', 'undefined/paga']);
});

// ─── AS OPÇÕES DO AVISO ───────────────────────────────────
// O Carlos deve o almoço (Ana), o cinema (Bia) e o uber (Ana), e já aceitou os três.
async function threeCharges() {
  const harness = createHarness({ seed: everyoneFriends() });

  for (const [text, payer] of [['dividir 150 do almoço no pix com Carlos', ana], ['dividir 60 do cinema no pix com Carlos', bia], ['dividir 40 do uber no pix com Carlos', ana]]) {
    await split(harness, text, payer);
    await harness.say(carlos, 'aceito');
  }

  harness.takeSent();

  return harness;
}

const stateOf = (harness, user, name) => receivedCharges(harness, user).find(({ descricao }) => descricao === name).estado;

test('opções do aviso: a resposta ao lembrete vale para a cobrança dele, mesmo com outras na lista', async () => {
  const harness = await threeCharges();

  assert.match(await harness.say(bia, 'cobrar novamente Carlos'), /Lembrete enviado ✅ \*Cinema\* — de Carlos/);
  assert.match(harness.takeSent()[0].message, /\*Bia\* pediu para lembrar:\n• Cinema: R\$ 30,00\n\n1\. Já paguei/);
  assert.match(await harness.say(carlos, '1'), /^Pagamento de R\$ 30,00 informado ✅ \*Cinema\* — para Bia\.\nAvisei quem recebe\./);

  const notices = harness.takeSent();

  assert.deepEqual(notices.map(({ phone }) => phone), [bia.phone]);
  assert.match(notices[0].message, /\*Carlos\* disse que pagou \*R\$ 30,00\* de \*Cinema\*/);
  assert.equal(stateOf(harness, carlos, 'Cinema'), 'pagamento_informado');
  assert.equal(stateOf(harness, carlos, 'Uber'), 'aceita');
});

test('opções do aviso: com uma lista aberta, o aviso chega com as respostas em palavras e o número continua sendo da lista', async () => {
  const harness = await threeCharges();

  assert.match(await harness.say(carlos, 'cobranças'), /1\. Ana: Almoço[^]*2\. Bia: Cinema[^]*3\. Ana: Uber/);
  await harness.say(bia, 'cobrar novamente Carlos');

  const { message } = harness.takeSent()[0];

  assert.match(message, /• Já paguei: \*já paguei\*/);
  assert.doesNotMatch(message, /1\. /);
  // O 3 é o uber da lista. O cinema do lembrete não muda.
  assert.match(await harness.say(carlos, '3'), /\*Uber\* — para Ana[^]*Sua parte: R\$ 20,00[^]*O que você quer fazer\?/);
  assert.equal(stateOf(harness, carlos, 'Cinema'), 'aceita');
});

test('opções do aviso: o número de uma cobrança é o da última lista vista', async () => {
  const harness = await threeCharges();

  await harness.say(carlos, 'cobranças');
  assert.match(await harness.say(carlos, 'paguei cobrança 1'), /informado ✅ \*Almoço\*/);
  await harness.say(ana, 'recebi');
  // O almoço saiu da lista, mas quem ainda olha para a lista antiga continua falando do cinema no 2.
  assert.match(await harness.say(carlos, 'paguei cobrança 2'), /informado ✅ \*Cinema\* — para Bia/);

  const again = await threeCharges();

  await again.say(carlos, 'cobranças');
  await again.say(carlos, 'paguei cobrança 1');
  await again.say(ana, 'recebi');
  assert.match(await again.say(carlos, 'cobranças'), /1\. Bia: Cinema[^]*2\. Ana: Uber/);
  assert.match(await again.say(carlos, 'paguei cobrança 2'), /informado ✅ \*Uber\* — para Ana/);
});

test('opções do aviso: o número que um aviso antigo mostrou continua valendo por 7 dias', async () => {
  // Os avisos de antes citavam "paguei cobrança 2". Esse número ficou guardado com a cobrança que ele indicava.
  const withOldNotice = async (daysAgo) => {
    const harness = await threeCharges();
    const cinema = sentCharges(harness, bia)[0];

    userNode(harness, carlos).avisosCobranca = { 2: { em: new Date(harness.clock.now.getTime() - daysAgo * 86400000).toISOString(), id: cinema.id } };
    await harness.say(carlos, 'paguei cobrança do almoço');
    await harness.say(ana, 'recebi');

    return harness;
  };

  assert.match(await (await withOldNotice(1)).say(carlos, 'paguei cobrança 2'), /informado ✅ \*Cinema\* — para Bia/);
  // Sem aviso nem lista recentes, o número pode ser de qualquer uma: o bot pergunta em vez de adivinhar.
  assert.match(await (await withOldNotice(8)).say(carlos, 'paguei cobrança 2'), /Qual delas\?\n\n1\. Bia: Cinema, R\$ 30,00\n2\. Ana: Uber, R\$ 20,00/);
});

test('confirmações dizem qual é a cobrança e com quem ela é', async () => {
  const harness = createHarness();
  const says = async (user, text, expected) => assert.match(await harness.say(user, text), expected, text);

  await split(harness);
  await says(carlos, 'aceitar cobrança 1', /^Cobrança aceita ✅ \*Almoço\* — para Ana, R\$ 75,00\.$/);
  await says(carlos, 'silenciar lembretes cobrança 1', /^Lembretes silenciados 🔕 \*Almoço\* — para Ana\./);
  await says(carlos, 'reativar lembretes cobrança 1', /^Lembretes reativados 🔔 \*Almoço\* — para Ana\.$/);
  await says(carlos, 'paguei 20 da cobrança 1', /^Pagamento de R\$ 20,00 informado ✅ \*Almoço\* — para Ana\./);
  await says(carlos, 'paguei cobrança 1', /^Você já informou o pagamento de \*Almoço\* — para Ana\./);
  await says(ana, 'não recebi cobrança 1', /^Ok, marquei que o pagamento ainda não chegou: \*Almoço\* — de Carlos\./);
  await says(carlos, 'paguei 20 da cobrança 1', /informado ✅/);
  await says(ana, 'recebi cobrança 1', /^Pagamento parcial registrado ✅ \*Almoço\* — de Carlos\nOriginal R\$ 75,00 · pago R\$ 20,00 · saldo R\$ 55,00$/);
  harness.clock.now = new Date(harness.clock.now.getTime() + 60000);
  await says(ana, 'cobrar novamente Carlos', /^Lembrete enviado ✅ \*Almoço\* — de Carlos /);
  await says(carlos, 'contestar cobrança 1 valor 50', /^Contestação enviada: \*Almoço\* — para Ana\.\nVocê sugeriu R\$ 50,00 no lugar de R\$ 75,00\.\nNada muda até Ana responder\.$/);
  await says(ana, 'manter cobrança 1', /^Valor mantido ✅ \*Almoço\* — de Carlos, R\$ 75,00\. Avisei Carlos\.$/);
  await says(carlos, 'paguei 300 para Ana', /O saldo dessa cobrança é R\$ 55,00/);
  await says(carlos, 'paguei 10 para Ana', /^Informar pagamento de R\$ 10,00 em \*Almoço\* — para Ana \(saldo R\$ 55,00\)\?/);
  await says(carlos, 'não', /./);
  await says(ana, 'cancelar cobrança 1', /^Cancelar a cobrança \*Almoço\* — de Carlos \(saldo R\$ 55,00\)\?/);
  await says(ana, 'sim', /^Cobrança cancelada: \*Almoço\* — de Carlos\./);

  await split(harness, 'dividir 40 do uber no pix com Carlos');
  await says(carlos, 'recusar cobrança 1 motivo não fui', /^Cobrança recusada: \*Uber\* — para Ana\. Motivo registrado\. Avisei quem enviou\.$/);
  await split(harness, 'dividir 60 do cinema no pix com Carlos');
  await says(carlos, 'contestar cobrança 1 valor 20', /Contestação enviada: \*Cinema\*/);
  // O aviso já mostrou os dois valores, e foi o Carlos quem sugeriu: concordar fecha o acordo, sem outra rodada de aceite.
  await says(ana, 'aprovar sugestão 1', /^Combinado ✅ \*Cinema\* — de Carlos ficou em R\$ 20,00\. Avisei Carlos\.\nOs R\$ 10,00 voltaram para o seu gasto de Cinema\./);
  assert.match(await harness.say(carlos, 'cobranças recebidas'), /Cinema[^\n]*R\$ 20,00/);
});

test('fluxo antigo: a resposta ao aviso vale para a cobrança dele, com o número da opção ou com palavras', async () => {
  // Para o fluxo antigo, as pendentes vêm primeiro: o uber (pendente) fica antes do almoço (já aceito).
  for (const answer of ['1', 'recebi', 'chegou']) {
    const harness = await withoutNewFlow(async (flagsOn) => {
      await split(flagsOn);
      await flagsOn.say(carlos, 'aceitar cobrança 1');
      await split(flagsOn, 'dividir 40 do uber no pix com Carlos');
    });

    assert.match(await harness.say(carlos, 'cobranças recebidas'), /1\. Uber[^]*2\. Almoço/);
    assert.match(await harness.say(carlos, 'paguei cobrança 2'), /informado ✅ \*Almoço\* — para Ana/);
    assert.match(harness.takeSent()[0].message, /\*Carlos\* disse que pagou \*R\$ 75,00\* de \*Almoço\*[^]*1\. Recebi\n2\. Ainda não recebi$/);
    // Na lista antiga da Ana a cobrança 1 é o uber, mas o aviso que ela recebeu falava do almoço.
    assert.match(await harness.say(ana, answer), /\*Almoço\* — de Carlos está quitada/, answer);
    assert.deepEqual(sentCharges(harness).map(({ descricao, estado }) => `${descricao} ${estado}`).sort(), ['Almoço paga', 'Uber aguardando_aceite'], answer);
  }
});

// ─── QUANTO POSSO GASTAR ──────────────────────────────────
const READING = { cents: 200000, data: '2026-09-10', em: '2026-09-10T15:00:00.000Z' };
const UNTIL_PAYDAY = { payday: '2026-10-05', previousPayday: '2026-09-05', today: '2026-09-13' };
const dinner = { cat: 'Alimentação', createdAt: '2026-09-12T16:00:00.000Z', date: '2026-09-12', desc: 'Jantar', divisaoId: 'd1', origem: 'divisao', value: 150, valorBruto: 300 };

test('quanto posso gastar: o que o amigo devolveu depois do saldo lido volta para a conta', () => {
  const paid = (confirmadoEm, valor) => ({ pagamentos: { pg01: { confirmadoEm, valor } }, valorCobrado: 150 });
  const free = (sentCharges, fields = {}) => freeBalance({ ...UNTIL_PAYDAY, expenses: [dinner], informed: READING, sentCharges, ...fields }).base.cents;

  assert.equal(free({}), 170000, 'quem pagou a conta inteira fica sem os R$ 300 que saíram');
  assert.equal(free({ c1: paid('2026-09-13T16:00:00.000Z', 150) }), 185000);
  assert.equal(free({ c1: { pagamentos: { a: { confirmadoEm: '2026-09-13T10:00:00.000Z', valor: 20 }, b: { confirmadoEm: '2026-09-13T11:00:00.000Z', valor: 30 } } } }), 175000);
  assert.equal(free({ c1: paid('2026-09-10T14:00:00.000Z', 150) }), 170000, 'o que entrou antes da leitura já estava no saldo');
  assert.equal(free({ c1: { pagamentoInformado: { em: '2026-09-13T16:00:00.000Z', valor: 150 }, valorCobrado: 150 } }), 170000, 'pagamento só informado ainda não chegou');
  assert.equal(free({ antiga: { paidAt: '2026-09-13T16:00:00.000Z', status: 'paga', valorCobrado: 40 } }), 174000, 'cobrança antiga, paga de uma vez');
  assert.equal(free({ c1: paid('2026-09-13T16:00:00.000Z', 150) }, { incomeCents: 300000, informed: null }), 300000 - 15000,
    'sem saldo lido, a conta parte da renda e só a parte da pessoa pesa');
});

test('quanto posso gastar: quem pagou a conta sem ter parte nela fica sem o valor inteiro', () => {
  const market = { criadoEm: '2026-09-12T16:00:00.000Z', data: '2026-09-12', descricao: 'Mercado', meioPagamento: 'pix', parcelas: 1, valorTotal: 100 };
  const free = (splits, fields = {}) => freeBalance({ ...UNTIL_PAYDAY, informed: READING, splits, ...fields });

  assert.equal(free({ d1: market }).base.cents, 190000);
  assert.equal(free({ d1: { ...market, criadoEm: '2026-09-10T10:00:00.000Z', data: '2026-09-10' } }).base.cents, 200000, 'saiu antes da leitura');
  assert.equal(free({ d1: { ...market, gastoIds: ['d1_p1'] } }).base.cents, 200000, 'com parte própria, quem conta é o gasto anotado');
  assert.equal(free({ d1: market }, { expenses: [{ ...dinner, desc: 'Mercado', value: 50, valorBruto: 100 }] }).base.cents, 190000,
    'se a parte recusada voltou para ele, a saída não conta duas vezes');

  const onCard = free({ d1: { ...market, cartaoId: 'c1' } }, { cards: [{ apelido: 'Inter', diaFechamento: 20, diaVencimento: 28, id: 'c1' }] });

  assert.equal(onCard.base.cents, 200000, 'no cartão o dinheiro só sai com a fatura');
  assert.deepEqual(onCard.contas.map(({ cents, tipo }) => [cents, tipo]), [[10000, 'fatura']]);
});

test('quanto posso gastar: na conversa, o reembolso confirmado aumenta o que sobra para quem pagou', async () => {
  const harness = createHarness({ now: new Date('2026-09-10T15:00:00.000Z') });
  const at = (iso) => { harness.clock.now = new Date(iso); };
  const free = async (user) => (await harness.say(user, 'quanto posso gastar?')).split('\n')[0];

  for (const user of [ana, carlos]) {
    await harness.say(user, 'recebo 3000 todo dia 5');
    await harness.say(user, 'tenho 2000 na conta');
  }

  at('2026-09-12T16:00:00.000Z');
  await harness.say(ana, 'dividir 300 do jantar no pix com Carlos');
  await harness.say(ana, 'sim');
  at('2026-09-12T17:00:00.000Z');
  assert.match(await free(ana), /R\$ 1\.700 livres/);
  assert.match(await free(carlos), /R\$ 2\.000 livres/, 'quem ainda não aceitou não deve nada');
  await harness.say(carlos, 'aceito');
  assert.match(await free(carlos), /R\$ 1\.850 livres/);
  assert.match(await free(ana), /R\$ 1\.700 livres/, 'aceite também não é dinheiro na conta');

  at('2026-09-13T15:00:00.000Z');
  await harness.say(carlos, 'paguei 50 da cobrança 1');
  at('2026-09-13T16:00:00.000Z');
  assert.match(await free(ana), /R\$ 1\.700 livres/, 'pagamento informado ainda não é dinheiro na conta');
  await harness.say(ana, 'recebi cobrança 1');
  at('2026-09-13T17:00:00.000Z');
  assert.match(await free(ana), /R\$ 1\.750 livres/);
  await harness.say(carlos, 'paguei cobrança 1');
  await harness.say(ana, 'recebi cobrança 1');
  at('2026-09-13T18:00:00.000Z');
  assert.match(await free(ana), /R\$ 1\.850 livres/);
  assert.match(await free(carlos), /R\$ 1\.850 livres/);
});

test('quanto posso gastar: conta paga só para os amigos sai da conta sem virar um gasto de R$ 0,00', async () => {
  const harness = createHarness({ now: new Date('2026-09-10T15:00:00.000Z') });
  const at = (iso) => { harness.clock.now = new Date(iso); };
  const free = async () => (await harness.say(ana, 'quanto posso gastar?')).split('\n')[0];

  await harness.say(ana, 'recebo 3000 todo dia 5');
  await harness.say(ana, 'tenho 2000 na conta');
  at('2026-09-12T16:00:00.000Z');
  await harness.say(ana, 'dividir 100 do mercado no pix somente entre Carlos e Bia');
  assert.match(await harness.say(ana, 'sim'), /Nada entrou nos seus gastos\. Os R\$ 100,00 viram valor a receber conforme cada um aceitar\./);
  at('2026-09-12T17:00:00.000Z');
  assert.equal(harness.userValue(ana, 'gastos'), undefined, 'nenhum gasto aparece nas listas');
  assert.match(await free(), /R\$ 1\.900 livres/);

  at('2026-09-13T15:00:00.000Z');
  await harness.say(carlos, 'paguei');
  await harness.say(ana, 'recebi cobrança 1');
  at('2026-09-13T17:00:00.000Z');
  assert.match(await free(), /R\$ 1\.950 livres/);
});

// ─── O QUE NÃO VAI SER COBRADO VOLTA PARA QUEM PAGOU ──────
const expensesOf = (harness, user) => Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month));
// O gasto de quem pagou a conta: [o que ficou com a pessoa, o que saiu da conta dela].
const payerExpenses = (harness, user = ana) => expensesOf(harness, user).filter(({ origem }) => origem === 'divisao')
  .sort((a, b) => (a.parcelaNum || 0) - (b.parcelaNum || 0)).map(({ value, valorBruto }) => [value, valorBruto]);
// O que a cobrança deixou nos gastos de quem deve: [valor, situação].
const debtorExpenses = (harness, user = carlos) => expensesOf(harness, user).filter(({ origem }) => origem === 'cobranca')
  .map(({ cancelado, pendente, value }) => [value, cancelado ? 'cancelado' : pendente ? 'pendente' : 'pago']).sort(([a], [b]) => b - a);

async function partialPayment(harness, amount = 20) {
  await harness.say(carlos, `paguei ${amount} da cobrança 1`);
  await harness.say(ana, 'recebi cobrança 1');
  harness.takeSent();
}

test('volta para quem pagou: a cobrança recusada volta inteira para o gasto dele, e o aviso conta isso', async () => {
  const harness = createHarness();

  await split(harness);
  assert.deepEqual(payerExpenses(harness), [[75, 150]]);
  await harness.say(carlos, 'recusar cobrança 1 motivo não fui');

  const [notice] = harness.takeSent();

  assert.equal(notice.phone, ana.phone);
  assert.match(notice.message, /\*Carlos\* não reconheceu \*Almoço\* \(R\$ 75,00\)\.\nMotivo: não fui\nPor enquanto, esse valor voltou para a sua parte da conta\.[^]*1\. Deixar comigo\n2\. Cobrar outro valor$/);
  assert.deepEqual(payerExpenses(harness), [[150, 150]]);
  assert.deepEqual(debtorExpenses(harness), [], 'quem recusou nunca teve esse gasto');
});

test('volta para quem pagou: cancelar a cobrança devolve o valor, e quem devia não recebe comando de pagamento', async () => {
  const harness = createHarness();

  await split(harness);
  await harness.say(ana, 'cancelar cobrança 1');
  assert.equal(await harness.say(ana, 'sim'), 'Cobrança cancelada: *Almoço* — de Carlos.\nOs R$ 75,00 voltaram para o seu gasto de Almoço.');
  assert.deepEqual(payerExpenses(harness), [[150, 150]]);
  assert.deepEqual(debtorExpenses(harness), []);

  const [notice] = harness.takeSent();

  assert.equal(notice.phone, carlos.phone);
  assert.equal(notice.message, '*Ana* cancelou a cobrança de *Almoço* (R$ 75,00). Você não precisa pagar mais nada.');
  assert.doesNotMatch(notice.message, /saldo|paguei|Responda/);

  // Depois do aceite, o compromisso que já estava nos gastos dele sai junto.
  const accepted = createHarness();

  await split(accepted);
  await accepted.say(carlos, 'aceito');
  assert.deepEqual(debtorExpenses(accepted), [[75, 'pendente']]);
  await accepted.say(ana, 'cancelar cobrança 1');
  await accepted.say(ana, 'sim');
  assert.deepEqual(debtorExpenses(accepted), [[75, 'cancelado']]);
  assert.deepEqual(payerExpenses(accepted), [[150, 150]]);
});

test('volta para quem pagou: cancelar depois de um pagamento parcial devolve só o resto e mantém o que foi pago', async () => {
  const harness = createHarness();

  await split(harness);
  await partialPayment(harness);
  assert.deepEqual(debtorExpenses(harness), [[55, 'pendente'], [20, 'pago']]);
  await harness.say(ana, 'cancelar cobrança 1');
  assert.match(await harness.say(ana, 'sim'), /Cobrança cancelada: \*Almoço\* — de Carlos\.\nOs R\$ 55,00 voltaram para o seu gasto de Almoço\./);
  assert.deepEqual(payerExpenses(harness), [[130, 150]], 'os R$ 20 que o Carlos pagou não são gasto da Ana');
  assert.deepEqual(debtorExpenses(harness), [[55, 'cancelado'], [20, 'pago']]);
  assert.match(harness.takeSent()[0].message, /\*Ana\* cancelou a cobrança de \*Almoço\* \(R\$ 55,00\)\. Você não precisa pagar mais nada\.\nOs R\$ 20,00 que você já pagou continuam anotados\./);

  const paid = expensesOf(harness, carlos).find(({ pendente, cancelado }) => !pendente && !cancelado);

  assert.equal(paid.desc, 'Pagamento cobrança - Almoço');
  assert.equal(paid.cobrancaStatus, 'paga');
  assert.equal(paid.cobrancaId, sentCharges(harness)[0].id);
  assert.match(await harness.say(carlos, 'resumo'), /pagos: R\$ 20,00/);
});

test('volta para quem pagou: aprovar um valor menor devolve a diferença', async () => {
  const harness = createHarness();

  await split(harness);
  await harness.say(carlos, 'contestar cobrança 1 valor 50 motivo só comi salada');
  assert.equal(await harness.say(ana, 'aprovar sugestão 1'),
    'Combinado ✅ *Almoço* — de Carlos ficou em R$ 50,00. Avisei Carlos.\nOs R$ 25,00 voltaram para o seu gasto de Almoço.');
  assert.deepEqual(payerExpenses(harness), [[100, 150]]);
  assert.deepEqual(debtorExpenses(harness), [[50, 'pendente']]);

  await harness.say(carlos, 'paguei cobrança 1');
  assert.match(await harness.say(ana, 'recebi cobrança 1'), /quitada \(R\$ 50,00\)/);
  assert.deepEqual(payerExpenses(harness), [[100, 150]], 'o que a Ana gastou e o que o Carlos pagou somam a conta');
  assert.deepEqual(debtorExpenses(harness), [[50, 'pago']]);
});

test('volta para quem pagou: cobrança direta não tem gasto para onde voltar', async () => {
  const harness = createHarness();

  await split(harness, 'cobrar 80 do Carlos pelo jantar');
  await harness.say(carlos, 'recusar cobrança 1');
  assert.match(harness.takeSent()[0].message, /\*Carlos\* não reconheceu \*Jantar\* \(R\$ 80,00\)\.\n\nO que você quer fazer\?\n\n1\. Deixar assim\n2\. Cobrar outro valor$/);
  assert.deepEqual(expensesOf(harness, ana), []);

  await split(harness, 'cobrar 80 do Carlos pelo jantar');
  await harness.say(ana, 'cancelar cobrança 1');
  assert.equal(await harness.say(ana, 'sim'), 'Cobrança cancelada: *Jantar* — de Carlos.');
  assert.deepEqual(expensesOf(harness, ana), []);
});

test('volta para quem pagou: quem não tinha parte na conta passa a ter o gasto do que não vai receber', async () => {
  const harness = createHarness();

  await split(harness, 'dividir 100 do mercado no pix somente entre Carlos e Bia');
  assert.deepEqual(expensesOf(harness, ana), []);
  await harness.say(carlos, 'recusar cobrança 1');
  assert.match(harness.takeSent()[0].message, /\*Carlos\* não reconheceu \*Mercado\* \(R\$ 50,00\)\.\nPor enquanto, esse valor voltou para a sua parte da conta\.[^]*1\. Deixar comigo\n2\. Dividir entre todos\n3\. Cobrar outro valor$/);

  const [created] = expensesOf(harness, ana);

  assert.deepEqual([created.desc, created.value, created.valorBruto, created.origem, created.meioPagamento, created.date],
    ['Mercado', 50, 100, 'divisao', 'pix', '2026-09-25']);
  assert.equal(created.divisaoId, sentCharges(harness)[0].divisaoId);

  await harness.say(bia, 'recusar cobrança 1');
  assert.match(harness.takeSent()[0].message, /\*Bia\* não reconheceu \*Mercado\*[^]*voltou para a sua parte da conta/);
  assert.deepEqual(payerExpenses(harness), [[100, 100]]);
});

test('volta para quem pagou: na compra parcelada, o valor volta para cada parcela sem mudar o que vai na fatura', async () => {
  const perInstallment = createHarness();

  await perInstallment.say(ana, 'dividir 300 do sofá em 3x no nubank com Carlos');
  await split(perInstallment, 'por parcela');
  assert.deepEqual(payerExpenses(perInstallment), [[50, 100], [50, 100], [50, 100]]);
  // O pedido é um só para a compra inteira: a resposta vale para todas as parcelas.
  await perInstallment.say(carlos, 'recusar cobrança 1');
  assert.match(perInstallment.takeSent()[0].message, /\*Carlos\* não reconheceu \*Sofá\*: 3x de R\$ 50,00 \(R\$ 150,00 no total\)\./);
  assert.deepEqual(payerExpenses(perInstallment), [[100, 100], [100, 100], [100, 100]]);

  const atOnce = createHarness();

  await atOnce.say(ana, 'dividir 301 do sofá em 3x no nubank com Carlos');
  await split(atOnce, 'pelo total');
  assert.deepEqual(payerExpenses(atOnce), [[50.17, 100.34], [50.17, 100.33], [50.16, 100.33]]);
  await atOnce.say(carlos, 'recusar cobrança 1');
  assert.deepEqual(payerExpenses(atOnce), [[100.34, 100.34], [100.33, 100.33], [100.33, 100.33]]);
});

test('volta para quem pagou: se a pessoa apagou o gasto dela, nada volta e nenhuma frase promete isso', async () => {
  const harness = createHarness();

  await split(harness);
  delete userNode(harness, ana).gastos;
  await harness.say(ana, 'cancelar cobrança 1');
  assert.equal(await harness.say(ana, 'sim'), 'Cobrança cancelada: *Almoço* — de Carlos.');
  assert.deepEqual(expensesOf(harness, ana), []);
});

// ─── PAGAMENTO PARCIAL NOS GASTOS DE QUEM DEVE ────────────
test('pagamento parcial: o resumo de quem deve mostra o que já pagou como pago e só o resto como pendente', async () => {
  const harness = createHarness();

  await split(harness);
  await partialPayment(harness);

  const summary = await harness.say(carlos, 'resumo');

  assert.match(summary, /pagos: R\$ 20,00/);
  assert.match(summary, /pendentes: R\$ 55,00/);
  assert.match(await harness.say(carlos, 'cobranças'), /A pagar \(R\$ 55,00\)\*\n1\. Ana: Almoço, faltam R\$ 55,00 de R\$ 75,00/);
  assert.match(await harness.say(carlos, 'balanço'), /Valores a pagar: R\$ 55,00 \(1\)/);

  // Outro pedaço, e depois o resto: o gasto pendente vira o último pagamento, sem nascer outro.
  await partialPayment(harness, 30);
  assert.deepEqual(debtorExpenses(harness), [[30, 'pago'], [25, 'pendente'], [20, 'pago']]);
  await partialPayment(harness, 25);
  assert.deepEqual(debtorExpenses(harness), [[30, 'pago'], [25, 'pago'], [20, 'pago']]);
  assert.equal(sentCharges(harness)[0].estado, 'paga');
  assert.match(await harness.say(carlos, 'resumo'), /pagos: R\$ 75,00/);
  assert.deepEqual(payerExpenses(harness), [[75, 150]]);
});

test('pagamento parcial: cobrança de antes desta regra, com o gasto ainda inteiro, é acertada na mudança seguinte', async () => {
  const before = async () => {
    const harness = createHarness();

    await split(harness);
    await partialPayment(harness);

    // Como ficava antes: um gasto só, com a cobrança inteira pendente.
    const month = Object.values(userNode(harness, carlos).gastos)[0];
    const [mainId] = Object.keys(month).filter((id) => month[id].pendente);

    Object.keys(month).filter((id) => id !== mainId).forEach((id) => delete month[id]);
    month[mainId].value = 75;
    assert.deepEqual(debtorExpenses(harness), [[75, 'pendente']]);

    return harness;
  };
  const cancelled = await before();

  await cancelled.say(ana, 'cancelar cobrança 1');
  await cancelled.say(ana, 'sim');
  assert.deepEqual(debtorExpenses(cancelled), [[55, 'cancelado'], [20, 'pago']]);

  const paying = await before();

  await partialPayment(paying, 30);
  assert.deepEqual(debtorExpenses(paying), [[30, 'pago'], [25, 'pendente'], [20, 'pago']]);

  const settled = await before();

  await partialPayment(settled, 55);
  assert.deepEqual(debtorExpenses(settled), [[55, 'pago'], [20, 'pago']]);
});

test('pagamento parcial: o resumo não desfaz a conta nem perde o número da parcela', async () => {
  const harness = createHarness({ now: new Date('2026-10-05T15:00:00.000Z') });
  const first = () => expensesOf(harness, carlos).filter(({ desc }) => /1\/3/.test(desc)).map(({ desc, value }) => [desc, value])
    .sort(([, a], [, b]) => b - a);
  // O gasto que acompanha a parcela 1 some dos gastos do Carlos: o resumo traz de volta.
  const lose = (isLost) => Object.values(userNode(harness, carlos).gastos).forEach((month) => Object.keys(month)
    .filter((id) => /1\/3/.test(month[id].desc) && isLost(month[id])).forEach((id) => delete month[id]));

  await harness.say(ana, 'dividir 300 do sofá em 3x no nubank com Carlos');
  await split(harness, 'por parcela');
  await partialPayment(harness);
  await harness.say(carlos, 'resumo');
  assert.deepEqual(first(), [['Cobrança aceita - Sofá (1/3)', 30], ['Pagamento cobrança - Sofá (1/3)', 20]]);

  lose(({ pendente }) => pendente);
  assert.deepEqual(first(), [['Pagamento cobrança - Sofá (1/3)', 20]]);
  await harness.say(carlos, 'resumo');
  assert.deepEqual(first(), [['Cobrança aceita - Sofá (1/3)', 30], ['Pagamento cobrança - Sofá (1/3)', 20]], 'volta só com o que falta pagar');

  await partialPayment(harness, 30);
  await harness.say(carlos, 'resumo');
  assert.deepEqual(first(), [['Pagamento cobrança - Sofá (1/3)', 30], ['Pagamento cobrança - Sofá (1/3)', 20]]);

  lose(({ value }) => value === 30);
  await harness.say(carlos, 'resumo');
  assert.deepEqual(first(), [['Pagamento cobrança - Sofá (1/3)', 30], ['Pagamento cobrança - Sofá (1/3)', 20]],
    'volta com o último pagamento, e não com a parcela inteira');
});

// ─── RESPOSTAS DO JEITO QUE A PESSOA FALA ─────────────────
// O Carlos recebe o aviso do almoço (Ana) e, um minuto depois, o do cinema (Bia).
async function twoNotices() {
  const harness = createHarness({ seed: everyoneFriends() });

  await split(harness);
  await split(harness, 'dividir 60 do cinema no pix com Carlos', bia);

  return harness;
}

const aiState = (harness, user) => harness.userValue(user, 'privacidade/ia/estado') ?? null;

test('respostas soltas: o leitor marca as que só valem quando dá para saber a cobrança', () => {
  ['aceito', 'Aceito sim', 'eu aceito', 'ok, aceito', 'aceitar'].forEach((text) =>
    assert.deepEqual(parseObligationCommand(text), { action: 'accept', index: null, natural: true }, text));
  ['recuso', 'não aceito', 'recusar'].forEach((text) =>
    assert.deepEqual(parseObligationCommand(text), { action: 'refuse', index: null, natural: true, reason: '' }, text));
  assert.equal(parseObligationCommand('recuso porque não fui').reason, 'não fui');
  ['recebi sim', 'chegou', 'chegou sim', 'o pix chegou', 'caiu'].forEach((text) =>
    assert.deepEqual([parseObligationCommand(text).action, parseObligationCommand(text).natural], ['confirm_receipt', true], text));
  ['não chegou', 'ainda não chegou', 'o pix não caiu'].forEach((text) =>
    assert.deepEqual(parseObligationCommand(text), { action: 'deny_receipt', index: null, natural: true }, text));
  assert.deepEqual([parseObligationCommand('o Carlos já pagou').name, parseObligationCommand('a Bia pagou').natural], ['carlos', true]);
  assert.deepEqual(parseObligationCommand('contesto, era 50'), { action: 'contest', index: null, reason: '', soft: true, suggested: 50 });
  assert.equal(parseObligationCommand('contestar cobrança 2 valor 50').soft, undefined);
  assert.deepEqual(parseObligationCommand('cobrar o Carlos de novo'), { action: 'remind', index: null, name: 'carlos', soft: true });
  assert.deepEqual(parseObligationCommand('cobrar Carlos'), { action: 'remind', index: null, name: 'carlos', soft: true });
  assert.deepEqual(parseObligationCommand('lembrar Carlos'), { action: 'remind', index: null, name: 'carlos', soft: true });
  assert.deepEqual(parseObligationCommand('cobrar novamente Carlos'), { action: 'remind', index: null, name: 'carlos' });
  // Com valor, é uma cobrança nova: quem lê é a divisão.
  ['cobrar 50 do Carlos', 'cobrar Carlos 50', 'chegou a conta de luz', 'aceito os termos'].forEach((text) =>
    assert.equal(parseObligationCommand(text), null, text));
});

test('respostas soltas: "aceito", "recuso" e "não aceito" respondem à única cobrança que espera, sem mexer no aviso da IA', async () => {
  for (const [text, estado, reply] of [
    ['aceito', 'aceita', /^Cobrança aceita ✅ \*Almoço\* — para Ana, R\$ 75,00\.$/], ['Aceito sim', 'aceita', /Cobrança aceita ✅/],
    ['recuso', 'recusada', /^Cobrança recusada: \*Almoço\* — para Ana\./], ['não aceito', 'recusada', /Cobrança recusada/],
  ]) {
    const harness = createHarness();

    await split(harness);
    assert.match(await harness.say(carlos, text), reply, text);
    assert.equal(receivedCharges(harness)[0].estado, estado, text);
    assert.equal(aiState(harness, carlos), null, `"${text}" não é resposta sobre a IA`);
  }

  // Sem cobrança nenhuma, a frase não é das cobranças e também não liga nem desliga a IA.
  const nothing = createHarness();

  assert.doesNotMatch(await nothing.say(carlos, 'aceito'), /Cobrança|IA ativada/);
  assert.doesNotMatch(await nothing.say(carlos, 'recuso'), /Cobrança|respostas locais/);
  assert.equal(aiState(nothing, carlos), null);
});

test('respostas soltas: com o aviso da IA e uma cobrança esperando, o bot pergunta a qual dos dois o "aceito" responde', async () => {
  const aiGateway = { complete: async () => ({ json: { confidence: 0.9, intent: 'smalltalk', resposta: 'Oi!' }, ok: true, text: '{}' }) };
  const harness = createHarness({ aiGateway, features: { ...ALL_FEATURES, conversationalAi: true } });

  await split(harness);
  assert.match(await harness.say(carlos, 'e aí, tudo certo por aí?'), /aceito/);
  assert.match(await harness.say(carlos, 'aceito'), /qual destes\?\n\n1\. Almoço: R\$ 75,00 para Ana\n2\. O aviso sobre a IA$/);
  assert.equal(aiState(harness, carlos), null, 'enquanto a pessoa não disser, nada muda');
  assert.equal(receivedCharges(harness)[0].estado, 'aguardando_aceite');
  assert.match(await harness.say(carlos, '2'), /IA ativada/);
  assert.equal(aiState(harness, carlos), 'aceito');
  assert.equal(receivedCharges(harness)[0].estado, 'aguardando_aceite');

  // Depois de respondido o aviso, o "aceito" seguinte é da cobrança.
  assert.match(await harness.say(carlos, 'aceito'), /Cobrança aceita ✅ \*Almoço\*/);
  assert.equal(receivedCharges(harness)[0].estado, 'aceita');
});

test('respostas soltas: com mais de uma cobrança esperando, o bot pergunta qual e só mexe na escolhida', async () => {
  const which = /você está respondendo a qual destes\?\n\n1\. Almoço: R\$ 75,00 para Ana\n2\. Cinema: R\$ 30,00 para Bia$/;
  const waiting = (harness) => receivedCharges(harness).map(({ estado }) => estado);

  for (const choice of ['2', 'o do cinema']) {
    const harness = await twoNotices();

    assert.match(await harness.say(carlos, 'aceito'), which);
    assert.deepEqual(waiting(harness), ['aguardando_aceite', 'aguardando_aceite']);
    assert.match(await harness.say(carlos, choice), /Cobrança aceita ✅ \*Cinema\* — para Bia, R\$ 30,00\./, choice);
    assert.match(await harness.say(carlos, 'aceito'), /Cobrança aceita ✅ \*Almoço\* — para Ana, R\$ 75,00\./, 'só sobrou uma: não há dúvida');
  }

  const listed = await twoNotices();

  await listed.say(carlos, 'cobranças');
  assert.match(await listed.say(carlos, 'aceito'), which);
  assert.deepEqual(waiting(listed), ['aguardando_aceite', 'aguardando_aceite']);

  const late = await twoNotices();

  late.clock.now = new Date(late.clock.now.getTime() + 49 * 3600000);
  assert.match(await late.say(carlos, 'recuso'), which);
  assert.deepEqual(waiting(late), ['aguardando_aceite', 'aguardando_aceite']);
});

test('respostas soltas: com outra pergunta aberta, só o que fala do aviso responde a ele, e a pergunta continua valendo', async () => {
  const harness = createHarness();

  await split(harness);
  assert.match(await harness.say(carlos, 'paguei a luz'), /Quanto foi/);

  // "Sim" é para a pergunta que está aberta, não para a cobrança.
  assert.match(await harness.say(carlos, 'sim'), /Quanto foi/);
  assert.ok(harness.sessions[carlos.phone].pendingAction, 'a pergunta do valor continua aberta');
  assert.equal(receivedCharges(harness)[0].estado, 'aguardando_aceite');

  // "Aceito" não responde "quanto foi?": só pode ser a cobrança. Depois dele, o valor ainda é o da luz.
  assert.match(await harness.say(carlos, 'aceito'), /^Cobrança aceita ✅ \*Almoço\*/);
  assert.match(await harness.say(carlos, '80'), /\*luz\* — R\$ 80,00/);
});

test('respostas soltas: "paguei" com um nome de conta ou de gasto continua sendo gasto, e sozinho pergunta de qual aviso é', async () => {
  const bills = createHarness();

  await split(bills);
  await bills.say(carlos, 'paguei 50 de mercado');
  assert.equal(receivedCharges(bills)[0].estado, 'aguardando_aceite');
  assert.deepEqual(expensesOf(bills, carlos).filter(({ origem }) => origem !== 'cobranca').map(({ value }) => value), [50]);
  assert.doesNotMatch(await bills.say(carlos, 'paguei a luz'), /informado/);
  assert.equal(receivedCharges(bills)[0].estado, 'aguardando_aceite');

  for (const text of ['paguei', 'já paguei', 'fiz o pix']) {
    const harness = await twoNotices();

    assert.match(await harness.say(carlos, text), /qual destes\?\n\n1\. Almoço[^]*2\. Cinema/, text);
    assert.match(await harness.say(carlos, '2'), /^Pagamento de R\$ 30,00 informado ✅ \*Cinema\* — para Bia\./, text);

    // Com um aviso só, não há o que perguntar.
    const single = createHarness();

    await split(single);
    assert.match(await single.say(carlos, text), /^Pagamento de R\$ 75,00 informado ✅ \*Almoço\* — para Ana\./, text);
  }

  const listed = await twoNotices();

  await listed.say(carlos, 'cobranças');
  assert.match(await listed.say(carlos, 'paguei'), /Encontrei mais de uma cobrança\. Qual delas\?/);
});

test('respostas soltas: quem cobrou responde "chegou", "recebi sim", "não chegou" ou "o Carlos pagou" ao aviso de pagamento', async () => {
  const informed = async () => {
    const harness = createHarness();

    await split(harness);
    await harness.say(carlos, 'paguei');
    harness.takeSent();

    return harness;
  };

  for (const text of ['chegou', 'recebi sim', 'o Carlos pagou', 'Carlos já pagou']) {
    const harness = await informed();

    assert.match(await harness.say(ana, text), /^Recebimento confirmado ✅ \*Almoço\* — de Carlos está quitada \(R\$ 75,00\)\.$/, text);
    assert.equal(sentCharges(harness)[0].estado, 'paga', text);
  }

  const denied = await informed();

  assert.match(await denied.say(ana, 'não chegou'), /ainda não chegou: \*Almoço\* — de Carlos/);
  assert.equal(sentCharges(denied)[0].estado, 'aceita', 'quem disse que pagou reconheceu a conta');
  assert.equal(denied.takeSent()[0].phone, carlos.phone);

  // Sem pagamento avisado, "chegou" não é das cobranças, e "o Carlos pagou" pede a confirmação antes de quitar.
  const quiet = createHarness();

  await split(quiet);
  assert.doesNotMatch(await quiet.say(ana, 'chegou'), /Recebimento|cobrança/i);
  assert.doesNotMatch(await quiet.say(ana, 'não chegou'), /pagamento/i);
  assert.match(await quiet.say(ana, 'o Carlos pagou'), /^Confirmar recebimento de R\$ 75,00 de Carlos\?/);
  assert.equal(sentCharges(quiet)[0].estado, 'aguardando_aceite');
  assert.match(await quiet.say(ana, 'sim'), /quitada/);
  assert.doesNotMatch(await quiet.say(ana, 'a Bia pagou'), /Recebimento|Confirmar/);
});

test('respostas soltas: "contesto, era 50" contesta a cobrança e nunca vira gasto', async () => {
  const harness = createHarness();

  await split(harness);
  assert.match(await harness.say(carlos, 'contesto, era 50'), /^Contestação enviada: \*Almoço\* — para Ana\./);
  assert.equal(receivedCharges(harness)[0].contestacao.valorSugerido, 50);
  assert.deepEqual(expensesOf(harness, carlos).filter(({ origem }) => origem !== 'cobranca'), []);
  assert.match(harness.takeSent()[0].message, /\*Carlos\* não concorda com o valor de \*Almoço\*\.\nVocê pediu R\$ 75,00, e a sugestão é \*R\$ 50,00\*\./);

  // Com duas cobranças e sem aviso recente, pergunta qual: gasto é que não vira.
  const two = await twoNotices();

  await two.say(carlos, 'cobranças');
  assert.match(await two.say(carlos, 'contesto, era 20'), /qual destes\?\n\n1\. Almoço[^]*2\. Cinema/);
  assert.match(await two.say(carlos, '2'), /^Contestação enviada: \*Cinema\* — para Bia\.\nVocê sugeriu R\$ 20,00 no lugar de R\$ 30,00\./);
  assert.deepEqual(expensesOf(two, carlos).filter(({ origem }) => origem !== 'cobranca'), []);
});

test('lembrete: "cobrar o Carlos de novo", "cobrar Carlos" e "lembrar Carlos" lembram a cobrança aberta', async () => {
  for (const text of ['cobrar o Carlos de novo', 'cobrar Carlos', 'lembrar Carlos', 'lembrar o Carlos', 'cobrar novamente Carlos']) {
    const harness = createHarness();

    await split(harness);
    assert.match(await harness.say(ana, text), /^Lembrete enviado ✅ \*Almoço\* — de Carlos/, text);

    const notices = harness.takeSent();

    assert.deepEqual(notices.map(({ phone }) => phone), [carlos.phone], text);
    assert.match(notices[0].message, /^🔔 \*Ana\* ainda espera a sua resposta\.[^]*Almoço[^]*1\. Aceitar/, text);
  }
});

test('lembrete: sem cobrança aberta para a pessoa, as mesmas frases seguem para o resto do bot', async () => {
  const harness = createHarness();

  await split(harness);

  // A Bia não deve nada: "cobrar Bia" começa uma cobrança nova e "lembrar Bia" não é das cobranças.
  assert.match(await harness.say(ana, 'cobrar Bia'), /Quanto você quer cobrar de \*Bia\*\?/);
  await harness.say(ana, 'cancelar');
  assert.doesNotMatch(await harness.say(ana, 'lembrar Bia'), /Lembrete enviado|Não encontrei cobrança/);
  assert.doesNotMatch(await harness.say(ana, 'lembrar de pagar a luz dia 10'), /Lembrete enviado|Não encontrei cobrança/);
  assert.deepEqual(harness.takeSent(), []);
  assert.match(await harness.say(ana, 'cobrar novamente Bia'), /Não encontrei cobrança em aberto com essa pessoa/);
});
