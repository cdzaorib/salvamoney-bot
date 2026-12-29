'use strict';

// Página aberta pelo link de uso único enviado no WhatsApp. Ela só carrega o
// widget oficial do Pluggy: a senha do banco é digitada dentro dele e nunca
// passa pelo servidor do SalvaMoney.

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
function bankConnectCsp({ nonce, scriptUrl }) {
  const origin = scriptOrigin(scriptUrl);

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

function bankConnectPage({ nonce, scriptUrl }) {
  const safeNonce = escapeHtml(nonce);

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<meta name="robots" content="noindex,nofollow"/>
<title>SalvaMoney · Conectar banco</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;background:#0a1628;color:#f0f4ff;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
main{width:100%;max-width:440px;background:#1a3060;border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:26px}
h1{font-size:1.25rem;color:#00c896;margin-bottom:6px}
.who{font-size:.9rem;color:#8ba0cc;margin-bottom:18px;min-height:1.2em}
ul{list-style:none;margin-bottom:20px}
li{font-size:.9rem;line-height:1.45;padding:8px 0 8px 26px;position:relative;border-bottom:1px solid rgba(255,255,255,.06)}
li::before{content:"✓";position:absolute;left:2px;color:#00c896;font-weight:700}
button{width:100%;background:#00c896;color:#03120e;border:none;border-radius:10px;padding:14px;font-size:1rem;font-weight:700;cursor:pointer}
button:disabled{opacity:.45;cursor:default}
.status{margin-top:16px;font-size:.9rem;line-height:1.45;color:#8ba0cc;min-height:1.4em}
.status.ok{color:#00c896}
.status.err{color:#ff8a8a}
.hidden{display:none}
</style>
</head>
<body>
<main>
<h1>Conectar seu banco</h1>
<p class="who" id="who"></p>
<ul>
<li>A senha do banco é digitada no ambiente seguro da Pluggy. O SalvaMoney não recebe nem guarda.</li>
<li>O acesso é só de leitura: saldo, lançamentos, cartão e investimentos.</li>
<li>Você pode sair quando quiser enviando <b>desconectar banco</b> no WhatsApp.</li>
</ul>
<button id="start" disabled>Preparando…</button>
<p class="status" id="status" role="status" aria-live="polite"></p>
</main>
<script nonce="${safeNonce}" src="${escapeHtml(scriptUrl)}"></script>
<script nonce="${safeNonce}">
(function () {
  'use strict';
  var KEY = 'salvamoney-banco';
  var button = document.getElementById('start');
  var statusEl = document.getElementById('status');
  var whoEl = document.getElementById('who');
  var match = /[#&]t=([A-Za-z0-9_-]{40,64})(?:&|$)/.exec(location.hash || '');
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
    if (error === 'limite_de_conexoes') { return 'Você atingiu o limite de bancos conectados. No WhatsApp, envie: desconectar banco'; }
    if (error === 'item_nao_autorizado' || error === 'item_invalido') { return 'Não foi possível confirmar essa conexão. Peça um novo link no WhatsApp: conectar banco'; }
    if (result && result.status === 429) { return 'Muitas tentativas. Aguarde alguns minutos e tente de novo.'; }

    return 'Não consegui falar com o serviço agora. Tente de novo em instantes.';
  }

  function register(itemId) {
    setStatus('Banco autorizado. Registrando a conexão…');
    post('/api/banco/item', { token: token, itemId: itemId }).then(function (result) {
      if (!result.ok && result.data && result.data.error === 'link_invalido') {
        fail('O link expirou antes de eu registrar a conexão. Se o resumo do banco já chegou no WhatsApp, está tudo certo. Se não chegou, peça um novo link enviando: conectar banco');
        return;
      }
      if (!result.ok) { fail(reason(result)); return; }
      finished = true;
      try { sessionStorage.removeItem(KEY); } catch (e) {}
      button.classList.add('hidden');
      setStatus((result.data.banco || 'Banco') + ' conectado! Pode voltar ao WhatsApp: vou mandar um resumo por lá.', 'ok');
    }).catch(function () { fail(reason(null)); });
  }

  function openWidget() {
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
        if (statusEl.className.indexOf('err') === -1) { setStatus('Janela fechada. Quando quiser, é só continuar.'); }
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
  post('/api/banco/connect-token', { token: token }).then(function (result) {
    if (!result.ok || !result.data.accessToken) { fail(reason(result)); return; }
    session = result.data;
    if (session.nome) { whoEl.textContent = 'Conta SalvaMoney de ' + session.nome; }
    button.disabled = false;
    button.textContent = session.updateItem ? 'Reconectar meu banco' : 'Conectar meu banco';
  }).catch(function () { fail(reason(null)); });
})();
</script>
</body>
</html>`;
}

module.exports = {
  bankConnectCsp,
  bankConnectPage,
};
