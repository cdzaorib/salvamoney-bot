'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { safeKey } = require('../pluggy/transaction-mapper');
const { normalizeAccessTag } = require('../services/user-service');
const { NEEDS_USER_STATUS, UNVERIFIED_STATUS, addDays } = require('./bank-sync-service');
const { MESES } = require('./date-utils');
const { formatCents, formatMoney, normalizedCommand, toCents } = require('./finance-utils');
const { sessionTag, userPath } = require('./user-data');
const { localDateParts } = require('./weekly-report-scheduler');

// Conexão bancária (Open Finance via Pluggy): comandos do WhatsApp, link de
// conexão, avisos e limpeza. O bot só lê dados; nunca movimenta dinheiro.

const CONSENT_VERSION = 'bancos-v1';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;
const MAX_ITEMS = 5;
const MANUAL_SYNC_COOLDOWN_MS = 60 * 1000;
const REFRESH_AFTER_MS = 12 * 60 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 60 * 60 * 1000;
const NOTICE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const SALARY_NOTICE_DAYS = 3;
const EVENT_MEMORY = 500;
// Depois de gerar o link, por quanto tempo uma conexão nova pode entrar pelo webhook
// (caso a pessoa feche a página antes de ela avisar o bot).
const ADOPT_EXTRA_MS = 60 * 60 * 1000;
// Resumo pedido há pouco pelo usuário sai na hora, mesmo fora do horário de avisos.
const ANNOUNCE_DIRECT_MS = 2 * 60 * 60 * 1000;
// Com o link aberto, a pessoa ganha este tempo para concluir os passos no banco.
const LINK_OPEN_EXTRA_MS = 30 * 60 * 1000;
const OPAQUE_USER_PATTERN = /^[a-f0-9]{40}$/;
const ADOPT_EVENTS = new Set(['item/created', 'item/updated', 'item/login_succeeded']);
const STATEMENT_LINES = 12;
const UNAVAILABLE_MESSAGE = 'A conexão com bancos ainda não está disponível por aqui. Enquanto isso, você pode registrar seus gastos por mensagem.';
const NO_BANK_MESSAGE = 'Você ainda não tem banco conectado. Para conectar: _conectar banco_';
const INVESTMENT_LABELS = {
  COE: 'COE',
  EQUITY: 'Ações e renda variável',
  ETF: 'ETFs',
  FIXED_INCOME: 'Renda fixa',
  MUTUAL_FUND: 'Fundos',
  OTHER: 'Outros',
  SECURITY: 'Previdência',
};

function parseBankCommand(text) {
  const command = normalizedCommand(text);
  let match;

  if (/^(?:quero\s+|como\s+(?:faco\s+(?:para|pra)\s+)?)?(?:conectar|conecto|vincular|vinculo|integrar)\s+(?:(?:o|a|um|uma|outro|outra|mais um|mais uma)\s+)?(?:(?:meu|minha)\s+)?(?:banco|conta bancaria|conta do banco|conta corrente|cartao do banco|open finance|openfinance)(?:\s+.*)?$/.test(command)) {
    return { action: 'connect' };
  }

  if (/^(como funciona (a conexao com |conectar )?(o |meu )?banco|(e|eh) seguro conectar( o| meu)? banco|conectar( o| meu)? banco (e|eh) seguro)$/.test(command)) {
    return { action: 'info' };
  }

  if (/^(meus bancos|bancos conectados|minhas conexoes( bancarias)?|contas conectadas|status d[oe]s? bancos?|meu banco)$/.test(command)) {
    return { action: 'list' };
  }

  if (/^(saldo bancario|saldo (do|no|dos|nos) bancos?|saldo (da|das|na|nas|em) contas?|minhas contas|contas bancarias|quanto (eu )?tenho (na conta|no banco|em conta|nos bancos|nas contas)|ver saldo (do banco|da conta)|saldo real)$/.test(command)) {
    return { action: 'balance' };
  }

  if (/^(meus investimentos|investimentos conectados|minha carteira|carteira de investimentos|quanto (eu )?tenho investido|meu patrimonio)$/.test(command)) {
    return { action: 'investments' };
  }

  if (/^(extrato bancario|extrato (do|dos) bancos?|extrato da conta|ultimas transacoes|ultimos lancamentos|ultimas movimentacoes|(lancamentos|movimentacoes|transacoes) (do|dos) bancos?)$/.test(command)) {
    return { action: 'statement' };
  }

  if (/^(fatura do cartao|minha fatura|fatura atual|limite do cartao|meu limite|limite disponivel|limite dos cartoes|cartoes (do banco|conectados))$/.test(command)) {
    return { action: 'cards' };
  }

  if (/^(?:sincronizar|atualizar)\s+(?:(?:o|os|meu|meus|minha|minhas)\s+)?(?:bancos?|contas?|saldo bancario|extrato bancario)$/.test(command)) {
    return { action: 'sync' };
  }

  match = command.match(/^(?:reconectar|reautenticar|refazer conexao|atualizar conexao)(?:\s+(?:(?:o|do|com o|meu)\s+)?(?:banco|conexao))?(?:\s+(.+))?$/);

  if (match) {
    return { action: 'reconnect', target: match[1] || '' };
  }

  match = command.match(/^(?:desconectar|desvincular|remover|excluir|apagar)\s+(?:(?:o|os|a|meu|meus|minha)\s+)?(?:bancos?|conta bancaria|conexao bancaria|conexoes bancarias|open finance)(?:\s+(.+))?$/);

  if (match) {
    const rest = match[1] || '';
    const wipe = /\b(?:e\s+)?apagar\s+(?:os\s+|meus\s+)?(?:lancamentos|gastos|historico|tudo)\b/.test(rest);

    return {
      action: 'disconnect',
      all: /^bancos\b|\btodos\b/.test(command.replace(/^\S+\s+(?:(?:o|os|a|meu|meus|minha)\s+)?/, '')),
      target: rest.replace(/\b(?:e\s+)?apagar\s+(?:os\s+|meus\s+)?(?:lancamentos|gastos|historico|tudo)\b/, '').replace(/\btodos\b/, '').trim(),
      wipe,
    };
  }

  if (/^(?:parar de importar|nao importar|desativar importacao|pausar importacao)(?:\s+(?:de\s+|dos\s+|os\s+)?(?:lancamentos|gastos|transacoes))?(?:\s+do\s+banco)?$/.test(command)) {
    return { action: 'import', enabled: false };
  }

  if (/^(?:voltar a importar|ativar importacao|retomar importacao|importar)(?:\s+(?:de\s+|dos\s+|os\s+)?(?:lancamentos|gastos|transacoes))?(?:\s+do\s+banco)?$/.test(command) && command !== 'importar') {
    return { action: 'import', enabled: true };
  }

  return null;
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function shortDate(iso) {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);

  return match ? `${match[3]}/${match[2]}` : '';
}

