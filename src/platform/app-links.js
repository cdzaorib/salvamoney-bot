'use strict';

// Os endereços do painel que o bot manda pelo WhatsApp. Tudo sai de APP_WEB_URL: trocar a hospedagem ou a marca é trocar
// a variável. Aqui só entram telas que existem no painel publicado (docs/web-integration.md, seção 16): um endereço que
// não existe abre uma página de erro. Nenhum endereço leva PIN, código ou dado da pessoa.
const SCREENS = { account: '/conta', chat: '/conversa', expenses: '/gastos', home: '/' };

// O que dá para ver em cada tela. `words` é como a pessoa chama o assunto; `text` é o que o bot diz ao mandar o link.
// Sem `screen`, o painel ainda não tem tela para aquilo, e o bot diz como ver pela conversa.
const TOPICS = {
  charts: { screen: 'home', text: 'O gráfico dos seus gastos por categoria está no painel', words: 'graficos?(?: d[eoa]s?(?: meus| minhas)? .{2,30})?' },
  expenses: { screen: 'expenses', text: 'A lista completa dos gastos de cada mês está no painel', words: '(?:gastos?|despesas?|lancamentos?|extrato|historico)(?: detalhad[oa]s?| do mes| deste mes| desse mes)?' },
  goals: { screen: 'home', text: 'O andamento das suas metas também está no painel, em *Detalhes*', words: '(?:andamento das? (?:minhas? )?)?metas?' },
  installments: { screen: 'home', text: 'As parcelas dos próximos meses também estão no painel, em *Detalhes*', words: '(?:parcelas?|parcelamentos?)' },
  simulator: { screen: 'home', text: 'Para testar outros valores e parcelas, abra *Simular* no painel', words: '(?:simula(?:r|cao|coes|dor)(?: d[ea])?(?: (?:uma )?compras?)?)' },
  // Ainda sem tela própria.
  banks: { command: 'meus bancos', words: '(?:bancos?|conexoes(?: bancarias)?|open finance|contas? do banco)' },
  friends: { command: 'meus amigos', words: '(?:amig[oa]s?|amizades?)' },
  invoices: { command: 'minha fatura', words: 'faturas?' },
  pending: { command: 'minhas pendências', words: '(?:pendencias?|cobrancas?|divisoes|divisao|solicitacoes|convites?)' },
};

// Aceita só um endereço https inteiro, sem usuário, pergunta nem "#". O http fica para testar no próprio computador.
function appWebUrl(value) {
  let url = null;

  try {
    url = new URL(String(value || '').trim());
  } catch (_) {
    return '';
  }

  const isLocal = ['127.0.0.1', 'localhost'].includes(url.hostname);
  const isSafe = (url.protocol === 'https:' || (url.protocol === 'http:' && isLocal)) && !url.username && !url.password && !url.search && !url.hash;

  return isSafe ? `${url.origin}${url.pathname}`.replace(/\/+$/, '') : '';
}

function createAppLinks({ baseUrl = '' } = {}) {
  const base = appWebUrl(baseUrl);

  return {
    isOn: Boolean(base),
    to: (screen = 'home') => (base && SCREENS[screen] ? `${base}${SCREENS[screen]}` : ''),
  };
}

module.exports = { SCREENS, TOPICS, appWebUrl, createAppLinks };
