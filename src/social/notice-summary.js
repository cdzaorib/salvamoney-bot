'use strict';

const { formatCents, toCents } = require('../bot/finance-utils');

// Uma notificação em uma frase, para a lista do painel. O texto parte do que foi guardado na hora (quem, o quê e quanto):
// ele conta o que aconteceu, e não como a conta está agora. No WhatsApp, o mesmo aviso sai com as opções de resposta.
//   who     a outra pessoa, como quem lê a conhece
//   what    o nome da conta, ou "uma conta" quando ela não existe mais
//   value   o valor de que o aviso fala, ou '' quando ele não tem um
const SENTENCE = {
  ajuste_aceito: ({ value, what, who }) => `${who} aceitou o novo valor de ${what}${value && `: ${value}`}.`,
  ajuste_pedido: ({ value, what, who }) => `${who} pediu para mudar a sua parte em ${what}${value && ` para ${value}`}.`,
  ajuste_recusado: ({ what, who }) => `${who} preferiu manter o valor de ${what} como estava.`,
  amizade_aceita: ({ who }) => `${who} aceitou o seu convite de amizade.`,
  amizade_pedida: ({ who }) => `${who} quer adicionar você como amigo.`,
  amizade_recusada: ({ who }) => `${who} não aceitou o seu convite de amizade.`,
  cobranca_aceita: ({ value, what, who }) => `${who} aceitou ${what}${value && `: ${value}`}.`,
  cobranca_cancelada: ({ what, who }) => `${who} cancelou a cobrança de ${what}.`,
  cobranca_contestada: ({ value, what, who }) => `${who} não concordou com o valor de ${what}${value && ` e sugeriu ${value}`}.`,
  cobranca_mantida: ({ value, what, who }) => `${who} manteve o valor de ${what}${value && ` em ${value}`}.`,
  cobranca_nova: ({ value, what, who }) => `${who} pediu a sua parte em ${what}${value && `: ${value}`}.`,
  cobranca_novo_valor: ({ value, what, who }) => `${who} mudou a sua parte em ${what}${value && ` para ${value}`}.`,
  cobranca_recusada: ({ value, what, who }) => `${who} não reconheceu ${what}${value && ` (${value})`}.`,
  cobranca_reduzida: ({ value, what, who }) => `${who} baixou a sua parte em ${what}${value && ` para ${value}`}.`,
  compensacao_aceita: ({ value, who }) => `${who} concordou em juntar as contas de vocês${value && `: ${value} se compensaram`}.`,
  compensacao_proposta: ({ value, who }) => `${who} quer juntar as contas de vocês${value && ` e compensar ${value}`}.`,
  compensacao_recusada: ({ who }) => `${who} preferiu não juntar as contas agora.`,
  convite_entregue: ({ who }) => `${who} criou a conta e já recebeu o seu convite de amizade.`,
  divida_anotada: ({ value, what, who }) => `${who} anotou que deve ${value || 'um valor'} para você: ${what}.`,
  fatura_fechada: ({ what, who }) => `A fatura fechou, e já dá para acertar ${what} com ${who}.`,
  // Da conta da própria pessoa (src/bot/account-notices.js). `title` é o nome da meta, do limite ou da fatura com o dia.
  fatura_vence: ({ title, value }) => `${title || 'Uma fatura vence nos próximos dias'}${value && `: ${value}`}.`,
  faturas_fechadas: ({ what }) => `A fatura fechou, e já dá para receber ${what}.`,
  lembrete: ({ what, who }) => `Lembrete: ${what}, com ${who}, está em aberto.`,
  limite_passado: ({ title, value }) => `Você passou do limite${title ? ` de ${title}` : ''}${value && `: ${value} neste mês`}.`,
  meta_alcancada: ({ title, value }) => `Você chegou na meta${title ? ` ${title}` : ''}${value && `: ${value}`}.`,
  pagamento_confirmado: ({ value, what, who }) => `${who} confirmou que recebeu ${value || 'o pagamento'} de ${what}.`,
  pagamento_informado: ({ value, what, who }) => `${who} disse que ${value ? `pagou ${value} de` : 'já pagou'} ${what}.`,
  pagamento_nao_reconhecido: ({ what, who }) => `${who} não reconheceu o pagamento que você confirmou em ${what}.`,
  pagamento_negado: ({ value, what, who }) => `${who} ainda não encontrou o seu pagamento${value && ` de ${value}`} de ${what}.`,
  plano_combinado: ({ what, who }) => `${who} concordou em parcelar ${what}.`,
  plano_proposto: ({ what, who }) => `${who} propôs acertar ${what} em parcelas.`,
  plano_recusado: ({ what, who }) => `${who} não concordou em parcelar ${what}.`,
  promessa: ({ what, who }) => `${who} combinou um dia para pagar ${what}.`,
  valor_aceito: ({ value, what, who }) => `${who} concordou com o valor que você sugeriu para ${what}${value && `: ${value}`}.`,
};

// Null para um tipo que esta versão não conhece: melhor não mostrar do que mostrar um texto vazio.
function summaryOf({ tipo, valor }, { title = null, who }) {
  const write = SENTENCE[tipo];

  return write ? write({ value: valor ? formatCents(toCents(valor)) : '', title, what: title || 'uma conta', who: who || 'Alguém' }) : null;
}

module.exports = { NOTICE_TYPES: Object.keys(SENTENCE), summaryOf };
