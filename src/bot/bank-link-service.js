'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { DEFAULT_PROVIDER, SIMULATED_PROVIDER, createBankProviders } = require('../bank/providers');
const { bankWarnings } = require('./bank-sync-service');
const { formatCents, formatDateBr, normalizedCommand } = require('./finance-utils');
const { hasValidAccessSession, sessionTag, userPath } = require('./user-data');

const LINKS = 'bankLinks';
// De quem é cada código que o provedor recebe no lugar do nome: { phone, tag }, na chave o resumo do código.
const CODES = 'bankCodes';
const DELETES = 'pluggyPendingDeletes';
const NODE = 'bancos';
const CONSENT_VERSION = 'bancos-v2';
const LINK_MINUTES = 30;
const MAX_ITEMS = 5;
const STATEMENT_LINES = 12;
const TOKEN = /^[\w-]{43}$/;
const CODE_HASH = /^[a-f0-9]{64}$/;
// O que o provedor avisa quando o banco aceitou a conexão. O resto (movimentação nova, erro) não registra nada.
const CONNECTED_NOTICES = new Set(['item/created', 'item/login_succeeded', 'item/updated']);

const NOT_READY = 'A conexão com o banco ainda não está pronta por aqui. Enquanto isso, anote por mensagem: *gastei 30 no mercado*.';
const NO_BANK = 'Você ainda não tem banco conectado. Para conectar: *conectar banco*';
const OTHER_PHONE = 'Por segurança, os dados do banco só aparecem no WhatsApp que fez a conexão. Para trocar de número, envie *desconectar banco* e conecte de novo por aqui.';
const OWNER_SETUP = 'Seu banco já está ligado pelo Meu Pluggy. Para ver os gastos: *gastos do banco*. Para lançar o que falta: *conciliar banco*.';
const UNAVAILABLE = 'O banco não respondeu agora. Tente de novo em alguns minutos.';

const BANK = '(?:bancos?|conta bancaria|conta do banco|conta corrente|open finance)';
const MY = '(?:(?:o|a|os|as|um|uma|outro|outra|mais um|mais uma) )?(?:meu |minha |meus |minhas )?';
const COMMANDS = [
  ['info', new RegExp(`^(?:como funciona (?:a conexao com |conectar )?${MY}${BANK}|e seguro (?:conectar|ligar) ${MY}${BANK}|(?:conectar|ligar) ${MY}${BANK} e seguro)$`)],
  ['connect', new RegExp(`^(?:(?:quero|queria|como|como (?:eu )?faco para) )?(?:conectar|conecto|vincular|vinculo|integrar|integro|ligar|ligo) ${MY}${BANK}$`)],
  ['renew', new RegExp(`^(?:reconectar|renovar|reautorizar) ${MY}(?:(?:conexao|autorizacao)(?: com| do)? ?)?(?:${MY}${BANK})?(?: (.+))?$`)],
  ['disconnect', new RegExp(`^(?:desconectar|desvincular|remover|desligar) ${MY}${BANK}(?: (.+))?$`)],
  ['list', /^(?:(?:ver )?meus bancos|bancos conectados|minhas conexoes(?: bancarias)?|contas conectadas)$/],
  ['balance', /^(?:saldo bancario|saldo (?:d|n)os? bancos?|saldo (?:da|na|em) conta|quanto (?:eu )?tenho (?:na conta|no banco|nos bancos|em conta))$/],
  ['statement', /^(?:extrato(?: bancario| d[oa] (?:banco|conta))?|ultim(?:as|os) (?:transacoes|movimentacoes|lancamentos)(?: d[oa] (?:banco|conta))?)$/],
];

function parseBankCommand(text) {
  const command = normalizedCommand(text);

  for (const [action, pattern] of COMMANDS) {
    const match = command.match(pattern);

    if (match) {
      return { action, target: match[1] || '' };
    }
  }

  return null;
}

function hashOf(token) {
  return createHash('sha256').update(token).digest('hex');
}

const digits = (value) => String(value || '').replace(/\D/g, '');
const shortDate = (iso) => formatDateBr(iso).slice(0, 5);

