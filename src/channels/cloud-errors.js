'use strict';

// O que fazer com cada recusa da Meta. Ela orienta a decidir pelo número do erro, porque os títulos mudam.
const PROBLEM = {
  // Chave, permissão, pagamento ou número da conta: a mensagem está certa, e alguém precisa mexer no painel da Meta.
  ACCOUNT: 'conta',
  // A pessoa não escreve há mais de 24 horas.
  CLOSED: 'janela',
  // A Meta não aceita esta mensagem do jeito que ela está.
  CONTENT: 'conteudo',
  // Limite de ritmo ou falha do lado da Meta: passa sozinho.
  PASSING: 'passageira',
  // Esta pessoa não pode receber.
  PERSON: 'pessoa',
  // A Meta não respondeu a tempo: a mensagem pode ter saído ou não.
  UNKNOWN: 'sem_resposta',
};

// O `reason` de um envio só existe quando repetir a mesma mensagem não adianta. Sem ele, a falha é passageira ou é da
// conta, e a mesma mensagem ainda pode sair mais tarde.
const REASON = {
  // Pode sair assim que a pessoa escrever de novo.
  CLOSED: 'fora_da_janela',
  // Não vai sair para esta pessoa.
  REFUSED: 'recusada',
};

const CODES = {
  1: [PROBLEM.PASSING, 'falha passageira da Meta'],
  2: [PROBLEM.PASSING, 'falha passageira da Meta'],
  4: [PROBLEM.PASSING, 'limite de uso da API'],
  10: [PROBLEM.ACCOUNT, 'a chave de acesso não tem permissão para isso'],
  33: [PROBLEM.ACCOUNT, 'o número do bot não existe mais na API'],
  104: [PROBLEM.ACCOUNT, 'faltou a chave de acesso'],
  190: [PROBLEM.ACCOUNT, 'chave de acesso vencida ou inválida'],
  200: [PROBLEM.ACCOUNT, 'a chave de acesso não tem permissão para isso'],
  368: [PROBLEM.ACCOUNT, 'conta com restrição por política da Meta'],
  803: [PROBLEM.ACCOUNT, 'identificador errado, ou a chave de acesso não tem permissão para ele'],
  80007: [PROBLEM.PASSING, 'limite de uso da conta'],
  130429: [PROBLEM.PASSING, 'mensagens demais por segundo'],
  130472: [PROBLEM.PERSON, 'esta pessoa está em um teste da Meta'],
  130497: [PROBLEM.ACCOUNT, 'a conta não pode enviar para o país desta pessoa'],
  131000: [PROBLEM.PASSING, 'falha sem explicação da Meta'],
  131005: [PROBLEM.ACCOUNT, 'a chave de acesso não tem permissão para isso'],
  131016: [PROBLEM.PASSING, 'serviço da Meta fora do ar'],
  131026: [PROBLEM.PERSON, 'não dá para entregar a este número'],
  131030: [PROBLEM.PERSON, 'o número de teste da Meta só fala com os telefones cadastrados no painel'],
  131031: [PROBLEM.ACCOUNT, 'conta bloqueada pela Meta'],
  131037: [PROBLEM.ACCOUNT, 'nome de exibição do número ainda não aprovado'],
  131042: [PROBLEM.ACCOUNT, 'problema de pagamento na conta da Meta'],
  131045: [PROBLEM.ACCOUNT, 'número não registrado na API'],
  131047: [PROBLEM.CLOSED, 'a pessoa não escreve há mais de 24 horas'],
  131048: [PROBLEM.ACCOUNT, 'envios limitados: confira a qualidade do número no painel da Meta'],
  131049: [PROBLEM.PERSON, 'a Meta limitou as mensagens para esta pessoa'],
  131050: [PROBLEM.PERSON, 'a pessoa não quer receber mensagens de marketing'],
  131056: [PROBLEM.PASSING, 'mensagens demais para a mesma pessoa'],
  131057: [PROBLEM.PASSING, 'conta em manutenção'],
  132000: [PROBLEM.CONTENT, 'variáveis em número diferente do modelo aprovado'],
  132001: [PROBLEM.CONTENT, 'o modelo não existe nesse idioma ou não foi aprovado'],
  132012: [PROBLEM.CONTENT, 'variáveis em formato diferente do modelo aprovado'],
  132015: [PROBLEM.CONTENT, 'modelo pausado pela Meta'],
  132016: [PROBLEM.CONTENT, 'modelo desativado pela Meta'],
  132018: [PROBLEM.CONTENT, 'variáveis diferentes do modelo aprovado'],
  133010: [PROBLEM.ACCOUNT, 'número não registrado na API'],
};

// "Não encontrei" chega como 803, ou como o erro genérico 100 com este tipo. A mensagem está certa: o problema é o
// identificador do número ou a permissão da chave.
const entryOf = (code, type) => CODES[code] || (type === 'GraphMethodException' ? CODES[803] : null);

// Um número desconhecido vale pelo status da resposta. Sem nenhuma pista, conta como recusa: assim nada é repetido à toa.
function classify({ code = 0, status = 0, transient = false, type = '' } = {}) {
  if (transient || status >= 500) {
    return PROBLEM.PASSING;
  }

  return entryOf(code, type)?.[0] || { 401: PROBLEM.ACCOUNT, 403: PROBLEM.ACCOUNT, 404: PROBLEM.ACCOUNT, 429: PROBLEM.PASSING }[status] || PROBLEM.CONTENT;
}

function explain(code, type) {
  const entry = entryOf(code, type);

  return entry ? `(${entry[1]})` : '';
}

module.exports = { PROBLEM, REASON, classify, explain };