function money(value) {
  return value === null || value === undefined ? 'sem valor informado' : formatMoney(value);
}

function statusLabel(status) {
  if (status === 'UPDATED') {
    return '✅ ok';
  }

  if (status === 'OUTDATED') {
    return '⚠️ a última atualização falhou';
  }

  if (status === 'UPDATING' || status === 'MERGING') {
    return '⏳ atualizando';
  }

  if (status === 'LOGIN_ERROR') {
    return '⚠️ precisa reconectar';
  }

  if (status === 'WAITING_USER_INPUT' || status === 'WAITING_USER_ACTION') {
    return '⚠️ aguardando você no banco';
  }

  if (status === 'REMOVIDO') {
    return '❌ conexão encerrada';
  }

  if (status === UNVERIFIED_STATUS) {
    return '❌ não reconhecida, conecte de novo';
  }

  return '⏳ aguardando o banco';
}

function accountLine(account) {
  const suffix = account.final ? ` •••${account.final}` : '';

  if (account.tipo !== 'CREDIT') {
    return `💰 ${account.nome}${suffix}: ${money(account.saldo)}`;
  }

  const parts = [`fatura ${money(account.saldo)}`];

  if (account.limiteDisponivel !== null && account.limiteDisponivel !== undefined) {
    parts.push(`disponível ${formatMoney(account.limiteDisponivel)}`);
  }

  if (account.vencimento) {
    parts.push(`vence ${shortDate(account.vencimento)}`);
  }

  return `💳 ${account.nome}${suffix}: ${parts.join(' · ')}`;
}

