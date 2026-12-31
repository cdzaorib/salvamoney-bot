'use strict';

const { ROOT: PANEL_ROOT } = require('../panel/panel-access');
const { normalizedCommand } = require('./finance-utils');
const { ROOT: GOALS_ROOT, leaveChanges } = require('./goal-service');
const { readAnswer } = require('./open-question');
const { sessionTag, userPath } = require('./user-data');

const DELETE_CONFIRMATION_TTL_MS = 10 * 60 * 1000;
const EXPORT_MAX_CHARS = 60000;
const PHONE_FIELDS = new Set(['phone', 'phoneOrigem', 'phoneDestino', 'telefone', 'whatsapp']);

function stripPhones(value, depth = 0) {
  if (depth > 12 || value === null || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => stripPhones(item, depth + 1));
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PHONE_FIELDS.has(key))
      .map(([key, item]) => [key, stripPhones(item, depth + 1)])
  );
}

function countEntries(value) {
  return value && typeof value === 'object' ? Object.keys(value).length : 0;
}

function countExpenses(gastos) {
  return Object.values(gastos || {}).reduce((total, month) => total + countEntries(month), 0);
}

function parsePrivacyDataCommand(text) {
  const command = normalizedCommand(text);

  if (/^(meus dados|ver meus dados|quais dados voce tem( sobre mim)?|dados armazenados|o que voce sabe sobre mim)$/.test(command)) {
    return { action: 'view' };
  }

  if (/^(exportar|baixar|enviar)\s+(meus\s+)?dados$/.test(command)) {
    return { action: 'export' };
  }

  if (/^(apagar|excluir|deletar)\s+(todos\s+os\s+)?meus\s+dados$/.test(command)) {
    return { action: 'delete_request' };
  }

  if (/^(apagar|limpar)\s+(o\s+)?(contexto|historico)\s+(da\s+)?(conversa|ia)$/.test(command) || command === 'limpar conversa') {
    return { action: 'clear_context' };
  }

  return null;
}

function deletionPhrase(tag) {
  return `APAGAR MEUS DADOS ${tag}`;
}