function itemsOf(data) {
  return Object.entries(data?.itens || {}).filter(([, item]) => item)
    .map(([id, { banco, conectadoEm, provedor }]) => ({ conectadoEm: String(conectadoEm || ''), id, nome: banco || 'Banco', provedor: provedor || DEFAULT_PROVIDER }))
    .sort((a, b) => a.conectadoEm.localeCompare(b.conectadoEm));
}

function consentNotice(provider) {
  if (provider.capabilities.simulated) {
    return [
      '🧪 *Conectar um banco de demonstração*',
      '• Este banco não existe: os saldos e as compras são inventados, só para testar.',
      '• Nada aqui vem do seu banco de verdade, e nenhuma senha é pedida.',
      '• Para sair: *desconectar banco*.',
    ].join('\n');
  }

  return [
    '🏦 *Conectar seu banco*',
    `• A senha é digitada na tela segura do ${provider.label}, a empresa que faz a conexão. Eu não recebo nem guardo.`,
    '• Eu só leio saldo, compras e fatura. Não consigo mexer no seu dinheiro.',
    '• Guardo o nome do banco e as compras que você mandar lançar. O extrato não é gravado e não vai para a IA.',
    '• Só este WhatsApp vê os dados do banco. Para sair: *desconectar banco*.',
  ].join('\n');
}

function balanceMessage(snapshot) {
  const banks = snapshot.accounts.filter(({ balanceCents, kind }) => kind === 'BANK' && balanceCents !== null);
  const cards = snapshot.accounts.filter(({ kind }) => kind === 'CREDIT');
  const total = banks.reduce((sum, { balanceCents }) => sum + balanceCents, 0);

  return [
    '🏦 *Suas contas*',
    ...bankWarnings(snapshot),
    ...banks.map(({ balanceCents, name }) => `💰 ${name}: ${formatCents(balanceCents)}`),
    ...cards.map(({ dueDate, name }) => `💳 ${name}${dueDate ? `: vence ${shortDate(dueDate)}` : ''}`),
    ...(banks.length > 1 ? [`*Total em conta: ${formatCents(total)}*`] : []),
    '',
    'Para ver o que ainda dá para gastar: *quanto posso gastar?* · Movimentações: *extrato bancário*',
  ].join('\n');
}

function statementMessage(snapshot) {
  const names = new Map(snapshot.accounts.map(({ key, name }) => [key, name]));
  // As parcelas dos próximos meses também vêm do banco, mas ainda não aconteceram.
  const rows = snapshot.rows.filter(({ date }) => date <= snapshot.to).sort((a, b) => b.date.localeCompare(a.date));

  return rows.length ? [
    '🧾 *Últimas movimentações*',
    ...bankWarnings(snapshot),
    ...rows.slice(0, STATEMENT_LINES).map(({ account, cents, date, description, flow }) =>
      `${shortDate(date)} · ${flow === 'saida' ? '−' : '+'}${formatCents(cents)} · ${description || 'Sem descrição'}${names.size > 1 ? ` · ${names.get(account)}` : ''}`),
    '',
    'Para lançar as compras no SalvaMoney: *conciliar banco*',
  ].join('\n') : 'O banco não mostrou nenhuma movimentação desde o mês passado.';
}