function createBankService({
  config,
  dateUtils,
  db,
  features = {},
  firebaseOps,
  logger = console,
  notify,
  now = () => new Date(),
  pluggyClient,
  syncService,
  userData,
}) {
  const settings = config?.pluggy || {};
  const { ref, update } = firebaseOps;
  const lastManualSync = new Map();
  const seenEvents = new Set();

  function available() {
    return Boolean(features.bankSync && pluggyClient?.isConfigured?.() && config?.publicBaseUrl && config?.appSecret);
  }

  function webhookUrl() {
    // Sem segredo nem token o webhook recusaria tudo: nesse caso vale só a sincronização periódica.
    if (!settings.webhookSecret && !settings.webhookToken) {
      return undefined;
    }

    const base = `${config.publicBaseUrl}/webhook/pluggy`;

    return settings.webhookToken ? `${base}?token=${encodeURIComponent(settings.webhookToken)}` : base;
  }

  function itemsOf(data) {
    return Object.entries(data?.itens || {})
      .filter(([, item]) => item)
      .map(([id, item]) => ({ ...item, id, nome: item.conector?.nome || 'Banco' }))
      .sort((a, b) => String(a.conectadoEm || '').localeCompare(String(b.conectadoEm || '')));
  }

  function accountsOf(data, itemId = null) {
    return Object.entries(data?.contas || {})
      .filter(([, account]) => account && (!itemId || account.itemId === itemId))
      .map(([id, account]) => ({ ...account, id }))
      .sort((a, b) => (a.tipo === b.tipo ? String(a.nome).localeCompare(String(b.nome)) : a.tipo === 'BANK' ? -1 : 1));
  }

  function investmentsOf(data) {
    return Object.entries(data?.investimentos || {})
      .filter(([, investment]) => investment && Number(investment.saldo) > 0)
      .map(([id, investment]) => ({ ...investment, id }));
  }

  function agoLabel(iso) {
    const time = Date.parse(iso || '');

    if (!Number.isFinite(time)) {
      return 'ainda não sincronizado';
    }

    const hours = Math.floor((now().getTime() - time) / 3600000);

    if (hours < 1) {
      return 'atualizado agora há pouco';
    }

    return hours < 24 ? `atualizado há ${hours} h` : `atualizado há ${Math.floor(hours / 24)} dia(s)`;
  }

  function withinSendingWindow() {
    const { hour } = localDateParts(now(), config?.timeZone || 'America/Sao_Paulo');

    return hour >= (config?.schedulers?.reminderHour ?? 9) && hour < (config?.schedulers?.quietHourStart ?? 21);
  }

  async function sendToUser(tag, message) {
    const contact = await userData.getContact(tag);

    return contact?.phone && typeof notify === 'function' ? await notify(contact.phone, message) : false;
  }

  // Avisos fora do horário ficam guardados e saem no próximo horário permitido.
  async function announce(tag, message, { direct = false, proactive = false } = {}) {
    if (proactive) {
      if (!features.proactive) {
        return false;
      }

      const reminders = await userData.readChild(tag, 'preferencias/lembretes');

      if (reminders?.silenciados === true) {
        return false;
      }
    }

    if (direct || withinSendingWindow()) {
      return await sendToUser(tag, message);
    }

    const id = `n${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    await update(ref(db), { [`bankNotices/${tag}/${id}`]: { criadoEm: now().toISOString(), texto: message } });

    return 'queued';
  }

  function hintLine(current = '') {
    const hints = ['_saldo bancário_', '_extrato bancário_'].filter((hint) => hint !== `_${current}_`);

    if (features.insights) {
      hints.unshift('_raio-x_');
    }

    if (features.salaryPlan) {
      hints.push('_plano do salário_');
    }

    return `Veja: ${hints.join(' · ')}`;
  }

  function consentNotice() {
    return [
      '🏦 *Conectar seu banco (Open Finance)*',
      '',
      'Como funciona:',
      '• A conexão é feita pela Pluggy, em uma página segura. A senha do banco é digitada no ambiente da Pluggy: o SalvaMoney não recebe nem guarda.',
      '• O SalvaMoney só lê: saldo, lançamentos, limite e fatura do cartão e investimentos. Por aqui não dá para movimentar seu dinheiro.',
      '• Os lançamentos do banco entram no seu histórico como gastos e entradas, para o raio-x e o plano do salário usarem valores reais.',
      '• Guardo o necessário: nome do banco, final da conta, saldos e lançamentos. A IA, se você ativou, recebe só totais por categoria.',
      '• Você sai quando quiser com _desconectar banco_.',
    ].join('\n');
  }

  function linkTtlMinutes() {
    return Math.min(Math.max(Number(settings.linkTtlMinutes) || 20, 5), 120);
  }

  async function createLink(tag, { itemId = null } = {}) {
    const token = randomBytes(32).toString('base64url');
    const ttlMinutes = linkTtlMinutes();
    const expiresAt = now().getTime() + ttlMinutes * 60000;

    // Só o hash do token fica guardado: quem lê o banco de dados não consegue montar o link.
    await update(ref(db), {
      [`bankLinks/${hashToken(token)}`]: {
        criadoEm: now().toISOString(),
        expiraEm: new Date(expiresAt).toISOString(),
        itemId,
        tag,
      },
      // Permite reconhecer, pelo webhook, uma conexão criada com o token desta pessoa.
      [`pluggyUsers/${syncService.userId(tag)}`]: {
        aguardandoAte: new Date(expiresAt + ADOPT_EXTRA_MS).toISOString(),
        tag,
      },
    });

    return { ttlMinutes, url: `${config.publicBaseUrl}/banco/conectar#t=${token}` };
  }

  async function linkMessage(tag, { itemId = null, name = null } = {}) {
    const link = await createLink(tag, { itemId });

    return [
      itemId ? `🔗 Link para reconectar ${name || 'o banco'}:` : '🔗 Seu link para conectar o banco:',
      link.url,
      '',
      `Vale por ${link.ttlMinutes} minutos e só pode ser usado uma vez. Não compartilhe com ninguém.`,
      'Abra, escolha o banco e siga os passos. Quando terminar, eu aviso aqui e já trago seus dados.',
    ].join('\n');
  }

  async function resolveLink(token) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      return null;
    }

    const hash = hashToken(token);
    const link = await userData.read(`bankLinks/${hash}`);
    const tag = normalizeAccessTag(link?.tag);

    if (!link || !tag) {
      return null;
    }

    if (!(Date.parse(link.expiraEm) > now().getTime())) {
      await update(ref(db), { [`bankLinks/${hash}`]: null });

      return null;
    }

    return {
      createdAt: Date.parse(link.criadoEm) || now().getTime(),
      expiresAt: Date.parse(link.expiraEm),
      hash,
      itemId: link.itemId ? safeKey(link.itemId) : null,
      tag,
    };
  }

  // O link precisa ser aberto dentro do prazo; depois de aberto, ganha um tempo extra
  // (limitado) para a pessoa terminar a autorização no banco sem perder a conexão.
  async function extendOpenedLink(link) {
    const cap = link.createdAt + linkTtlMinutes() * 60000 + LINK_OPEN_EXTRA_MS;
    const wanted = Math.min(cap, now().getTime() + LINK_OPEN_EXTRA_MS);

    if (wanted > link.expiresAt) {
      await update(ref(db), {
        [`bankLinks/${link.hash}/expiraEm`]: new Date(wanted).toISOString(),
        [`pluggyUsers/${syncService.userId(link.tag)}`]: { aguardandoAte: new Date(wanted + ADOPT_EXTRA_MS).toISOString(), tag: link.tag },
      });
    }
  }

  // Chamado pela página de conexão: troca o link de uso único por um token do widget.
  async function connectToken(token) {
    if (!available()) {
      return { error: 'indisponivel', status: 503 };
    }

    const link = await resolveLink(token);

    if (!link) {
      return { error: 'link_invalido', status: 410 };
    }

    try {
      const accessToken = await pluggyClient.createConnectToken({
        clientUserId: syncService.userId(link.tag),
        itemId: link.itemId || undefined,
        webhookUrl: webhookUrl(),
      });
      const contact = await userData.getContact(link.tag);

      await extendOpenedLink(link);

      return {
        accessToken,
        includeSandbox: settings.includeSandbox === true,
        nome: contact?.firstName || null,
        updateItem: link.itemId || null,
      };
    } catch (err) {
      logger.warn?.(`[banco] falha ao criar token de conexão: ${err.code || 'erro'}.`);

      return { error: 'pluggy_indisponivel', status: 502 };
    }
  }

  // Chamado pela página depois que o widget conclui: registra a conexão do usuário do link.
  async function registerItem(token, itemId) {
    if (!available()) {
      return { error: 'indisponivel', status: 503 };
    }

    const link = await resolveLink(token);

    if (!link) {
      return { error: 'link_invalido', status: 410 };
    }

    const id = safeKey(itemId);

    if (!id || !/^[A-Za-z0-9-]{6,80}$/.test(id) || (link.itemId && link.itemId !== id)) {
      return { error: 'item_invalido', status: 400 };
    }

    let item;

    try {
      item = await pluggyClient.getItem(id);
    } catch (err) {
      logger.warn?.(`[banco] falha ao consultar conexão: ${err.code || 'erro'}.`);

      return err.code === 'not_found' || err.code === 'invalid_id'
        ? { error: 'item_invalido', status: 400 }
        : { error: 'pluggy_indisponivel', status: 502 };
    }

    const owner = await userData.read(`pluggyItems/${id}`);

    // A conexão precisa ter sido criada com o token deste usuário e não pode ser de outra conta.
    if (!syncService.ownsItem(link.tag, item) || (owner?.tag && normalizeAccessTag(owner.tag) !== link.tag)) {
      logger.warn?.('[banco] registro de conexão recusado.');

      return { error: 'item_nao_autorizado', status: 403 };
    }

    const data = await syncService.bankData(link.tag);
    const known = Boolean(data.itens?.[id]);

    if (!known && itemsOf(data).length >= MAX_ITEMS) {
      return { error: 'limite_de_conexoes', status: 409 };
    }

    // Conexão que já entrou pelo webhook não precisa de um segundo resumo.
    const name = await storeItem(link.tag, id, item, {
      announce: !known || Boolean(link.itemId),
      extra: { [`bankLinks/${link.hash}`]: null },
      known,
    });

    return { banco: name, itemId: id, ok: true, tag: link.tag };
  }

  async function storeItem(tag, id, item, { announce: wantsSummary = true, extra = {}, known = false } = {}) {
    const base = `${userPath(tag)}/bancos/itens/${id}`;
    const timestamp = now().toISOString();
    const name = String(item.connector?.name || 'Banco').slice(0, 60);
    const multipath = {
      ...extra,
      [`${base}/atualizadoEm`]: timestamp,
      [`${base}/conector`]: { id: item.connector?.id ?? null, nome: name },
      [`${base}/status`]: String(item.status || ''),
      [`pluggyItems/${id}/tag`]: tag,
      [`pluggyItems/${id}/verificadoEm`]: timestamp,
    };

    if (wantsSummary) {
      multipath[`${base}/avisar`] = true;
      multipath[`${base}/avisarDesde`] = timestamp;
    }

    if (!known) {
      multipath[`${base}/conectadoEm`] = timestamp;
      multipath[`pluggyItems/${id}/criadoEm`] = timestamp;
    }

    await update(ref(db), multipath);

    return name;
  }

  // Plano B do registro: a página não avisou (aba fechada, volta do app do banco em outra
  // janela), mas o webhook chegou. Só vale para quem pediu um link há pouco, já aceitou o
  // aviso de conexão e é o dono do token com que a conexão foi criada.
  async function adoptItem(itemId) {
    if (!available()) {
      return null;
    }

    let item;

    try {
      item = await pluggyClient.getItem(itemId);
    } catch (err) {
      return null;
    }

    const opaqueId = typeof item?.clientUserId === 'string' && OPAQUE_USER_PATTERN.test(item.clientUserId) ? item.clientUserId : null;

    if (!opaqueId) {
      return null;
    }

    const waiting = await userData.read(`pluggyUsers/${opaqueId}`);
    const tag = normalizeAccessTag(waiting?.tag);

    if (!tag || !(Date.parse(waiting.aguardandoAte) > now().getTime()) || !syncService.ownsItem(tag, item)) {
      return null;
    }

    const [data, pendingDelete] = await Promise.all([syncService.bankData(tag), userData.read(`pluggyPendingDeletes/${itemId}`)]);

    // Conexão que a pessoa mandou desconectar (exclusão ainda na fila) não volta sozinha.
    if (pendingDelete || !data.consentimento?.aceitoEm || data.itens?.[itemId] || itemsOf(data).length >= MAX_ITEMS) {
      return null;
    }

    await storeItem(tag, itemId, item);
    logger.info?.('[banco] conexão registrada pelo webhook.');

    return tag;
  }

  async function monthBankTotals(tag) {
    const month = dateUtils.monthKey(now());
    const [gastos, entradas] = await Promise.all([
      userData.readChild(tag, `gastos/${month}`),
      userData.readChild(tag, `entradas/${month}`),
    ]);
    const fromBank = (record) => record && (record.origem === 'banco' || record.bancoTransacaoId);

    return {
      inCents: Object.values(entradas || {}).filter(fromBank).reduce((sum, entry) => sum + toCents(entry.valor), 0),
      // Numa divisão com amigos, o que saiu da conta foi o valor cheio.
      outCents: Object.values(gastos || {}).filter(fromBank).reduce((sum, expense) => sum + toCents(expense.valorBruto ?? expense.value), 0),
    };
  }

  function importLines(result, data) {
    const imported = result.imported;
    const lines = [];

    if (!result.importEnabled) {
      return ['A importação de lançamentos está desligada: mostro só saldos. Para ligar: _importar lançamentos_'];
    }

    if (imported.expenses || imported.incomes) {
      const parts = [];

      if (imported.expenses) {
        parts.push(`${imported.expenses} gasto(s) (${formatCents(imported.expenseCents)})`);
      }

      if (imported.incomes) {
        parts.push(`${imported.incomes} entrada(s) (${formatCents(imported.incomeCents)})`);
      }

      lines.push(`📥 ${result.first ? `Importei desde ${shortDate(result.importedFrom)}` : 'Novos lançamentos'}: ${parts.join(' e ')}.`);
    } else {
      lines.push(result.first ? '📥 Nenhum lançamento novo para importar por enquanto.' : '📥 Nenhum lançamento novo.');
    }

    if (imported.reconciled) {
      lines.push(`🔗 ${imported.reconciled} já estava(m) registrado(s) por você: mantive os seus e não dupliquei.`);
    }

    if (result.first && imported.billPayments && !accountsOf(data).some((account) => account.tipo === 'CREDIT')) {
      lines.push(`💳 Vi pagamento de fatura de cartão (${formatCents(imported.billPaymentCents)}), mas o cartão não está conectado: as compras dele não aparecem aqui. Conecte o cartão com _conectar banco_ ou registre as compras por mensagem.`);
    }

    if (result.first) {
      lines.push('ℹ️ Pagamento de fatura, transferência entre suas contas e aplicações não contam como gasto.');
    }

    return lines;
  }

  function syncSummaryMessage(result, data) {
    const accounts = result.accounts || [];

    return [
      result.first ? `🏦 *${result.connectorName} conectado!*` : `🏦 *${result.connectorName} atualizado*`,
      '',
      ...(accounts.length ? accounts.map(accountLine) : ['Nenhuma conta informada pelo banco.']),
      '',
      ...importLines(result, data),
      result.investments ? `📈 ${result.investments} investimento(s) encontrado(s): _meus investimentos_` : '',
      '',
      hintLine(),
    ].filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== '')).join('\n').trim();
  }

  function salaryNotice(salary) {
    return [
      `💰 Caiu ${formatMoney(salary.valor)} na sua conta${salary.provavel ? ' (parece ser o seu salário)' : ' (salário)'}.`,
      'Quer decidir o destino dele antes de gastar? Envie: _plano do salário_',
    ].join('\n');
  }

  async function markChecked(itemId) {
    await update(ref(db), { [`pluggyItems/${itemId}/verificadoEm`]: now().toISOString() });
  }

  // Sincroniza uma conexão e avisa o usuário do que importa. "direct" indica que o
  // usuário acabou de pedir (conectou ou mandou sincronizar): responde na hora.
  async function syncAndNotify(tag, itemId, { direct = false } = {}) {
    let result;

    try {
      result = await syncService.syncItem(tag, itemId, { direct });
    } catch (err) {
      logger.warn?.(`[banco] falha ao sincronizar: ${err.code || 'erro'}.`);
      await markChecked(itemId).catch(() => null);

      if (direct) {
        await sendToUser(tag, 'Sua conexão foi criada, mas não consegui buscar os dados agora. Vou tentar de novo sozinho; se preferir, envie: _sincronizar banco_');
      }

      return { state: 'error' };
    }

    if (result.state === 'unknown') {
      // Índice apontando para uma conexão que não está na conta deste usuário.
      await update(ref(db), { [`pluggyItems/${itemId}`]: null });

      return result;
    }

    await markChecked(itemId);

    // Outro pedido da mesma rodada (webhook e página ao mesmo tempo) já cuida dos avisos.
    if (result.joined) {
      return result;
    }

    if (result.state === 'forbidden') {
      // A conexão continua na conta, marcada como não reconhecida, e volta sozinha se a
      // configuração for corrigida. A pessoa é avisada uma vez.
      if (result.previousStatus !== UNVERIFIED_STATUS) {
        await announce(tag, unverifiedMessage(result.connectorName || 'seu banco'), { direct, proactive: !direct });
      }

      return result;
    }

    const name = result.connectorName || 'seu banco';
    const requestedRecently = result.announce && Date.parse(result.announceSince || '') > now().getTime() - ANNOUNCE_DIRECT_MS;

    direct = direct || result.direct === true || requestedRecently;

    if (result.state === 'ok') {
      const data = await syncService.bankData(tag);

      if (result.first || result.announce) {
        await announce(tag, syncSummaryMessage(result, data), { direct });
      } else if (features.salaryPlan) {
        const limit = addDays(dateUtils.todayIso(now()), -SALARY_NOTICE_DAYS);
        const salary = result.imported.salaries.filter((entry) => entry.data >= limit).sort((a, b) => b.valor - a.valor)[0];

        if (salary) {
          await announce(tag, salaryNotice(salary), { proactive: true });
        }
      }
    } else if (result.state === 'waiting' && direct) {
      await sendToUser(tag, `🏦 Conexão com ${name} criada ✅ O banco ainda está enviando os dados; aviso aqui assim que chegarem.`);
    } else if (result.state === 'needs_user' && (direct || result.previousStatus !== result.status)) {
      await announce(tag, [
        `⚠️ A conexão com ${name} precisa de atenção: o banco pediu uma nova autenticação.`,
        'Para voltar a receber seus dados, envie: _reconectar banco_',
      ].join('\n'), { direct, proactive: !direct });
    } else if (result.state === 'removed') {
      await syncService.removeItemData(tag, itemId, { keepHistory: true });

      if (result.previousStatus !== 'REMOVIDO') {
        await announce(tag, [
          `A conexão com ${name} foi encerrada (no banco ou na Pluggy).`,
          'Os lançamentos já importados continuam aqui. Para conectar de novo: _conectar banco_',
        ].join('\n'), { direct, proactive: !direct });
      }
    }

    return result;
  }

  function unverifiedMessage(name) {
    return [
      `⚠️ Não consegui confirmar que a conexão com ${name} é sua, então parei de atualizá-la.`,
      'Os lançamentos já importados continuam aqui. Para voltar a receber os dados:',
      `1. _desconectar banco ${name}_`,
      '2. _conectar banco_',
    ].join('\n');
  }

  async function balanceMessage(tag, data) {
    const items = itemsOf(data);
    const lines = ['🏦 *Suas contas conectadas*'];
    const accounts = accountsOf(data);

    items.forEach((item) => {
      const itemAccounts = accounts.filter((account) => account.itemId === item.id);

      lines.push('', `*${item.nome}* · ${NEEDS_USER_STATUS.has(item.status) || item.status === 'OUTDATED' || item.status === UNVERIFIED_STATUS ? statusLabel(item.status) : agoLabel(item.ultimaSincronizacao)}`);
      lines.push(...(itemAccounts.length ? itemAccounts.map(accountLine) : ['Sem contas informadas ainda.']));
    });

    const bankCents = accounts.filter((account) => account.tipo !== 'CREDIT').reduce((sum, account) => sum + toCents(account.saldo), 0);
    const cardCents = accounts.filter((account) => account.tipo === 'CREDIT').reduce((sum, account) => sum + toCents(account.saldo), 0);
    const investedCents = investmentsOf(data).reduce((sum, investment) => sum + toCents(investment.saldo), 0);
    const totals = await monthBankTotals(tag);

    lines.push('', `Total em conta: *${formatCents(bankCents)}*`);

    if (cardCents) {
      lines.push(`Faturas em aberto: ${formatCents(cardCents)}`);
    }

    if (investedCents) {
      lines.push(`Investimentos: ${formatCents(investedCents)} (_meus investimentos_)`);
    }

    if (totals.inCents || totals.outCents) {
      const month = MESES[Number(dateUtils.dateParts(now()).month) - 1];

      lines.push('', `📅 ${month} pelo banco: entraram ${formatCents(totals.inCents)} · saíram ${formatCents(totals.outCents)}`);
    }

    lines.push('', hintLine('saldo bancário'));

    return lines.join('\n');
  }

  function listMessage(data) {
    const items = itemsOf(data);
    const importing = settings.importExpenses !== false && data.preferencias?.importarLancamentos !== false;

    return [
      '🏦 *Bancos conectados*',
      ...items.map((item, index) => {
        const count = accountsOf(data, item.id).length;
        const attention = NEEDS_USER_STATUS.has(item.status)
          ? ` (_reconectar banco ${item.nome}_)`
          : item.status === UNVERIFIED_STATUS ? ` (_desconectar banco ${item.nome}_ e depois _conectar banco_)` : '';

        return `${index + 1}. ${item.nome} — ${statusLabel(item.status)}${attention} · ${count} conta(s) · ${agoLabel(item.ultimaSincronizacao)}`;
      }),
      '',
      `Importação de lançamentos: ${importing ? 'ligada (_parar de importar_)' : 'desligada (_importar lançamentos_)'}`,
      'Comandos: _saldo bancário_ · _extrato bancário_ · _minha fatura_ · _meus investimentos_ · _sincronizar banco_ · _desconectar banco_',
    ].join('\n');
  }

  function investmentsMessage(data) {
    const investments = investmentsOf(data);

    if (!investments.length) {
      return 'Não encontrei investimentos nas contas conectadas. Se você investe em outra instituição, conecte com: _conectar banco_';
    }

    const totalCents = investments.reduce((sum, investment) => sum + toCents(investment.saldo), 0);
    const groups = {};

    investments.forEach((investment) => {
      const label = INVESTMENT_LABELS[investment.tipo] || INVESTMENT_LABELS.OTHER;

      (groups[label] ||= []).push(investment);
    });

    const lines = ['📈 *Seus investimentos conectados*', `Total: *${formatCents(totalCents)}*`];

    Object.entries(groups)
      .map(([label, list]) => ({ cents: list.reduce((sum, investment) => sum + toCents(investment.saldo), 0), label, list }))
      .sort((a, b) => b.cents - a.cents)
      .forEach((group) => {
        lines.push('', `*${group.label}*: ${formatCents(group.cents)} (${Math.round((group.cents / totalCents) * 100)}%)`);
        group.list
          .sort((a, b) => Number(b.saldo) - Number(a.saldo))
          .slice(0, 5)
          .forEach((investment) => {
            const rate = investment.taxa && investment.indexador ? ` · ${investment.taxa}% ${investment.indexador}` : '';
            const due = investment.vencimento ? ` · vence ${shortDate(investment.vencimento)}/${String(investment.vencimento).slice(0, 4)}` : '';

            lines.push(`• ${investment.nome}: ${formatMoney(investment.saldo)}${rate}${due}`);
          });

        if (group.list.length > 5) {
          lines.push(`• e mais ${group.list.length - 5}`);
        }
      });

    lines.push('', features.advisor
      ? 'Para ver se essa divisão combina com seus objetivos: _meu plano_'
      : 'Valores informados pela instituição na última atualização.');

    return lines.join('\n');
  }

  function cardsMessage(data) {
    const cards = accountsOf(data).filter((account) => account.tipo === 'CREDIT');

    if (!cards.length) {
      return 'Não há cartão de crédito nas conexões atuais. Para incluir o cartão: _conectar banco_';
    }

    const lines = ['💳 *Cartões conectados*'];

    cards.forEach((card) => {
      lines.push('', `*${card.nome}${card.final ? ` •••${card.final}` : ''}*`, `Fatura atual: ${money(card.saldo)}`);

      if (card.limite !== null && card.limite !== undefined) {
        const available = card.limiteDisponivel !== null && card.limiteDisponivel !== undefined ? ` · disponível ${formatMoney(card.limiteDisponivel)}` : '';

        lines.push(`Limite: ${formatMoney(card.limite)}${available}`);
      }

      const dates = [card.fechamento ? `fecha ${shortDate(card.fechamento)}` : '', card.vencimento ? `vence ${shortDate(card.vencimento)}` : ''].filter(Boolean);

      if (dates.length) {
        lines.push(`Datas: ${dates.join(' · ')}`);
      }

      if (card.pagamentoMinimo) {
        lines.push(`Pagamento mínimo: ${formatMoney(card.pagamentoMinimo)} — pagar só o mínimo joga o resto no rotativo, o crédito mais caro que existe.`);
      }
    });

    return lines.join('\n');
  }

  async function statementMessage(tag) {
    const today = dateUtils.todayIso(now());
    const months = [...new Set([dateUtils.monthKey(now()), dateUtils.monthKey(new Date(`${addDays(today, -31)}T12:00:00.000Z`))])];
    const rows = [];

    for (const month of months) {
      const [gastos, entradas] = await Promise.all([
        userData.readChild(tag, `gastos/${month}`),
        userData.readChild(tag, `entradas/${month}`),
      ]);

      Object.values(gastos || {}).forEach((expense) => {
        if (expense && (expense.origem === 'banco' || expense.bancoTransacaoId)) {
          rows.push({ date: String(expense.date || '').slice(0, 10), label: `${expense.desc} (${expense.cat || 'Outros'})`, sign: '−', value: expense.valorBruto ?? expense.value });
        }
      });
      Object.values(entradas || {}).forEach((entry) => {
        if (entry && (entry.origem === 'banco' || entry.bancoTransacaoId)) {
          rows.push({ date: String(entry.data || '').slice(0, 10), label: entry.rotulo || 'entrada', sign: '+', value: entry.valor });
        }
      });
    }

    if (!rows.length) {
      return 'Ainda não há lançamentos do banco por aqui. Para buscar agora: _sincronizar banco_';
    }

    return [
      '🧾 *Últimos lançamentos do banco*',
      ...rows
        .sort((a, b) => b.date.localeCompare(a.date) || Number(b.value) - Number(a.value))
        .slice(0, STATEMENT_LINES)
        .map((row) => `${shortDate(row.date)} ${row.sign} ${formatMoney(row.value)} ${row.label}`),
      '',
      rows.length > STATEMENT_LINES ? `Mostrando ${STATEMENT_LINES} de ${rows.length}. O detalhe por categoria está em: ${features.insights ? '_raio-x_' : '_resumo_'}` : hintLine('extrato bancário'),
    ].join('\n');
  }

  async function syncNow(tag, data) {
    const last = lastManualSync.get(tag) || 0;

    if (now().getTime() - last < MANUAL_SYNC_COOLDOWN_MS) {
      return 'Acabei de sincronizar. Espere um minutinho antes de pedir de novo.';
    }

    lastManualSync.set(tag, now().getTime());

    const lines = [];

    for (const item of itemsOf(data)) {
      const dataAge = now().getTime() - (Date.parse(item.dadosAtualizadosEm || '') || 0);
      const lastRequest = Date.parse(item.atualizacaoPedidaEm || '') || 0;

      // Dados velhos: pede ao Pluggy uma coleta nova no banco (assíncrona, com limite de frequência).
      if (item.status === 'UPDATED' && dataAge > REFRESH_AFTER_MS && now().getTime() - lastRequest > REFRESH_COOLDOWN_MS) {
        try {
          await pluggyClient.refreshItem(item.id);
          await update(ref(db), {
            [`${userPath(tag)}/bancos/itens/${item.id}/atualizacaoPedidaEm`]: now().toISOString(),
            [`${userPath(tag)}/bancos/itens/${item.id}/avisar`]: true,
            [`${userPath(tag)}/bancos/itens/${item.id}/avisarDesde`]: now().toISOString(),
          });
          lines.push(`⏳ ${item.nome}: pedi dados novos ao banco. Aviso aqui quando chegarem.`);
          continue;
        } catch (err) {
          logger.warn?.(`[banco] falha ao pedir atualização: ${err.code || 'erro'}.`);
        }
      }

      let result;

      try {
        result = await syncService.syncItem(tag, item.id);
        await markChecked(item.id);
      } catch (err) {
        logger.warn?.(`[banco] falha ao sincronizar: ${err.code || 'erro'}.`);
        lines.push(`⚠️ ${item.nome}: não consegui falar com o banco agora. Tente de novo em alguns minutos.`);
        continue;
      }

      if (result.state === 'ok') {
        const imported = result.imported;
        const news = [];

        if (imported.expenses) {
          news.push(`${imported.expenses} gasto(s) novo(s) (${formatCents(imported.expenseCents)})`);
        }

        if (imported.incomes) {
          news.push(`${imported.incomes} entrada(s) (${formatCents(imported.incomeCents)})`);
        }

        if (imported.reconciled) {
          news.push(`${imported.reconciled} já registrado(s) por você`);
        }

        lines.push(`✅ ${item.nome}: ${news.length ? news.join(' · ') : 'nada novo'}.`);
      } else if (result.state === 'needs_user') {
        lines.push(`⚠️ ${item.nome}: o banco pediu nova autenticação. Envie: _reconectar banco ${item.nome}_`);
      } else if (result.state === 'removed') {
        await syncService.removeItemData(tag, item.id, { keepHistory: true });
        lines.push(`❌ ${item.nome}: a conexão foi encerrada. Para conectar de novo: _conectar banco_`);
      } else if (result.state === 'forbidden') {
        lines.push(`❌ ${item.nome}: não consegui confirmar que esta conexão é sua. Envie _desconectar banco ${item.nome}_ e depois _conectar banco_.`);
      } else {
        lines.push(`⏳ ${item.nome}: o banco ainda está atualizando os dados.`);
      }
    }

    return ['🔄 *Sincronização*', ...lines, '', hintLine()].join('\n');
  }

  function pickItems(items, command) {
    if (command.all || items.length === 1) {
      return items;
    }

    const target = String(command.target || '').trim();

    if (!target) {
      return null;
    }

    if (/^\d{1,2}$/.test(target)) {
      return items[Number(target) - 1] ? [items[Number(target) - 1]] : null;
    }

    const found = items.filter((item) => normalizedCommand(item.nome).includes(target));

    return found.length ? found : null;
  }

  async function connect(tag, { item = null } = {}) {
    if (!available()) {
      return UNAVAILABLE_MESSAGE;
    }

    const data = await syncService.bankData(tag);

    if (!item && itemsOf(data).length >= MAX_ITEMS) {
      return `Você já tem ${MAX_ITEMS} conexões, que é o limite. Para trocar, remova uma com: _desconectar banco_`;
    }

    if (data.consentimento?.versao !== CONSENT_VERSION) {
      return {
        message: [consentNotice(), '', 'Posso gerar seu link de conexão? Responda *sim* ou *não*.'].join('\n'),
        pendingAction: { itemId: item?.id || null, nome: item?.nome || null, tipo: 'bank_connect' },
      };
    }

    return await linkMessage(tag, { itemId: item?.id || null, name: item?.nome || null });
  }

  async function disconnectItems(tag, itemIds, { wipe = false } = {}) {
    const data = await syncService.bankData(tag);
    const items = itemsOf(data).filter((item) => itemIds.includes(item.id));
    const pending = {};
    let queued = 0;
    let removed = 0;

    for (const item of items) {
      try {
        await pluggyClient.deleteItem(item.id);
      } catch (err) {
        // A exclusão no Pluggy é tentada de novo pelo agendador até dar certo.
        logger.warn?.(`[banco] falha ao apagar conexão no Pluggy: ${err.code || 'erro'}.`);
        pending[`pluggyPendingDeletes/${item.id}`] = { criadoEm: now().toISOString() };
        queued += 1;
      }

      removed += (await syncService.removeItemData(tag, item.id, { keepHistory: !wipe })).removed;
    }

    const remaining = itemsOf(await syncService.bankData(tag));

    if (!remaining.length) {
      // Sem conexões: o consentimento deixa de valer e será pedido de novo.
      pending[`${userPath(tag)}/bancos/consentimento`] = null;
      pending[`${userPath(tag)}/bancos/contas`] = null;
      pending[`${userPath(tag)}/bancos/investimentos`] = null;
    }

    if (Object.keys(pending).length) {
      await update(ref(db), pending);
    }

    return { items, queued, removed };
  }

  async function executePending(session, pending) {
    const tag = sessionTag(session);

    if (pending.tipo === 'bank_connect') {
      if (!available()) {
        return UNAVAILABLE_MESSAGE;
      }

      await update(ref(db), {
        [`${userPath(tag)}/bancos/consentimento`]: { aceitoEm: now().toISOString(), versao: CONSENT_VERSION },
      });

      return await linkMessage(tag, { itemId: pending.itemId || null, name: pending.nome || null });
    }

    if (pending.tipo === 'bank_disconnect') {
      const { items, queued, removed } = await disconnectItems(tag, pending.itens || [], { wipe: pending.apagar === true });

      if (!items.length) {
        return 'Essa conexão já não existe. Nada foi alterado.';
      }

      return [
        `${items.map((item) => item.nome).join(', ')} desconectado ✅`,
        queued
          ? 'Os saldos guardados aqui foram apagados. A Pluggy não respondeu agora: o encerramento por lá ficou na fila e eu repito sozinho até concluir.'
          : 'A conexão foi encerrada na Pluggy e os saldos guardados aqui foram apagados.',
        pending.apagar === true
          ? `${removed} lançamento(s) importado(s) do banco também foram apagados.`
          : 'Os lançamentos já importados continuam no seu histórico.',
      ].join('\n');
    }

    return null;
  }

  async function process(session, text) {
    const command = parseBankCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);

    if (command.action === 'info') {
      return [consentNotice(), '', 'Para começar: _conectar banco_'].join('\n');
    }

    if (command.action === 'connect') {
      return await connect(tag);
    }

    const data = await syncService.bankData(tag);
    const items = itemsOf(data);

    if (command.action === 'import') {
      await update(ref(db), { [`${userPath(tag)}/bancos/preferencias/importarLancamentos`]: command.enabled });

      return command.enabled
        ? 'Importação ligada ✅ Os próximos lançamentos do banco entram como gastos e entradas.'
        : 'Importação desligada ✅ Continuo mostrando saldos, mas novos lançamentos do banco não entram no seu histórico. Para voltar: _importar lançamentos_';
    }

    if (!items.length) {
      return available() ? NO_BANK_MESSAGE : UNAVAILABLE_MESSAGE;
    }

    if (command.action === 'list') {
      return listMessage(data);
    }

    if (command.action === 'balance') {
      return await balanceMessage(tag, data);
    }

    if (command.action === 'investments') {
      return investmentsMessage(data);
    }

    if (command.action === 'cards') {
      return cardsMessage(data);
    }

    if (command.action === 'statement') {
      return await statementMessage(tag);
    }

    if (command.action === 'sync') {
      return available() ? await syncNow(tag, data) : UNAVAILABLE_MESSAGE;
    }

    const chosen = pickItems(items, command);

    if (!chosen) {
      const verb = command.action === 'reconnect' ? 'reconectar banco' : 'desconectar banco';

      return [
        'Qual conexão?',
        ...items.map((item, index) => `${index + 1}. ${item.nome}`),
        '',
        `Envie, por exemplo: _${verb} ${items[0].nome}_${command.action === 'disconnect' ? ' — ou _desconectar bancos_ para todos' : ''}`,
      ].join('\n');
    }

    if (command.action === 'reconnect') {
      return await connect(tag, { item: chosen[0] });
    }

    return {
      message: [
        `Desconectar *${chosen.map((item) => item.nome).join(', ')}*?`,
        'Vou encerrar a conexão na Pluggy e apagar os saldos guardados aqui.',
        command.wipe
          ? '⚠️ Os gastos e entradas importados desse banco também serão apagados.'
          : 'Os lançamentos já importados continuam no seu histórico (para apagar também: _desconectar banco e apagar lançamentos_).',
        '',
        'Confirma? *sim* ou *não*',
      ].join('\n'),
      pendingAction: { apagar: command.wipe, itens: chosen.map((item) => item.id), tipo: 'bank_disconnect' },
    };
  }

  // Webhook do Pluggy (já autenticado pela rota). O conteúdo nunca é usado como dado:
  // serve só de gatilho para consultar a API de novo.
  async function handleWebhook(payload) {
    const event = String(payload?.event || '');
    const eventId = String(payload?.eventId || '');
    const itemId = safeKey(payload?.itemId || (event.startsWith('item/') ? payload?.id : null));

    if (!features.bankSync || !itemId || !/^(item|transactions)\//.test(event)) {
      return { ignored: true };
    }

    if (eventId) {
      if (seenEvents.has(eventId)) {
        return { duplicate: true };
      }

      seenEvents.add(eventId);

      if (seenEvents.size > EVENT_MEMORY) {
        seenEvents.delete(seenEvents.values().next().value);
      }
    }

    let tag = normalizeAccessTag((await userData.read(`pluggyItems/${itemId}`))?.tag);

    if (!tag && ADOPT_EVENTS.has(event)) {
      tag = await adoptItem(itemId);
    }

    if (!tag) {
      return { ignored: true };
    }

    if (event === 'transactions/deleted') {
      return { removed: await syncService.removeTransactions(tag, payload.transactionIds) };
    }

    return { state: (await syncAndNotify(tag, itemId)).state };
  }

  async function deliverNotices() {
    if (!withinSendingWindow()) {
      return 0;
    }

    const queue = (await userData.read('bankNotices')) || {};
    let sent = 0;

    for (const [key, notices] of Object.entries(queue)) {
      const tag = normalizeAccessTag(key);

      for (const [id, notice] of Object.entries(notices || {})) {
        const fresh = notice?.texto && now().getTime() - (Date.parse(notice.criadoEm) || 0) < NOTICE_TTL_MS;

        // Remove antes de enviar: uma falha no envio não vira repetição infinita.
        await update(ref(db), { [`bankNotices/${key}/${id}`]: null });

        if (tag && fresh && await sendToUser(tag, notice.texto)) {
          sent += 1;
        }
      }
    }

    return sent;
  }

  async function retryPendingDeletes() {
    const pending = (await userData.read('pluggyPendingDeletes')) || {};
    let deleted = 0;

    for (const itemId of Object.keys(pending).slice(0, 20)) {
      if (!pending[itemId]) {
        continue;
      }

      try {
        await pluggyClient.deleteItem(itemId);
        await update(ref(db), { [`pluggyPendingDeletes/${itemId}`]: null });
        deleted += 1;
      } catch (err) {
        logger.warn?.(`[banco] exclusão pendente no Pluggy falhou de novo: ${err.code || 'erro'}.`);
      }
    }

    return deleted;
  }

  async function cleanupLinks() {
    const [stored, waiting] = await Promise.all([userData.read('bankLinks'), userData.read('pluggyUsers')]);
    const expired = Object.entries(stored || {})
      .filter(([, link]) => !link || !(Date.parse(link.expiraEm) > now().getTime()))
      .map(([hash]) => [`bankLinks/${hash}`, null]);

    const links = expired.length;

    Object.entries(waiting || {}).forEach(([opaqueId, entry]) => {
      if (!entry || !(Date.parse(entry.aguardandoAte) > now().getTime())) {
        expired.push([`pluggyUsers/${opaqueId}`, null]);
      }
    });

    if (expired.length) {
      await update(ref(db), Object.fromEntries(expired));
    }

    return links;
  }

  // Rotina periódica: sincroniza conexões vencidas, entrega avisos e refaz exclusões pendentes.
  async function runMaintenance({ maxItems = 30 } = {}) {
    if (!available()) {
      return { skipped: true };
    }

    const interval = Number(settings.syncIntervalMs) || 6 * 60 * 60 * 1000;
    const index = (await userData.read('pluggyItems')) || {};
    const due = Object.entries(index)
      .filter(([, entry]) => entry?.tag && now().getTime() - (Date.parse(entry.verificadoEm || '') || 0) >= interval)
      .sort((a, b) => String(a[1].verificadoEm || '').localeCompare(String(b[1].verificadoEm || '')))
      .slice(0, maxItems);
    const summary = { deleted: 0, failed: 0, links: 0, notices: 0, synced: 0 };

    for (const [itemId, entry] of due) {
      const result = await syncAndNotify(normalizeAccessTag(entry.tag), itemId).catch(() => ({ state: 'error' }));

      if (result.state === 'error') {
        summary.failed += 1;
      } else {
        summary.synced += 1;
      }
    }

    summary.notices = await deliverNotices();
    summary.deleted = await retryPendingDeletes();
    summary.links = await cleanupLinks();

    return summary;
  }

  // Depois de um gasto digitado: junta com o lançamento do banco, se for o mesmo.
  async function reconcileComment(session) {
    const tag = sessionTag(session);

    if (!features.bankSync || !tag) {
      return '';
    }

    const merged = await syncService.reconcileManual(tag);

    if (!merged.length) {
      return '';
    }

    return merged.length === 1
      ? `🏦 Esse gasto já tinha vindo do banco (${merged[0].description}): juntei os dois para não contar em dobro.`
      : `🏦 ${merged.length} gastos já tinham vindo do banco: juntei com os seus para não contar em dobro.`;
  }

  // Resumo usado pelo plano do salário.
  async function summaryFor(tag) {
    if (!features.bankSync) {
      return null;
    }

    const data = await syncService.bankData(tag);
    const accounts = accountsOf(data).filter((account) => account.tipo !== 'CREDIT' && account.saldo !== null && account.saldo !== undefined);

    if (!accounts.length) {
      return null;
    }

    const cents = accounts.reduce((sum, account) => sum + toCents(account.saldo), 0);

    return { balanceCents: cents, line: `🏦 Saldo nas contas conectadas: ${formatCents(cents)}` };
  }

  // Salário mais recente que veio do banco (para o plano não precisar perguntar o valor).
  async function latestSalary(tag) {
    if (!features.bankSync) {
      return null;
    }

    const today = dateUtils.todayIso(now());
    const months = [...new Set([dateUtils.monthKey(now()), dateUtils.monthKey(new Date(`${addDays(today, -31)}T12:00:00.000Z`))])];
    const limit = addDays(today, -35);
    let latest = null;

    for (const month of months) {
      Object.values((await userData.readChild(tag, `entradas/${month}`)) || {}).forEach((entry) => {
        if (entry?.tipo === 'salario' && entry.origem === 'banco' && String(entry.data) >= limit && (!latest || String(entry.data) > latest.data)) {
          latest = { data: String(entry.data), valor: Number(entry.valor) };
        }
      });
    }

    return latest;
  }

  function privacyLine(record) {
    const bank = record?.bancos;

    if (!bank) {
      return '';
    }

    const imported = Object.values(record.gastos || {})
      .reduce((total, month) => total + Object.values(month || {}).filter((expense) => expense?.origem === 'banco').length, 0);

    return `Bancos conectados: ${itemsOf(bank).length} · Contas: ${accountsOf(bank).length} · Investimentos: ${Object.keys(bank.investimentos || {}).length} · Lançamentos importados: ${imported}`;
  }

  // Exclusão da conta: encerra as conexões no Pluggy e devolve o que apagar fora do registro do usuário.
  async function deletionPaths(tag, record) {
    const paths = { [`bankNotices/${tag}`]: null };

    if (config?.appSecret) {
      paths[`pluggyUsers/${syncService.userId(tag)}`] = null;
    }

    for (const item of itemsOf(record?.bancos)) {
      paths[`pluggyItems/${item.id}`] = null;

      try {
        await pluggyClient.deleteItem(item.id);
      } catch (err) {
        logger.warn?.(`[banco] falha ao apagar conexão no Pluggy: ${err.code || 'erro'}.`);
        paths[`pluggyPendingDeletes/${item.id}`] = { criadoEm: now().toISOString() };
      }
    }

    Object.entries((await userData.read('bankLinks')) || {}).forEach(([hash, link]) => {
      if (normalizeAccessTag(link?.tag) === tag) {
        paths[`bankLinks/${hash}`] = null;
      }
    });

    return paths;
  }

  return {
    available,
    connectToken,
    deletionPaths,
    executePending,
    handleWebhook,
    latestSalary,
    privacyLine,
    process,
    reconcileComment,
    registerItem,
    runMaintenance,
    summaryFor,
    syncAndNotify,
  };
}

module.exports = {
  CONSENT_VERSION,
  createBankService,
  hashToken,
  parseBankCommand,
};