function createPrivacyDataService({
  audit = null,
  bankDeletion = async () => ({}),
  clearMemory = async () => {},
  conversationContext,
  db,
  firebaseOps,
  // O que as amizades e as contas entre amigos guardam fora dos dados da pessoa: o PIN, os convites, os avisos.
  friendDeletion = async () => ({}),
  // Os avisos recebidos sobre as contas com amigos, que também ficam fora do registro da pessoa.
  friendNotices = async () => [],
  hasMemory = false,
  now = () => new Date(),
  saveSession,
  userData,
}) {
  const { ref, update } = firebaseOps;

  async function collect(session) {
    const tag = sessionTag(session);
    const record = (await userData.getUserRecord(tag)) || {};
    const phone = String(session.phone || record.phone || '').replace(/\D/g, '');
    const [account, notices] = await Promise.all([phone ? userData.read(`users/${phone}`) : null, friendNotices(tag)]);

    const links = Object.values(record.amigos || {}).filter(Boolean);
    const active = links.filter(({ estado }) => estado === 'ativa').length;

    return { account, friends: { active, hasPin: Boolean(record.pinAmizade), notices: notices.length, other: links.length - active }, notices, phone, record, tag };
  }

  function viewMessage({ account, friends, record }) {
    const perfil = record.perfilFinanceiro || {};
    const privacidade = record.privacidade || {};

    return [
      '📂 Dados guardados no SalvaMoney:',
      `Conta: nome, e-mail${account?.email ? '' : ' (vazio)'}, tag e WhatsApp`,
      `Gastos: ${countExpenses(record.gastos)} · Fixos: ${countEntries(record.fixos)} · Contas avulsas: ${countEntries(record.contasAvulsas)} · Parcelamentos incluídos nos gastos`,
      ...(countEntries(record.gastosApagados) ? [`Gastos apagados que ainda dá para recuperar: ${countEntries(record.gastosApagados)}`] : []),
      `Cobranças enviadas: ${countEntries(record.cobrancasEnviadas)} · recebidas: ${countEntries(record.cobrancasRecebidas)}`,
      `Divisões: ${countEntries(record.divisoes)} · Divisões de todo mês: ${countEntries(record.divisoesRecorrentes)} · Propostas de compensação: ${countEntries(record.acertos)}`,
      `Amigos: ${friends.active} · Cartões: ${countEntries(record.cartoes)} · Convites, bloqueios e amizades encerradas: ${friends.other}`,
      `PIN de amizade: ${friends.hasPin ? 'criado' : 'ainda não'} · Avisos sobre as contas com amigos: ${friends.notices}`,
      `Metas: ${countEntries(record.metasEconomia) + countEntries(record.metas)} · Valores guardados: ${countEntries(record.economias)} · Despesas anuais: ${countEntries(record.despesasAnuais)}`,
      `Bancos conectados: ${countEntries(record.bancos?.itens)}`,
      `Aparelhos com o aplicativo: ${countEntries(record.aparelhos)} · Chaves de acesso de outros programas: ${countEntries(record.chavesDeAcesso)}`,
      `Banco: ${countEntries(record.banco?.movimentos)} lançamentos conferidos · Regras de categoria: ${countEntries(record.regrasEstabelecimento)}`,
      `Alertas: ${countEntries(record.alertas)} · Pesquisas: ${countEntries(record.pesquisas)}`,
      `Perfil financeiro: ${Object.keys(perfil).length ? 'preenchido' : 'vazio'} · Preferências: ${Object.keys(record.preferencias || {}).join(', ') || 'padrão'}`,
      `IA externa: ${privacidade.ia?.estado || 'não perguntado'} · Pesquisa externa: ${privacidade.pesquisaExterna?.ativo ? 'ativa' : 'desativada'}`,
      '',
      hasMemory
        ? 'Conversa com a IA: guardo as mensagens recentes por um tempo e o que você pedir para lembrar. Para ver ou apagar: *minha memória*.'
        : 'Conversas com a IA ficam só em memória por até 24h e não são gravadas.',
      'Comandos: exportar meus dados · apagar meus dados · desativar IA',
    ].join('\n');
  }

  async function exportMessage(data) {
    const { account, notices, record } = data;
    const payload = stripPhones({
      conta: {
        email: account?.email || '',
        nome: account?.name || record.nome || '',
        tag: data.tag,
      },
      exportadoEm: now().toISOString(),
      dados: record,
      ...(notices.length ? { avisosDeAmigos: notices } : {}),
    });
    let json = JSON.stringify(payload);
    let truncated = false;

    if (json.length > EXPORT_MAX_CHARS) {
      const months = Object.keys(record.gastos || {}).sort((a, b) => {
        const [ya, ma] = a.split('_').map(Number);
        const [yb, mb] = b.split('_').map(Number);

        return (ya * 12 + ma) - (yb * 12 + mb);
      });
      const recentMonths = Object.fromEntries(months.slice(-6).map((month) => [month, record.gastos[month]]));

      payload.dados = { ...stripPhones(record), gastos: recentMonths };
      json = JSON.stringify(payload).slice(0, EXPORT_MAX_CHARS);
      truncated = true;
    }

    return [
      '📦 Exportação dos seus dados (JSON):',
      truncated ? '(Arquivo grande: enviei os gastos dos últimos 6 meses. O site também mostra o histórico completo.)' : '',
      json,
    ].filter(Boolean).join('\n');
  }

  async function requestDeletion(phone, session) {
    const tag = sessionTag(session);
    const { phone: _phone, ...cleanSession } = session;

    await saveSession(phone, {
      ...cleanSession,
      pendingAction: {
        expiresAt: new Date(now().getTime() + DELETE_CONFIRMATION_TTL_MS).toISOString(),
        id: `del_${now().getTime()}`,
        tipo: 'data_deletion',
      },
    });

    return [
      '⚠️ Isso apaga de forma definitiva sua conta, gastos, fixos, metas, alertas, cartões, amigos, divisões, preferências e o vínculo deste WhatsApp.',
      'Cópias de cobranças que estão com outras pessoas continuam com elas. Metas em dupla continuam com a outra pessoa, sem o que você guardou.',
      '',
      'Para confirmar, envie exatamente:',
      deletionPhrase(tag),
      '',
      'A confirmação vale por 10 minutos. Para desistir: cancelar',
    ].join('\n');
  }

  async function confirmDeletion(phone, session, text) {
    const tag = sessionTag(session);
    const pending = session.pendingAction;
    const expired = !pending?.expiresAt || new Date(pending.expiresAt).getTime() < now().getTime();
    const { phone: _phone, pendingAction: _pending, ...cleanSession } = session;

    if (expired) {
      await saveSession(phone, cleanSession);

      return 'A confirmação expirou. Nada foi apagado. Se ainda quiser, envie: apagar meus dados';
    }

    if (String(text || '').trim() !== deletionPhrase(tag)) {
      if (readAnswer(text).no) {
        await saveSession(phone, cleanSession);

        return 'Exclusão cancelada. Nenhum dado foi apagado.';
      }

      return `Para apagar, envie exatamente: ${deletionPhrase(tag)} — ou "cancelar".`;
    }

    const data = await collect(session);
    const friends = data.record.amigos || {};
    const timestamp = now().toISOString();
    const multipath = {
      [userPath(tag)]: null,
      [`shareTags/${tag}`]: null,
    };

    Object.assign(multipath, await bankDeletion(data.record), await friendDeletion(tag));

    if (data.record.painel?.acesso) {
      multipath[`${PANEL_ROOT}/${data.record.painel.acesso}`] = null;
    }

    if (data.phone) {
      multipath[`users/${data.phone}`] = null;
      multipath[`transactionsByUser/${data.phone}`] = null;
    }

    // Amizades: o outro lado mantém o histórico, mas a amizade deixa de estar ativa.
    Object.keys(friends).forEach((friendTag) => {
      multipath[`${userPath(friendTag)}/amigos/${tag}/estado`] = 'removida';
      multipath[`${userPath(friendTag)}/amigos/${tag}/contaExcluida`] = true;
      multipath[`${userPath(friendTag)}/amigos/${tag}/atualizadoEm`] = timestamp;
    });

    // Metas em dupla continuam com quem fica.
    await Promise.all(Object.keys(data.record.metas || {}).map(async (id) =>
      Object.assign(multipath, leaveChanges(id, await userData.read(`${GOALS_ROOT}/${id}`), tag))));

    await update(ref(db), multipath);
    await saveSession(phone, null);
    conversationContext?.clear(tag);

    return 'Seus dados foram apagados. Obrigado por ter usado o SalvaMoney. Para voltar, envie: criar conta';
  }

  async function process(phone, session, text) {
    const command = parsePrivacyDataCommand(text);

    if (!command) {
      return null;
    }

    if (command.action === 'clear_context') {
      conversationContext?.clear(sessionTag(session));
      await clearMemory(sessionTag(session));
      await audit?.record(sessionTag(session), 'memoria_apagada', { detalhe: 'conversa' });

      return 'Contexto da conversa apagado ✅';
    }

    if (command.action === 'delete_request') {
      return await requestDeletion(phone, session);
    }

    const data = await collect(session);

    if (command.action === 'view') {
      return viewMessage(data);
    }

    await audit?.record(data.tag, 'dados_exportados');

    return await exportMessage(data);
  }

  return {
    confirmDeletion,
    process,
  };
}

module.exports = {
  createPrivacyDataService,
  deletionPhrase,
  parsePrivacyDataCommand,
  stripPhones,
};
