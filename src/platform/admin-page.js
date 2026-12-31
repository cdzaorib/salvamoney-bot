'use strict';

// A tela do operador. A página não traz dado nenhum: ela pede a senha, guarda só na memória da aba
// (recarregou, pede de novo) e busca as contagens nas rotas /api/admin. Tudo o que aparece na tela
// entra como texto, nunca como HTML.
function adminCsp(nonce) {
  return ["default-src 'none'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}'`, "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
}

const STYLE = `
:root { color-scheme: light dark; --bg: #f6f7f9; --card: #ffffff; --text: #16202b; --soft: #55616e; --line: #d9dee4; --accent: #0b6e4f; --accent-text: #ffffff; --bad: #a4262c; }
@media (prefers-color-scheme: dark) { :root { --bg: #11161c; --card: #1a222b; --text: #e8edf2; --soft: #a3afbb; --line: #2e3945; --accent: #4cc79a; --accent-text: #0c1a14; --bad: #ff9aa2; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 980px; margin: 0 auto; padding: 24px 16px 56px; }
h1 { font-size: 1.35rem; margin: 0 0 4px; }
h2 { font-size: 1.05rem; margin: 32px 0 10px; }
p { margin: 0 0 12px; }
.soft { color: var(--soft); font-size: .92rem; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
form { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
label { display: grid; gap: 4px; font-size: .92rem; color: var(--soft); }
input, select, button { font: inherit; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--text); min-height: 44px; }
button { background: var(--accent); color: var(--accent-text); border-color: transparent; font-weight: 600; cursor: pointer; }
button:disabled { opacity: .6; cursor: default; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 16px; }
.tile b { display: block; font-size: 1.6rem; font-variant-numeric: tabular-nums; line-height: 1.2; }
.tile span { color: var(--soft); font-size: .88rem; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: 8px 10px; text-align: right; border-bottom: 1px solid var(--line); white-space: nowrap; }
th:first-child, td:first-child { text-align: left; }
th { font-size: .85rem; color: var(--soft); font-weight: 600; }
.scroll + .scroll { margin-top: 12px; }
.motivos :is(th, td):last-child, .dois :is(th, td):nth-last-child(2) { text-align: left; white-space: normal; min-width: 190px; }
.msg { min-height: 1.5em; margin-top: 10px; }
.msg.bad { color: var(--bad); }
[hidden] { display: none !important; }
`;

const SCRIPT = `
(() => {
  const $ = (id) => document.getElementById(id);
  const number = (value) => Number(value || 0).toLocaleString('pt-BR');
  const money = (value) => Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const day = (iso) => iso.split('-').reverse().join('/');
  let token = '';

  function el(tag, text, className) {
    const node = document.createElement(tag);

    node.textContent = text;
    if (className) node.className = className;

    return node;
  }

  function row(cells, tag) {
    const line = document.createElement('tr');

    cells.forEach((cell) => line.append(el(tag || 'td', String(cell))));

    return line;
  }

  async function call(path, options) {
    const response = await fetch('/api/admin' + path, { ...options, headers: { Authorization: 'Bearer ' + token, ...(options && options.body ? { 'Content-Type': 'application/json' } : {}) } });
    const body = await response.json().catch(() => null);

    if (!response.ok) {
      throw new Error({ 400: 'Pedido inválido. Confira o número e o plano.', 401: 'Senha incorreta.', 404: 'Não encontrei uma conta com esse número.', 429: 'Muitas tentativas. Espere alguns minutos.' }[response.status] || 'Não consegui falar com o servidor.');
    }

    return body;
  }

  function show(data) {
    const totals = data.metricas.totais;
    const tiles = [
      [number(totals.contasAtivas), 'contas ativas'], [number(totals.contasNovas), 'contas novas'], [number(totals.mensagens), 'mensagens'],
      [number(totals.respostasIa), 'respostas da IA'], [number(totals.importacoes), 'importações'], [number(totals.exportacoes), 'exportações'],
    ];

    if (data.ia) tiles.push([money(data.ia.gastoBrl), 'IA no mês, de ' + money(data.ia.tetoBrl)]);

    $('tiles').replaceChildren(...tiles.map(([value, label]) => {
      const tile = el('div', '', 'card tile');

      tile.append(el('b', value), el('span', label));

      return tile;
    }));
    $('periodo').textContent = 'De ' + day(data.metricas.periodo.de) + ' a ' + day(data.metricas.periodo.ate) + '.';
    $('dias').replaceChildren(...[...data.metricas.dias].reverse().map((item) => row([day(item.dia), number(item.contasAtivas), number(item.contasNovas), number(item.mensagens), number(item.respostasIa), number(item.importacoes), number(item.exportacoes)])));
    $('semDias').hidden = data.metricas.dias.length > 0;
    showAi(data.qualidadeIa);
    $('estado').textContent = data.planos.ligado
      ? 'Planos ligados. Conta sem plano atribuído usa o plano ' + (data.planos.catalogo.find((plan) => plan.id === data.planos.padrao) || {}).nome + '.'
      : 'Planos desligados: nenhum limite de plano está valendo. Dá para atribuir planos desde já; eles passam a valer quando forem ligados.';
    $('planos').replaceChildren(...data.planos.catalogo.map((plan) => row([plan.nome, money(plan.precoCentavos / 100), number(plan.limites.bancos), number(plan.limites.exportacoesPorMes), number(plan.limites.ia.dailyCalls), number(data.planos.atribuidos[plan.id])])));
    $('plano').replaceChildren(...data.planos.catalogo.map((plan) => { const option = el('option', plan.nome); option.value = plan.id; return option; }));
    $('painel').hidden = false;
    $('entrada').hidden = true;
  }

  const sum = (counts) => Object.values(counts || {}).reduce((total, count) => total + Number(count || 0), 0);
  const seconds = (ms) => (ms === null ? '—' : (ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' s');
  const reasons = (counts) => Object.entries(counts || {}).sort((a, b) => b[1] - a[1]).map(([name, count]) => name.replaceAll('_', ' ') + ' ' + number(count)).join(', ') || '—';

  function showAi(ai) {
    $('ia').hidden = !ai || !(ai.modelos.length || ai.tarefas.length);

    if ($('ia').hidden) return;

    $('iaPeriodo').textContent = 'De ' + day(ai.periodo.de) + ' a ' + day(ai.periodo.ate) + '. Os tempos são aproximados: metade das respostas sai até o primeiro, 95 em cada 100 até o segundo.';
    $('modelos').replaceChildren(...ai.modelos.map((item) => row([
      item.modelo, number(item.chamadas), money(item.custo), seconds(item.p50Ms), seconds(item.p95Ms), number(item.tokens.entrada), number(item.tokens.cache), number(item.tokens.saida),
      reasons(item.erros), reasons({ ...item.descartadas, ...item.bloqueadas }),
    ])));
    $('tarefas').replaceChildren(...ai.tarefas.map((item) => row([
      item.tarefa, number(item.pedidos), seconds(item.p50Ms), seconds(item.p95Ms), number(item.reserva), number(item.repeticoes),
      number((item.qualidade.conferidas || 0) - (item.qualidade.aprovadas || 0)) + ' de ' + number(item.qualidade.conferidas), number(item.guardadas.acertos) + ' de ' + number(sum(item.guardadas)),
      reasons(item.semResposta),
    ])));
  }

  async function load() {
    show(await call('/metrics?days=' + $('janela').value));
  }

  function say(id, text, bad) {
    $(id).textContent = text;
    $(id).className = 'msg' + (bad ? ' bad' : '');
  }

  $('login').addEventListener('submit', async (event) => {
    event.preventDefault();
    token = $('senha').value;
    $('senha').value = '';
    say('erro', 'Carregando…');

    try {
      await load();
      say('erro', '');
    } catch (error) {
      token = '';
      say('erro', error.message, true);
    }
  });

  $('janela').addEventListener('change', () => load().catch((error) => say('aviso', error.message, true)));

  $('trocar').addEventListener('submit', async (event) => {
    event.preventDefault();
    say('aviso', 'Enviando…');

    try {
      const done = await call('/accounts/plan', { body: JSON.stringify({ phone: $('telefone').value, plan: $('plano').value }), method: 'PUT' });

      $('telefone').value = '';
      await load();
      say('aviso', 'Plano ' + done.plan.nome + ' atribuído. A troca aparece na atividade da conta.');
    } catch (error) {
      say('aviso', error.message, true);
    }
  });

  $('sair').addEventListener('click', () => {
    token = '';
    $('painel').hidden = true;
    $('entrada').hidden = false;
    $('senha').focus();
  });
})();
`;

function adminPage({ nonce }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>SalvaMoney · Operador</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>SalvaMoney · Operador</h1>
<p class="soft">Contagens do sistema e planos. Nenhum gasto, saldo, conversa ou telefone de cliente aparece aqui.</p>

<section id="entrada" class="card">
<form id="login">
<label>Senha do operador<input id="senha" type="password" autocomplete="off" required></label>
<button type="submit">Entrar</button>
</form>
<p id="erro" class="msg" role="status"></p>
<p class="soft">A senha fica só na memória desta aba. Ao recarregar a página, ela é pedida de novo.</p>
</section>

<section id="painel" hidden>
<form>
<label>Período<select id="janela"><option value="7">7 dias</option><option value="30" selected>30 dias</option><option value="90">90 dias</option></select></label>
<button id="sair" type="button">Sair</button>
</form>
<div id="tiles" class="tiles"></div>
<p id="periodo" class="soft"></p>

<h2>Por dia</h2>
<div class="card scroll">
<table>
<thead><tr><th>Dia</th><th>Contas ativas</th><th>Contas novas</th><th>Mensagens</th><th>Respostas da IA</th><th>Importações</th><th>Exportações</th></tr></thead>
<tbody id="dias"></tbody>
</table>
<p id="semDias" class="soft">Ainda não há contagens neste período.</p>
</div>

<div id="ia" hidden>
<h2>Inteligência artificial</h2>
<p id="iaPeriodo" class="soft"></p>
<div class="card scroll">
<table class="motivos dois">
<thead><tr><th>Modelo</th><th>Chamadas</th><th>Custo estimado</th><th>Tempo comum</th><th>Tempo pior</th><th>Tokens lidos</th><th>Lidos do cache</th><th>Tokens escritos</th><th>Erros</th><th>Descartadas ou bloqueadas</th></tr></thead>
<tbody id="modelos"></tbody>
</table>
</div>
<div class="card scroll">
<table class="motivos">
<thead><tr><th>Tarefa</th><th>Pedidos</th><th>Tempo comum</th><th>Tempo pior</th><th>Pelo modelo reserva</th><th>Repetições</th><th>Reprovadas na conferência</th><th>Respostas guardadas usadas</th><th>Sem resposta da IA</th></tr></thead>
<tbody id="tarefas"></tbody>
</table>
</div>
</div>

<h2>Planos</h2>
<p id="estado" class="soft"></p>
<div class="card scroll">
<table>
<thead><tr><th>Plano</th><th>Preço de referência</th><th>Bancos</th><th>Exportações por mês</th><th>Chamadas de IA por dia</th><th>Contas com o plano atribuído</th></tr></thead>
<tbody id="planos"></tbody>
</table>
</div>

<h2>Trocar o plano de uma conta</h2>
<div class="card">
<form id="trocar">
<label>WhatsApp da conta, com DDI e DDD<input id="telefone" inputmode="numeric" autocomplete="off" placeholder="5511999998888" required></label>
<label>Plano<select id="plano"></select></label>
<button type="submit">Atribuir plano</button>
</form>
<p id="aviso" class="msg" role="status"></p>
<p class="soft">Atribuir um plano não cobra ninguém: não há pagamento ligado a este sistema. A troca fica registrada na atividade da conta, onde a pessoa pode ver.</p>
</div>
</section>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

module.exports = { adminCsp, adminPage };