// Cada pessoa liga o próprio banco por um link enviado no WhatsApp. Aqui fica só quem é dono de
// qual conexão: ler, conferir e lançar as compras é trabalho da conciliação.
function createBankLinkService({
  audit = null, bankLimitFor = async () => null, baseUrl = '', db, enabled = false, fetchImpl = fetch, firebaseOps, getSnapshot, hasOwnerSetup, logger = console, notify,
  now = () => new Date(), providers = null, settings = {}, userData,
}) {
  const { ref, update } = firebaseOps;
  const registry = providers || createBankProviders({ fetchImpl, now, settings: { pluggy: settings } });
  // Novas conexões nascem no provedor ativo. As que já existem continuam com o provedor de origem.
  const provider = registry.active;
  const hasKeys = Boolean(enabled && provider.isReady);
  const isReady = Boolean(hasKeys && baseUrl);
  const bankOf = async (tag) => (await userData.readChild(tag, NODE)) || {};
  // O aceite vale para a empresa nomeada no aviso: trocar de provedor pede o aceite de novo.
  const hasConsent = ({ consentimento }) => consentimento?.versao === CONSENT_VERSION && (consentimento.provedor || DEFAULT_PROVIDER) === provider.name;

  // Quantos bancos esta conta pode ter: o limite técnico, ou o do plano quando os planos estão ligados.
  // O plano limita conexões NOVAS; as que já existem continuam funcionando até a pessoa desconectar.
  async function limitOf(tag) {
    const plan = await bankLimitFor(tag).catch(() => null);

    return plan ? { max: Math.min(MAX_ITEMS, plan.max), plano: plan.plano } : { max: MAX_ITEMS, plano: '' };
  }

  // A conexão no formato que a conciliação usa. Só para o telefone que ligou o banco: a tag sozinha não basta.
  async function connectionFor(session, phone) {
    if (!hasKeys || !hasValidAccessSession(session)) {
      return null;
    }

    const data = await bankOf(sessionTag(session));
    // Só as conexões do provedor ativo são lidas: as de outro provedor ficam à espera de serem desconectadas.
    const itemIds = itemsOf(data).filter(({ provedor }) => provedor === provider.name).map(({ id }) => id);

    return itemIds.length && digits(phone) && data.telefone === digits(phone)
      ? { ...provider.connectionOf(itemIds), provider: provider.name, viaLink: true }
      : null;
  }

  async function createLink(tag, phone, item) {
    const token = randomBytes(32).toString('base64url');
    const data = await bankOf(tag);
    // Identifica a pessoa no Pluggy sem dizer quem ela é. Só ela pode registrar a conexão que nascer daqui.
    const code = data.codigo || randomBytes(20).toString('hex');

    // O banco de dados guarda só o resumo do segredo, e cada pessoa tem um link por vez.
    await update(ref(db), {
      ...(data.link ? { [`${LINKS}/${data.link}`]: null } : {}),
      [`${LINKS}/${hashOf(token)}`]: {
        expiraEm: new Date(now().getTime() + LINK_MINUTES * 60000).toISOString(), phone: digits(phone), tag, ...(item ? { itemId: item.id } : {}),
      },
      [`${userPath(tag)}/${NODE}/link`]: hashOf(token),
      [`${userPath(tag)}/${NODE}/codigo`]: code,
      [`${CODES}/${hashOf(code)}`]: { phone: digits(phone), tag },
    });

    return [
      item ? `🔗 Link para renovar *${item.nome}*:` : '🔗 Seu link para conectar o banco:',
      `${baseUrl}/banco/conectar#${token}`,
      '',
      `Vale por ${LINK_MINUTES} minutos. É só seu: não encaminhe para ninguém.`,
      'Quando terminar, eu aviso por aqui.',
    ].join('\n');
  }

  async function readLink(token) {
    const link = typeof token === 'string' && TOKEN.test(token) ? await userData.read(`${LINKS}/${hashOf(token)}`) : null;

    return Date.parse(link?.expiraEm) > now().getTime() ? { ...link, hash: hashOf(token) } : null;
  }

  // A página troca o segredo do link pela autorização de abrir a tela do banco.
  async function openLink(token) {
    const link = isReady ? await readLink(token) : null;

    if (!link) {
      return { error: 'link_invalido', status: 410 };
    }

    const data = await bankOf(link.tag);

    return {
      ...await provider.startConnection({
        // Quem ainda não tem banco aqui pode ter uma conexão que o provedor fez e o bot nunca soube. Ela não pode impedir a nova.
        avoidDuplicates: itemsOf(data).length > 0,
        clientRef: data.codigo, connectionId: link.itemId || null, noticeUrl: `${baseUrl}/api/banco/aviso/${hashOf(data.codigo)}`,
        redirectUri: `${baseUrl}/banco/retorno`,
      }),
      updateItem: link.itemId || null,
    };
  }

  // A página do link e o aviso do provedor podem chegar juntos: só o primeiro registra e manda a mensagem.
  // `renewal`: o resumo do link que renovou uma conexão que já existe. Cada link de renovar também avisa uma vez só.
  async function saveItem({ item, itemId, phone, renewal = null, tag }) {
    const { max } = await limitOf(tag);
    const banco = String(item.institution || 'Banco').replace(/[*_~`]/g, '').slice(0, 40);
    let problem = null;
    const { committed } = await userData.changeChild(tag, NODE, (current) => {
      const data = current || {};
      const items = itemsOf(data);
      const known = data.itens?.[itemId];

      problem = null;

      // Outro número com a mesma tag não herda os bancos de quem conectou antes. E quem apagou a conta enquanto o
      // provedor respondia não tem mais código: nada volta a ser gravado.
      if (data.codigo !== item.clientRef || (items.length && data.telefone !== phone)) {
        problem = { error: 'conexao_recusada', status: 403 };
      } else if (!known && items.length >= max) {
        // O limite vale de novo aqui: o link pode ter sido criado antes de o plano mudar.
        problem = { error: 'limite', status: 409 };
      }

      return problem || (known && (!renewal || known.renovacao === renewal)) ? undefined : {
        ...data,
        itens: {
          ...data.itens,
          [itemId]: { banco, conectadoEm: known?.conectadoEm || now().toISOString(), provedor: provider.name, ...(renewal ? { renovacao: renewal } : {}) },
        },
        telefone: phone,
      };
    });

    if (problem) {
      return problem;
    }

    if (committed) {
      // A conexão é feita na página do link, fora da conversa.
      await audit?.record(tag, 'banco_conectado', { canal: 'web', detalhe: banco });
      await notify(phone, [
        `🏦 *${banco}* conectado ✅`,
        'O banco pode levar alguns minutos para mandar tudo. Depois envie:',
        '• *conciliar banco*: mostro as compras e lanço só o que você confirmar',
        '• *saldo bancário* · *extrato bancário*',
      ].join('\n'));
    }

    return { banco };
  }

  // O provedor avisa o servidor direto, porque no celular a página do link costuma ser fechada antes de a conexão terminar.
  // O aviso não tem assinatura, então só diz o que conferir: quem diz de quem é a conexão é o provedor, como na página.
  async function receiveNotice(codeHash, { event, itemId, triggeredBy } = {}) {
    // `SYNC` é a atualização que o provedor faz sozinho todo dia: a pessoa não acabou de conectar nada.
    if (!isReady || !CONNECTED_NOTICES.has(event) || triggeredBy === 'SYNC' || !CODE_HASH.test(codeHash) || !provider.isConnectionId(itemId)) {
      return {};
    }

    const owner = await userData.read(`${CODES}/${codeHash}`);

    if (!owner) {
      return {};
    }

    const [data, closing] = await Promise.all([bankOf(owner.tag), userData.read(`${DELETES}/${itemId}`)]);
    const known = data.itens?.[itemId];
    const link = known && data.link ? await userData.read(`${LINKS}/${data.link}`) : null;
    const renewal = link?.itemId === itemId ? data.link : null;

    // Já registrada e ninguém pediu para renovar, ou a pessoa desconectou: um aviso atrasado não traz o banco de volta.
    if (!data.codigo || hashOf(data.codigo) !== codeHash || (known && !renewal) || closing || !hasConsent(data)) {
      return {};
    }

    const item = await provider.describeConnection(itemId).catch((error) => {
      if (error.status === 404) {
        return null;
      }

      throw error;
    });

    if (item?.id !== itemId || item.clientRef !== data.codigo) {
      logger.warn?.('[banco] aviso sobre uma conexão que não é desta pessoa: ignorado.');

      return {};
    }

    const { error } = await saveItem({ item, itemId, phone: owner.phone, renewal, tag: owner.tag });

    logger.info?.(error ? `[banco] conexão avisada pelo provedor não registrada: ${error}.` : '[banco] conexão registrada pelo aviso do provedor.');

    return {};
  }

  // A página avisa qual conexão foi criada. Vale só a que nasceu com o código desta pessoa.
  async function registerItem(token, itemId) {
    const link = isReady ? await readLink(token) : null;

    if (!link) {
      return { error: 'link_invalido', status: 410 };
    }

    if (!provider.isConnectionId(itemId) || (link.itemId && link.itemId !== itemId)) {
      return { error: 'conexao_recusada', status: 400 };
    }

    // O id veio do navegador e não prova nada: quem diz de quem é a conexão é o provedor.
    const [item, data] = await Promise.all([provider.describeConnection(itemId), bankOf(link.tag)]);

    if (item?.id !== itemId || !data.codigo || item.clientRef !== data.codigo) {
      logger.warn?.('[banco] conexão de outra pessoa recusada.');

      return { error: 'conexao_recusada', status: 403 };
    }

    const saved = await saveItem({ item, itemId, phone: link.phone, renewal: link.itemId === itemId ? link.hash : null, tag: link.tag });

    if (!saved.error) {
      await update(ref(db), { [`${LINKS}/${link.hash}`]: null, [`${userPath(link.tag)}/${NODE}/link`]: null });
    }

    return saved;
  }

  // Apaga aqui na hora. Se o Pluggy não responder, o encerramento lá fica na fila.
  // Encerra cada conexão no provedor em que ela nasceu. O que não der certo fica na fila.
  async function closeItems(items) {
    const waiting = {};

    await Promise.all(items.map(async ({ id, provedor = DEFAULT_PROVIDER }) => {
      try {
        const owner = registry.byName(provedor);

        // Só o banco de demonstração pode sumir sem deixar nada fora daqui. Uma autorização de
        // verdade, de um provedor que este servidor não tem carregado, fica na fila até ele voltar.
        if (!owner && provedor !== SIMULATED_PROVIDER) {
          throw new Error('provedor ausente');
        }

        await owner?.closeConnection(id);
      } catch {
        logger.warn?.('[banco] o provedor não encerrou uma conexão. Nova tentativa mais tarde.');
        waiting[`${DELETES}/${id}`] = { criadoEm: now().toISOString(), ...(provedor === DEFAULT_PROVIDER ? {} : { provedor }) };
      }
    }));

    return waiting;
  }

  async function retryDeletes() {
    const items = hasKeys ? Object.entries((await userData.read(DELETES)) || {}).filter(([, item]) => item).map(([id, { provedor }]) => ({ id, provedor })) : [];

    if (items.length) {
      const waiting = await closeItems(items);

      await update(ref(db), Object.fromEntries(items.map(({ id }) => [`${DELETES}/${id}`, waiting[`${DELETES}/${id}`] || null])));
    }
  }

  // O que apagar fora do registro da pessoa quando ela exclui a conta.
  async function deletionPaths(record) {
    const data = record?.[NODE];

    return {
      ...(data?.codigo ? { [`${CODES}/${hashOf(data.codigo)}`]: null } : {}),
      ...(data?.link ? { [`${LINKS}/${data.link}`]: null } : {}),
      ...await closeItems(itemsOf(data)),
    };
  }

  function pick(items, target) {
    const wanted = target.trim();
    const found = /^\d$/.test(wanted) ? items.slice(Number(wanted) - 1, Number(wanted)) : items.filter(({ nome }) => normalizedCommand(nome).includes(wanted));

    return wanted ? found : items.length === 1 ? items : [];
  }

  function askWhich(items, verb) {
    return [
      'Qual banco?',
      ...items.map(({ nome }, index) => `${index + 1}. ${nome}`),
      '',
      `Envie, por exemplo: *${verb} banco 1*`,
    ].join('\n');
  }

  async function connect(tag, phone, data, item = null) {
    const { max, plano } = await limitOf(tag);
    const connected = itemsOf(data).length;

    // Renovar a autorização de um banco já conectado (item) não conta como banco novo.
    if (!item && connected >= max) {
      if (!plano) {
        return `Você já tem ${MAX_ITEMS} bancos conectados, que é o limite. Para trocar: *desconectar banco*`;
      }

      return max === 0
        ? `A conexão com banco não faz parte do plano *${plano}*. Você continua podendo anotar os gastos e importar a fatura ou o extrato em arquivo.`
        : `O plano *${plano}* inclui ${max} banco(s) conectado(s), e você já tem ${connected}. Para trocar: *desconectar banco*`;
    }

    return hasConsent(data) ? await createLink(tag, phone, item) : {
      message: `${consentNotice(provider)}\n\nPosso mandar o link? Responda *SIM* ou *NÃO*.`,
      pending: { acao: 'conectar_banco', ...(item ? { itemId: item.id } : {}) },
    };
  }

  async function process(session, phone, text) {
    const command = parseBankCommand(text);

    if (!command) {
      return null;
    }

    const isOwner = hasOwnerSetup(session, phone);

    if (!enabled && !isOwner) {
      return null;
    }

    const { action, target } = command;

    if (action === 'info') {
      return `${consentNotice(provider)}\n\nPara começar: *conectar banco*`;
    }

    if (action !== 'balance' && action !== 'statement') {
      if (isOwner) {
        return OWNER_SETUP;
      }

      if (!isReady && action !== 'disconnect') {
        return NOT_READY;
      }
    }

    const tag = sessionTag(session);
    const data = await bankOf(tag);
    const items = itemsOf(data);
    const isOtherPhone = !isOwner && items.length > 0 && data.telefone !== digits(phone);

    if (isOtherPhone && action !== 'disconnect') {
      return OTHER_PHONE;
    }

    if (action === 'connect') {
      return await connect(tag, phone, data);
    }

    if (!isOwner && !items.length) {
      return isReady ? NO_BANK : NOT_READY;
    }

    if (action === 'list') {
      return [
        '🏦 *Bancos conectados*',
        ...items.map(({ nome }, index) => `${index + 1}. ${nome}`),
        '',
        '*conciliar banco* · *saldo bancário* · *extrato bancário* · *conectar banco* · *desconectar banco*',
      ].join('\n');
    }

    if (action === 'balance' || action === 'statement') {
      const snapshot = await getSnapshot(session, phone).catch(() => null);

      return snapshot?.available ? (action === 'balance' ? balanceMessage : statementMessage)(snapshot)
        : [UNAVAILABLE, ...(snapshot?.problems.length ? bankWarnings(snapshot) : [])].join('\n');
    }

    const chosen = action === 'disconnect' && isOtherPhone ? items : pick(items, target);

    if (action === 'renew') {
      return chosen.length === 1 ? await connect(tag, phone, data, chosen[0]) : askWhich(items, 'reconectar');
    }

    return chosen.length ? {
      message: [
        `Desconectar *${isOtherPhone ? 'os bancos desta conta' : chosen.map(({ nome }) => nome).join(', ')}*? As compras que já lancei continuam no seu histórico.`,
        'Responda *SIM* ou *NÃO*.',
      ].join('\n'),
      pending: { acao: 'desconectar_banco', itens: chosen.map(({ id }) => id) },
    } : askWhich(items, 'desconectar');
  }

  async function replyConnect(session, phone, { itemId }, { no, yes }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, não conectei nada. Quando quiser: *conectar banco*.' };
    }

    if (!yes) {
      return null;
    }

    const tag = sessionTag(session);

    await update(ref(db), {
      [`${userPath(tag)}/${NODE}/consentimento`]: { em: now().toISOString(), ...(provider.name === DEFAULT_PROVIDER ? {} : { provedor: provider.name }), versao: CONSENT_VERSION },
    });

    return { clear: true, message: await createLink(tag, phone, itemsOf(await bankOf(tag)).find(({ id }) => id === itemId) || null) };
  }

  async function replyDisconnect(session, { itens }, { no, yes }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, o banco continua conectado.' };
    }

    if (!yes) {
      return null;
    }

    const root = `${userPath(sessionTag(session))}/${NODE}`;
    const items = itemsOf(await bankOf(sessionTag(session)));
    const closing = items.filter(({ id }) => Object.values(itens || {}).includes(id));
    const waiting = await closeItems(closing);
    const isLast = closing.length === items.length;

    await update(ref(db), {
      ...waiting,
      // Sem nenhum banco, a próxima conexão pede o aceite de novo e pode ser de outro número.
      ...(isLast ? { [`${root}/consentimento`]: null, [`${root}/itens`]: null, [`${root}/telefone`]: null }
        : Object.fromEntries(closing.map(({ id }) => [`${root}/itens/${id}`, null]))),
    });
    await audit?.record(sessionTag(session), 'banco_desconectado', { detalhe: closing.map(({ nome }) => nome).join(', ') });

    return {
      clear: true,
      message: [
        'Banco desconectado ✅ Suas compras já lançadas continuam aqui.',
        ...(Object.keys(waiting).length ? [`O ${provider.label} não respondeu agora, então vou repetir o encerramento lá até dar certo.`] : []),
      ].join('\n'),
    };
  }

  return {
    connectionFor, deletionPaths, isReady, openLink, page: { label: provider.label, mode: provider.capabilities.connect }, process, receiveNotice, registerItem, replyConnect,
    replyDisconnect, retryDeletes,
  };
}

module.exports = { createBankLinkService, parseBankCommand };
