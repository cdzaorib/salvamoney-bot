'use strict';

const { UNFINISHED } = require('../bot/repeated-message');
const { errorSummary } = require('../error-summary');

// O que a pessoa recebe quando o pedido dela não pôde ser concluído (banco de dados fora do ar, por
// exemplo). Não afirma que nada foi anotado: a falha pode ter vindo depois de uma gravação.
const FAILURE_REPLY = [
  '😕 Tive um problema técnico agora e não consegui concluir o que você pediu.',
  '',
  'Antes de mandar de novo, veja se algo chegou a ser anotado: *últimos gastos*',
].join('\n');

const MEDIA_FAILED = 'Não consegui abrir o arquivo que você mandou. Tente de novo ou escreva em texto.';

// O id de uma mensagem da API oficial ("wamid.…") traz o telefone da pessoa dentro dele, só codificado. No log vai o fim,
// que é o código da mensagem.
const idForLog = (messageId) => String(messageId).replace(/^wamid\..*(?=.{12}$)/, '…');

// O caminho de uma mensagem recebida, igual para qualquer provedor de WhatsApp: descarta a
// repetida, entrega ao bot e envia a resposta. Cada provedor só traduz o que recebeu para
// { phone, text, mediaInfo, messageId, botPhone } e sabe enviar um texto. Quando a pessoa toca em um botão ou
// responde citando uma mensagem, vêm também { button } e { quotedId }. Quem recebe só o endereço do arquivo manda, no
// lugar de `mediaInfo`, uma função `loadMedia` que o busca: ela não é chamada em uma entrega repetida.
function createInboundHandler({ botService, messageDedupe, safeLog, sendMessage }) {
  const { logText, maskPhone } = safeLog;

  return async function handleInbound({ botPhone = '', button = '', loadMedia = null, mediaInfo: received = null, messageId, phone, quotedId = '', text = '' }) {
    try {
      if (!phone) {
        console.log('⚠️ Webhook sem phone.');
        return;
      }

      if (!text && !received?.type && !loadMedia) {
        console.log('⚠️ Webhook sem texto/mídia.');
        return;
      }

      if (messageDedupe.isDuplicateMessage(messageId)) {
        console.log('ℹ️ Mensagem duplicada ignorada:', idForLog(messageId));
        return;
      }

      const mediaInfo = loadMedia ? await loadMedia().catch(() => null) : received;

      // Sem o arquivo, a legenda sozinha poderia ser entendida como outro pedido.
      if (loadMedia && !mediaInfo) {
        console.log(`⚠️ [${maskPhone(phone)}] O arquivo da mensagem não pôde ser aberto.`);
        await sendMessage(phone, MEDIA_FAILED, messageId);
        return;
      }

      console.log(`📩 [${maskPhone(phone)}] ${text ? logText(text) : `[${mediaInfo.type}]`}`);

      let reply;

      try {
        // O número do próprio bot vai junto: é com ele que o convite para um amigo ganha o link certo.
        reply = await botService.processarMensagem(phone, text, mediaInfo, {
          ...(botPhone ? { botPhone } : {}), ...(button ? { button } : {}), messageId, ...(quotedId ? { quotedId } : {}),
        });
      } catch (err) {
        console.error('Erro ao processar a mensagem:', errorSummary(err));
        // A mensagem não foi atendida: se o provedor entregar de novo, ela é processada. O registro
        // que impede anotar duas vezes fica no banco e é liberado quando o processamento falha.
        messageDedupe.forget?.(messageId);
        // Silêncio deixaria a pessoa sem saber se o gasto entrou. Se nem o aviso sair, fica só no log.
        await sendMessage(phone, FAILURE_REPLY, messageId);

        return;
      }

      console.log('🤖 Resposta gerada:', reply ? logText(reply, 500) : 'SEM RESPOSTA');

      // A entrega anterior desta mensagem parou no meio. Esta também não a processou: se o provedor
      // entregar outra vez, depois que o registro de "em andamento" vencer, ela é atendida.
      if (reply === UNFINISHED) {
        messageDedupe.forget?.(messageId);
      }

      if (reply) {
        console.log('📤 Chamando sendMessage...');

        // O envio pode falhar sem lançar erro (o provedor devolve `false`). O que foi anotado continua
        // anotado; a resposta é que não chegou, e isso precisa aparecer no log.
        if ((await sendMessage(phone, reply, messageId)) === false) {
          console.error('❌ A resposta não saiu: o provedor de WhatsApp recusou o envio ou está fora do ar.');
        } else {
          console.log('✅ sendMessage finalizado.');
        }
      } else {
        console.log('⚠️ Não enviou porque resposta veio vazia.');
      }
    } catch (err) {
      console.error('Erro no webhook:', errorSummary(err));
    }
  };
}

module.exports = { FAILURE_REPLY, createInboundHandler };
