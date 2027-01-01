'use strict';

// Página aberta pelo link de uso único enviado no WhatsApp. Com um provedor de verdade, ela só
// carrega a tela oficial dele: a senha do banco é digitada lá dentro e nunca passa pelo servidor
// do SalvaMoney. Com o banco de demonstração, não carrega nada de fora e diz que os dados são inventados.

const STYLE = `*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;background:#0a1628;color:#f0f4ff;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
main{width:100%;max-width:440px;background:#1a3060;border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:26px}
h1{font-size:1.25rem;color:#00c896;margin-bottom:14px}
ul{list-style:none;margin-bottom:20px}
li{font-size:.9rem;line-height:1.45;padding:8px 0 8px 26px;position:relative;border-bottom:1px solid rgba(255,255,255,.06)}
li::before{content:"✓";position:absolute;left:2px;color:#00c896;font-weight:700}
button{width:100%;background:#00c896;color:#03120e;border:none;border-radius:10px;padding:14px;font-size:1rem;font-weight:700;cursor:pointer}
button:disabled{opacity:.45;cursor:default}
.status{margin-top:16px;font-size:.9rem;line-height:1.45;color:#8ba0cc;min-height:1.4em}
.status.ok{color:#00c896}
.status.err{color:#ff8a8a}
.hidden{display:none}
`;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function scriptOrigin(scriptUrl) {
  try {
    const url = new URL(scriptUrl);

    return url.protocol === 'https:' ? url.origin : null;
  } catch (_) {
    return null;
  }
}

