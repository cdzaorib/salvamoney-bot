'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFriendCommand, readPhoneAnswer, validateNickname } = require('../src/bot/friend-service');
const { phoneHash } = require('../src/bot/phone');
const { USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
// Um número que ainda não tem conta.
const NEW = { name: 'Cris', phone: '5511988887777' };

function start(options = {}) {
  return createHarness({ configOverrides: { botPhone: '5511900001234' }, seed: baseSeed(), ...options });
}

test('amigos: o convite vai pelo número de WhatsApp, em qualquer formato, e avisa sem mostrar o número inteiro', async () => {
  for (const typed of ['11 92222-2222', '(11) 92222-2222', '+55 11 92222-2222', '5511922222222', '11922222222', '92222-2222']) {
    const harness = start();
    const reply = await harness.say(ana, `adicionar amigo ${typed}`);
    const [notice] = harness.takeSent();

    assert.equal(reply, 'Convite enviado para Carlos ✅ Assim que aceitar, vocês já podem dividir contas.', typed);
    assert.equal(harness.userValue(ana, 'amigos/222222/estado'), 'convite_enviado', typed);
    assert.equal(harness.userValue(carlos, 'amigos/111111/estado'), 'convite_recebido', typed);
    assert.equal(notice.phone, carlos.phone);
    assert.match(notice.message, /^👋 \*Ana\* \(WhatsApp com final 1111\) quer te adicionar como amigo/);
    assert.match(notice.message, /Para aceitar, responda: \*aceitar amigo\*/);
    assert.doesNotMatch(`${reply}${notice.message}`, /5511911111111|5511922222222|Souza|Lima|\btag\b/);
  }
});

test('amigos: o número vale com ou sem o 9 na frente, como o WhatsApp guarda as contas antigas', async () => {
  const seed = baseSeed();

  // Conta antiga: o WhatsApp entrega o número sem o nono dígito.
  seed.grupos.SALVAMONEY.usuarios[444444] = { nome: 'Davi Reis', phone: '553188887777', tag: '444444' };
  seed.shareTags[444444] = { phone: '553188887777' };
  seed.users['553188887777'] = { name: 'Davi Reis', phone: '553188887777', shareTag: '444444', tag: '444444' };

  for (const typed of ['31 98888-7777', '31 8888-7777', '+55 31 98888 7777']) {
    const harness = createHarness({ seed });

    assert.match(await harness.say(ana, `adicionar amigo ${typed}`), /^Convite enviado para Davi/, typed);
    assert.equal(harness.userValue(ana, 'amigos/444444/final'), '7777', typed);
  }
});

test('amigos: só o final do número não serve, e o próprio número é recusado', async () => {
  const harness = start();

  assert.match(await harness.say(ana, 'adicionar amigo 22222'), /^Preciso do número completo, com DDD\. Só o final não serve/);
  assert.match(await harness.say(ana, 'adicionar amigo Carlos'), /^Para adicionar, eu preciso do número de WhatsApp da pessoa\./);
  assert.equal(await harness.say(ana, 'adicionar amigo 11 91111-1111'), 'Esse é o seu próprio número. 🙂');
  assert.equal(harness.userValue(ana, 'amigos'), undefined);
  assert.deepEqual(harness.takeSent(), []);
});

test('amigos: aceitar não pede código e cada lado já fica com o primeiro nome do outro', async () => {
  const harness = start();

  await harness.say(ana, 'adicionar amigo 11 92222-2222');
  harness.takeSent();

  const accepted = await harness.say(carlos, 'aceitar amigo');
  const [notice] = harness.takeSent();

  assert.match(accepted, /^Agora vocês são amigos ✅ Vou chamar essa pessoa de \*Ana\*\.\nPara dividir uma conta: \*dividir 100 com Ana\*/);
  assert.equal(notice.phone, ana.phone);
  assert.equal(notice.message, '✅ Carlos aceitou seu convite! Já dá para dividir contas: *dividir 100 com Carlos*');
  assert.deepEqual([harness.userValue(carlos, 'amigos/111111/estado'), harness.userValue(carlos, 'amigos/111111/apelido')], ['ativa', 'Ana']);
  assert.deepEqual([harness.userValue(ana, 'amigos/222222/estado'), harness.userValue(ana, 'amigos/222222/apelido')], ['ativa', 'Carlos']);
  // A divisão já funciona, sem nenhum passo a mais.
  assert.match(await harness.say(ana, 'dividir 100 no pix com Carlos'), /Carlos: R\$ 50,00 a cobrar/);
  assert.match(await harness.say(ana, 'renomear Carlos para Carlão'), /Vou chamar essa pessoa de Carlão/);
});

test('amigos: com dois convites, a pessoa escolhe pelo final do número ou pelo nome', async () => {
  const harness = start();

  await harness.say(ana, 'adicionar amigo 11 92222-2222');
  await harness.say(bia, 'adicionar amigo 11 92222-2222');

  const which = await harness.say(carlos, 'aceitar amigo');

  assert.match(which, /^Você tem mais de um convite\. Qual deles\?\n- Ana \(final 1111\): \*aceitar amigo 1111\*\n- Beatriz \(final 3333\): \*aceitar amigo 3333\*$/);
  assert.equal(harness.userValue(carlos, 'amigos/111111/estado'), 'convite_recebido');
  assert.match(await harness.say(carlos, 'aceitar amigo 3333'), /Vou chamar essa pessoa de \*Beatriz\*/);
  assert.match(await harness.say(carlos, 'aceitar convite da Ana'), /Vou chamar essa pessoa de \*Ana\*/);
  assert.match(await harness.say(carlos, 'meus amigos'), /^👥 Seus amigos:\n1\. Ana\n2\. Beatriz/);
});

test('amigos: o código de 6 dígitos de antes continua valendo', async () => {
  const harness = start();

  assert.match(await harness.say(ana, 'adicionar amigo 222222'), /Convite enviado para Carlos/);
  assert.match(await harness.say(carlos, 'aceitar amigo 111111'), /Agora vocês são amigos/);
  assert.match(await harness.say(ana, 'adicionar amigo 999999'), /^Não encontrei ninguém com esse código\./);
  assert.equal(await harness.say(ana, 'adicionar amigo 111111'), 'Esse código é o seu. 🙂');
});

test('amigos: recusar avisa quem convidou, não cria amizade e segura um novo convite por 24 horas', async () => {
  const harness = start();

  await harness.say(ana, 'adicionar amigo 11 92222-2222');
  harness.takeSent();

  assert.equal(await harness.say(carlos, 'recusar amigo'), 'Convite recusado. A pessoa foi avisada.');
  assert.deepEqual(harness.takeSent(), [{ message: 'O convite de amizade que você enviou para Carlos não foi aceito.', phone: ana.phone }]);
  assert.equal(harness.userValue(ana, 'amigos/222222/estado'), 'recusada');
  assert.match(await harness.say(ana, 'adicionar amigo 11 92222-2222'), /24 horas/);
  assert.match(await harness.say(ana, 'dividir 50 no pix com Carlos'), /Não encontrei Carlos entre seus amigos/);
});

test('amigos: convites cruzados viram amizade na hora', async () => {
  const harness = start();

  await harness.say(ana, 'adicionar amigo 11 92222-2222');

  assert.match(await harness.say(carlos, 'adicionar amigo 11 91111-1111'), /Agora vocês são amigos/);
  assert.match(await harness.say(ana, 'adicionar amigo 11 92222-2222'), /^Vocês já são amigos \(Carlos\)/);
});

test('amigos: número sem conta guarda o convite sem guardar o número, e ele aparece quando a conta é criada', async () => {
  const harness = start();
  const reply = await harness.say(ana, 'adicionar amigo 11 98888-7777');
  const hash = phoneHash(NEW.phone);

  assert.match(reply, /^O número com final 7777 ainda não tem conta no SalvaMoney\.\nDeixei o convite guardado/);
  assert.match(reply, /encaminhe esta mensagem para a pessoa:\n_Oi! [^]*https:\/\/wa\.me\/5511900001234\?text=oi\._$/);
  assert.deepEqual(harness.takeSent(), [], 'quem não tem conta nunca recebe mensagem do bot');
  assert.equal(harness.firebase.getValue(`convitesAmizade/${hash}/111111`).em, harness.clock.now.toISOString());
  assert.doesNotMatch(JSON.stringify(harness.firebase.data.convitesAmizade) + JSON.stringify(harness.userValue(ana, 'convitesNumero')), /988887777/);
  assert.match(await harness.say(ana, 'meus amigos'), /Convites que você enviou \(esperando resposta\):\n- número com final 7777 \(ainda sem conta\)/);

  await harness.say(NEW, 'oi');
  await harness.say(NEW, 'sim');

  const created = await harness.say(NEW, 'Cris');
  const tag = harness.firebase.getValue(`users/${NEW.phone}`).tag;

  assert.match(created, /^Prontinho, Cris! 🎉/);
  assert.match(created, /👋 Ana \(WhatsApp com final 1111\) já tinha te convidado para ser amigo aqui\. Para aceitar: \*aceitar amigo\*/);
  assert.deepEqual(harness.takeSent(), [{ message: '🎉 Cris criou a conta no SalvaMoney e já recebeu o seu convite de amizade.', phone: ana.phone }]);
  assert.equal(harness.firebase.getValue(`convitesAmizade/${hash}`) ?? null, null);
  assert.equal(harness.userValue(ana, `amigos/${tag}/estado`), 'convite_enviado');
  assert.match(await harness.say(NEW, 'aceitar amigo'), /Vou chamar essa pessoa de \*Ana\*/);
  assert.equal(harness.userValue(ana, `amigos/${tag}/apelido`), 'Cris');
});

test('amigos: o link do convite usa o número do bot, da configuração ou aprendido com a mensagem recebida', async () => {
  const learned = createHarness({ seed: baseSeed() });

  assert.match(await learned.say(ana, 'adicionar amigo 11 98888-7777'), /é só mandar um "oi" para o SalvaMoney no WhatsApp\._$/, 'sem saber o número, não inventa link');
  await learned.service.processarMensagem(bia.phone, 'oi', null, { botPhone: '5511900009999', messageId: 'aprendeu' });
  assert.match(await learned.say(ana, 'adicionar amigo 11 97777-6666'), /https:\/\/wa\.me\/5511900009999\?text=oi\._$/);

  const configured = start();

  await configured.service.processarMensagem(bia.phone, 'oi', null, { botPhone: '5511900009999', messageId: 'outro' });
  assert.match(await configured.say(ana, 'adicionar amigo 11 98888-7777'), /https:\/\/wa\.me\/5511900001234\?text=oi\._$/, 'o número configurado vale mais');
});

test('amigos: convite para número sem conta perde a validade em 30 dias e pode ser cancelado', async () => {
  const old = start();

  await old.say(ana, 'adicionar amigo 11 98888-7777');
  old.clock.now = new Date(old.clock.now.getTime() + 31 * 24 * 60 * 60 * 1000);
  await old.say(NEW, 'criar conta Cris');
  assert.deepEqual(old.takeSent(), []);
  assert.equal(old.userValue(ana, 'amigos'), undefined);

  const cancelled = start();

  await cancelled.say(ana, 'adicionar amigo 11 98888-7777');
  assert.equal(await cancelled.say(ana, 'cancelar convite'), 'Convite cancelado.');
  assert.equal(cancelled.firebase.getValue(`convitesAmizade/${phoneHash(NEW.phone)}/111111`) ?? null, null);
  assert.doesNotMatch(await cancelled.say(NEW, 'criar conta Cris'), /já tinha te convidado/);
});

test('amigos: quem ainda não aceitou não é removido como amigo: o caminho é cancelar o convite', async () => {
  const harness = start();

  await harness.say(ana, 'adicionar amigo 11 92222-2222');
  assert.equal(await harness.say(ana, 'remover amigo Carlos'), 'Carlos ainda não aceitou o seu convite. Para cancelar o convite: *cancelar convite Carlos*');
  assert.equal(await harness.say(ana, 'cancelar convite Carlos'), 'Convite cancelado.');
});

test('amigos: convite enviado pode ser cancelado, e há um limite de convites por dia', async () => {
  const harness = start();

  await harness.say(ana, 'adicionar amigo 11 92222-2222');
  assert.equal(await harness.say(ana, 'cancelar convite'), 'Convite cancelado.');
  assert.equal(harness.userValue(carlos, 'amigos/111111/estado'), 'removida');
  assert.equal(await harness.say(carlos, 'aceitar amigo'), 'Não encontrei convite de amizade esperando por você.');

  for (let index = 0; index < 14; index += 1) {
    assert.match(await harness.say(ana, `adicionar amigo 11 97000-00${String(index).padStart(2, '0')}`), /ainda não tem conta/);
  }

  assert.equal(await harness.say(ana, 'adicionar amigo 11 97000-0099'), 'Você já enviou muitos convites hoje. Tente de novo amanhã.');
});

test('amigos: um contato compartilhado na conversa vira convite depois do sim', async () => {
  const harness = start();
  const media = { contacts: [{ name: 'Carlos Lima', phone: carlos.phone }], type: 'contact' };
  const question = await harness.say(ana, '', { media });

  assert.equal(question, 'Quer adicionar *Carlos* ((11) 92222-2222) como amigo?\nResponda *sim* para eu enviar o convite.');
  assert.deepEqual(harness.takeSent(), [], 'nada sai antes da confirmação');
  assert.match(await harness.say(ana, 'sim'), /Convite enviado para Carlos/);
  assert.equal(harness.takeSent().length, 1);
  assert.equal(harness.userValue(carlos, 'amigos/111111/estado'), 'convite_recebido');
});

test('amigos: "adicionar amigo", sem o número, pergunta, e a resposta seguinte já é o convite', async () => {
  for (const [ask, answer] of [['adicionar amigo', '11 92222-2222'], ['quero adicionar um amigo', 'o número dele é (11) 92222-2222'],
    ['dá pra adicionar alguém?', '11922222222'], ['como faço para adicionar um amigo?', '+55 11 92222-2222.']]) {
    const harness = start();
    const question = await harness.say(ana, ask);

    assert.match(question, /^Claro! Qual é o WhatsApp da pessoa\? Me mande o número com DDD, assim: \*11 98888-7777\*\nSe preferir, compartilhe o contato/, ask);
    assert.deepEqual(harness.takeSent(), [], 'nada sai antes de saber o número');
    assert.equal(await harness.say(ana, answer), 'Convite enviado para Carlos ✅ Assim que aceitar, vocês já podem dividir contas.', answer);
    assert.equal(harness.takeSent().length, 1);
    assert.equal(harness.userValue(carlos, 'amigos/111111/estado'), 'convite_recebido');
    // A pergunta fechou: outro número solto não vira outro convite.
    assert.doesNotMatch(await harness.say(ana, '11 93333-3333') || '', /Convite enviado/);
    assert.equal(harness.userValue(bia, 'amigos'), undefined);
  }
});

test('amigos: depois de "adicionar amigo", o contato compartilhado entra direto, e outro assunto ou um "não" não viram convite', async () => {
  const shared = start();

  await shared.say(ana, 'adicionar amigo');
  assert.match(await shared.say(ana, '', { media: { contacts: [{ name: 'Carlos Lima', phone: carlos.phone }], type: 'contact' } }), /^Convite enviado para Carlos/);
  assert.equal(shared.takeSent().length, 1);

  const other = start();

  await other.say(ana, 'adicionar amigo');
  assert.match(await other.say(ana, 'gastei 20 no uber'), /uber/);
  await other.say(ana, 'adicionar amigo');
  assert.equal(await other.say(ana, 'deixa pra lá'), 'Tudo bem, deixei para depois. Quando quiser: *adicionar amigo* e o WhatsApp da pessoa.');
  assert.deepEqual(other.takeSent(), []);
  assert.equal(other.userValue(ana, 'amigos'), undefined);

  assert.equal(readPhoneAnswer('11 98888-7777'), '11 98888-7777');
  assert.equal(readPhoneAnswer('o whats dela é 11 98888-7777!'), '11 98888-7777');
  ['gastei 30 no mercado', 'mercado 50', '7777', 'sim', 'paguei 11 98888-7777 de 20 reais'].forEach((text) => assert.equal(readPhoneAnswer(text), null, text));
});

test('amigos: só "aceitar" ou "recusar" vale quando há um convite de amizade esperando', async () => {
  const harness = start();

  // Sem convite, a palavra solta não é comigo.
  assert.doesNotMatch(await harness.say(carlos, 'aceitar') || '', /amig/i);
  await harness.say(ana, 'adicionar amigo 11 92222-2222');
  harness.takeSent();
  assert.match(await harness.say(carlos, 'aceitar'), /^Agora vocês são amigos ✅ Vou chamar essa pessoa de \*Ana\*\./);
  assert.equal(harness.userValue(ana, 'amigos/222222/estado'), 'ativa');

  await harness.say(ana, 'adicionar amigo 11 93333-3333');
  harness.takeSent();
  assert.equal(await harness.say(bia, 'recusar'), 'Convite recusado. A pessoa foi avisada.');
  assert.equal(harness.userValue(ana, 'amigos/333333/estado'), 'recusada');
});

test('amigos: os comandos não roubam frases de cartão, categoria, meta ou gasto', () => {
  for (const text of ['adicionar cartão Nubank fecha dia 3 vence dia 10', 'adicionar categoria Pets com ração', 'convidar 123456 para a meta viagem',
    'adicionar 50 mercado', 'aceitar cobrança 1', 'recusar cobrança 1 motivo não participei', 'cancelar cobrança 1']) {
    assert.equal(parseFriendCommand(text), null, text);
  }

  assert.deepEqual(parseFriendCommand('adicionar o número 11 98888-7777'), { action: 'invite', phone: '11 98888-7777' });
  assert.deepEqual(parseFriendCommand('adicionar amigo 123456'), { action: 'invite', tag: '123456' });
  assert.deepEqual(parseFriendCommand('como faço para adicionar um amigo?'), { action: 'invite_help' });
  ['quero adicionar um amigo', 'adicionar amigos', 'dá pra adicionar alguém?', 'adicionar novo amigo'].forEach((text) =>
    assert.deepEqual(parseFriendCommand(text), { action: 'invite_help' }, text));
  assert.deepEqual(parseFriendCommand('pode adicionar o 11 98888-7777?'), { action: 'invite', phone: '11 98888-7777' });
  assert.deepEqual(parseFriendCommand('aceitar'), { action: 'accept', bare: true, who: null });
  assert.deepEqual(parseFriendCommand('recuso'), { action: 'decline', bare: true, who: null });
  assert.deepEqual(parseFriendCommand('recusar amigo 1111'), { action: 'decline', who: { ending: '1111' } });
});

test('amigos: nome repetido não vira "Carlos 2": a pessoa escolhe como chamar', async () => {
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[111111].amigos[444444] = { estado: 'convite_recebido', final: '4444', primeiroNome: 'Carlos' };
  seed.grupos.SALVAMONEY.usuarios[444444] = { amigos: { 111111: { estado: 'convite_enviado' } }, nome: 'Carlos Dias', phone: '5511944444444', tag: '444444' };

  const harness = createHarness({ seed });
  const accepted = await harness.say(ana, 'aceitar amigo');

  assert.match(accepted, /^Agora vocês são amigos ✅\nVocê já tem alguém chamado Carlos\. Como quer chamar esta pessoa\? Envie: \*apelido Carlos trabalho\*$/);
  assert.equal(harness.userValue(ana, 'amigos/444444/apelido'), undefined);
  assert.match(await harness.say(ana, 'apelido Carlos'), /já tem um amigo chamado Carlos/);
  assert.match(await harness.say(ana, 'apelido Carlos trabalho'), /Carlos Trabalho/);
  assert.equal(harness.userValue(ana, 'amigos/444444/apelido'), 'Carlos Trabalho');
  assert.doesNotMatch(JSON.stringify(harness.userValue(ana, 'amigos')), /Carlos 2/);
});

test('amigos: validação de apelido recusa palavras reservadas e só números', () => {
  assert.match(validateNickname('pix').error, /reservada/);
  assert.match(validateNickname('123').error, /letras/);
  assert.equal(validateNickname('carlos trabalho').nickname, 'Carlos Trabalho');
});

test('amigos: remoção pede confirmação, bloqueia novas operações e preserva histórico', async () => {
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[111111].cobrancasEnviadas = {
    old1: { descricao: 'Pizza', estado: 'aguardando_aceite', id: 'old1', status: 'pendente', tagDestino: '222222', tagOrigem: '111111', valorCobrado: 40 },
  };
  seed.grupos.SALVAMONEY.usuarios[222222].cobrancasRecebidas = {
    old1: { descricao: 'Pizza', estado: 'aguardando_aceite', id: 'old1', status: 'pendente', tagDestino: '222222', tagOrigem: '111111', valorCobrado: 40 },
  };

  const harness = createHarness({ seed });

  assert.equal(await harness.say(ana, 'remover amigo Fulano'), 'Não encontrei *Fulano* entre os seus amigos. Para ver a lista: *meus amigos*');
  assert.match(await harness.say(ana, 'remover amigo Carlos'), /Responda SIM/);
  assert.match(await harness.say(ana, 'sim'), /removida/);
  assert.equal(harness.userValue(ana, 'amigos/222222/estado'), 'removida');
  assert.equal(harness.userValue(carlos, 'amigos/111111/estado'), 'removida');
  assert.equal(harness.userValue(ana, 'cobrancasEnviadas/old1/valorCobrado'), 40);
  assert.match(await harness.say(carlos, 'cobranças'), /Pizza/);
  assert.match(await harness.say(ana, 'dividir 50 com Carlos'), /Não encontrei Carlos/);
});

test('amigos: privacidade — amigo não vê gastos pessoais do outro', async () => {
  const harness = createHarness();
  const reply = await harness.say(ana, 'quanto o Carlos gastou esse mês?');

  assert.match(reply, /Não mostro os gastos pessoais de Carlos/);
  assert.match(await harness.say(ana, 'carteira compartilhada'), /permissão diferente/);
});

test('amigos: com a função desligada, o contato compartilhado e o convite guardado não fazem nada', async () => {
  const harness = start({ features: {} });

  assert.match(await harness.say(ana, '', { media: { contacts: [{ name: 'Carlos', phone: carlos.phone }], type: 'contact' } }), /parte de amigos está desligada/);
  assert.doesNotMatch(await harness.say(NEW, 'criar conta Cris'), /convidado|adicionar amigo/);
});