// O widget injeta os próprios estilos, por isso style-src precisa de 'unsafe-inline';
// scripts continuam restritos ao nonce e à origem do Pluggy.
function bankConnectCsp({ mode = 'widget', nonce, scriptUrl }) {
  const origin = scriptOrigin(scriptUrl);

  // O banco de demonstração não fala com ninguém além deste servidor.
  if (mode === 'instant') {
    return ["default-src 'none'", `script-src 'nonce-${nonce}'`, "style-src 'unsafe-inline'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
  }

  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'${origin ? ` ${origin}` : ''}`,
    "style-src 'unsafe-inline'",
    "connect-src 'self' https://api.pluggy.ai",
    'frame-src https://connect.pluggy.ai https://*.pluggy.ai',
    "img-src 'self' data: https://*.pluggy.ai",
    'font-src https://*.pluggy.ai',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function bankConnectPage({ label = 'Pluggy', mode = 'widget', nonce, scriptUrl }) {
  const safeNonce = escapeHtml(nonce);
  const demo = mode === 'instant';
  const points = demo ? [
    '<b>Este banco não existe.</b> Os saldos e as compras são inventados, só para testar.',
    'Nada aqui vem do seu banco de verdade, e nenhuma senha é pedida.',
    'Para sair, envie <b>desconectar banco</b> no WhatsApp.',
  ] : [
    `A senha do banco é digitada na tela segura do ${escapeHtml(label)}. O SalvaMoney não recebe nem guarda.`,
    'O acesso é só de leitura: saldo, compras e fatura.',
    'Você pode sair quando quiser enviando <b>desconectar banco</b> no WhatsApp.',
  ];

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<meta name="robots" content="noindex,nofollow"/>
<title>SalvaMoney · Conectar banco</title>
<style>
${STYLE}</style>
</head>
<body>
<main>
<h1>${demo ? 'Conectar um banco de demonstração' : 'Conectar seu banco'}</h1>
<ul>
${points.map((point) => `<li>${point}</li>`).join('\n')}
</ul>
<button id="start" disabled>Preparando…</button>
<p class="status" id="status" role="status" aria-live="polite"></p>
</main>
${demo ? '' : `<script nonce="${safeNonce}" src="${escapeHtml(scriptUrl)}"></script>`}
<script nonce="${safeNonce}">
(function () {
  'use strict';
  var KEY = 'salvamoney-banco';
  var button = document.getElementById('start');
  var statusEl = document.getElementById('status');
  var match = /^#([\\w-]{43})$/.exec(location.hash || '');
  var token = match ? match[1] : null;
  var session = null;
  var finished = false;

  // O token sai da barra de endereço assim que é lido.
  try { history.replaceState(null, '', location.pathname); } catch (e) {}
  try {
    if (token) { sessionStorage.setItem(KEY, token); } else { token = sessionStorage.getItem(KEY); }
  } catch (e) {}

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  function fail(text) {
    button.classList.add('hidden');
    setStatus(text, 'err');
  }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store'
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        return { ok: response.ok, status: response.status, data: data };
      });
    });
  }

  function reason(result) {
    var error = result && result.data && result.data.error;

    if (error === 'link_invalido') { return 'Este link expirou ou já foi usado. Peça um novo no WhatsApp enviando: conectar banco'; }
    if (error === 'limite') { return 'Você atingiu o limite de bancos conectados. No WhatsApp, envie: desconectar banco'; }
    if (error === 'conexao_recusada') { return 'Não foi possível confirmar essa conexão. Peça um novo link no WhatsApp: conectar banco'; }
    return 'Não consegui falar com o serviço agora. Tente de novo em instantes.';
  }

  function register(itemId) {
    setStatus('Banco autorizado. Registrando a conexão…');
    post('/api/banco/registrar', { token: token, itemId: itemId }).then(function (result) {
      if (!result.ok) { fail(reason(result)); return; }
      finished = true;
      try { sessionStorage.removeItem(KEY); } catch (e) {}
      button.classList.add('hidden');
      setStatus((result.data.banco || 'Banco') + ' conectado! Pode voltar ao WhatsApp.', 'ok');
    }).catch(function () { fail(reason(null)); });
  }

  function openWidget() {
    // Banco de demonstração: não há tela de banco, a conexão nasce na hora.
    if (session && session.mode === 'instant') {
      button.disabled = true;
      register(String(session.connectionId));
      return;
    }

    if (!session || typeof PluggyConnect === 'undefined') {
      fail('Não consegui carregar a tela do banco. Verifique sua conexão e abra o link de novo.');
      return;
    }

    button.disabled = true;
    setStatus('Abrindo a tela segura do banco…');

    var options = {
      connectToken: session.accessToken,
      includeSandbox: session.includeSandbox === true,
      onSuccess: function (payload) {
        var item = payload && payload.item;
        if (item && item.id) { register(String(item.id)); } else { fail(reason(null)); }
      },
      onError: function () {
        button.disabled = false;
        button.textContent = 'Tentar de novo';
        setStatus('O banco não concluiu a conexão. Você pode tentar de novo.', 'err');
      },
      onClose: function () {
        if (finished) { return; }
        button.disabled = false;
        button.textContent = 'Conectar meu banco';
        if (statusEl.className.indexOf('err') === -1) { setStatus('Janela fechada. Se você já autorizou no banco, pode voltar ao WhatsApp: eu aviso por lá. Se não, é só continuar.'); }
      }
    };

    if (session.updateItem) { options.updateItem = session.updateItem; }

    try { new PluggyConnect(options).init(); } catch (e) { fail('Não consegui abrir a tela do banco. Abra o link de novo.'); }
  }

  if (!token) {
    fail('Este link está incompleto ou já foi aberto em outra aba. Peça um novo no WhatsApp enviando: conectar banco');
    return;
  }

  button.addEventListener('click', openWidget);
  post('/api/banco/abrir', { token: token }).then(function (result) {
    if (!result.ok || !(result.data.accessToken || result.data.connectionId)) { fail(reason(result)); return; }
    session = result.data;
    button.disabled = false;
    button.textContent = session.mode === 'instant' ? 'Conectar banco de demonstração' : session.updateItem ? 'Reconectar meu banco' : 'Conectar meu banco';
  }).catch(function () { fail(reason(null)); });
})();
</script>
</body>
</html>`;
}

// O celular chega aqui depois de autorizar no aplicativo ou no site do banco. Quem registra a conexão é o aviso que o
// provedor manda para o servidor, então esta página só diz o que fazer, e não promete o que ainda não aconteceu.
function bankReturnPage() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<meta name="robots" content="noindex,nofollow"/>
<title>SalvaMoney · Voltar ao WhatsApp</title>
<style>
${STYLE}</style>
</head>
<body>
<main>
<h1>Pode voltar ao WhatsApp</h1>
<p class="status">Se você autorizou no banco, eu aviso por lá assim que a conexão terminar. Costuma levar alguns minutos.</p>
<p class="status">Se não chegar nada em 15 minutos, envie <b>conectar banco</b> no WhatsApp e tente de novo.</p>
</main>
</body>
</html>`;
}

module.exports = {
  bankConnectCsp,
  bankConnectPage,
  bankReturnPage,
};
