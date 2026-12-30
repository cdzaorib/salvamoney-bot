'use strict';

const { AGREE_OPTIONS, amountText, parcelLines, planText } = require('../social/charge-texts');
const { SUBJECT: NETTING } = require('../social/settlements');
const { parseAgreementCommand } = require('./agreement-commands');
const { chargeTitle } = require('./charge-list');
const { firstName, formatCents, joinNames, normalizedCommand } = require('./finance-utils');
const { sessionTag } = require('./user-data');

// Os combinados entre amigos: juntar as contas dos dois lados em um pagamento só, acertar uma dívida em parcelas e
// quando cada um quer ser lembrado. As regras ficam em src/social. Aqui fica a conversa: propor, mostrar como ficaria
// e responder ao que a outra pessoa propôs. Nenhuma proposta vale antes do "sim" dos dois.
const QUESTIONS = new Set(['agreement_pick', 'agreement_send']);
const PLAN = 'prazo';
const KEPT = 'Sem problema, fica guardado. Quando quiser resolver: *pendências*';
const NOTHING_CHANGED = 'Tudo bem, não mudei nada.';
const BUSY = 'Outra mudança nessas contas ainda está em andamento. Tente de novo em alguns segundos.';
const MAX_NAMED = 4;

const YES = /^(?:(?:sim|ok|claro|certo|tudo bem)[, ]+)?(?:eu )?(?:concordo|aceito|topo|pode (?:simplificar|compensar|juntar|parcelar))(?: (?:com (?:isso|a proposta|o plano|o combinado)|a proposta|o plano|sim|assim|em parcelar|em simplificar|as contas))*$/;
const NO = /^(?:eu )?(?:nao (?:concordo|aceito|topo|quero (?:simplificar|parcelar|juntar))|recuso|prefiro (?:nao|assim|como esta|separado|tudo de uma vez))(?: (?:com (?:isso|a proposta|o plano)|a proposta|o plano|simplificar|parcelar|juntar|as contas))*$/;

const bare = (action, extra) => ({ action, strength: 'bare', ...extra });
const said = (action) => ({ action, strength: 'said' });

function createAgreementService({ board, charges, friendService, openNotice = async () => null, plans, reminds = false, settlements }) {
  const nicknames = async (tag) => await friendService.nicknamesOf(tag);
  const nameIn = ({ lists, names }, tag) => names.get(tag) || firstName(lists.received.find((charge) => charge.tagOrigem === tag)?.nomeOrigem ||
    lists.sent.find((charge) => charge.tagDestino === tag)?.nomeDestino) || 'Alguém';
  // O que não saiu agora fica na fila de avisos e é enviado depois.
  const told = (result, line) => (result.notified === false ? 'O aviso não saiu agora: vou tentar de novo daqui a pouco.' : line);

  // ─── JUNTAR AS CONTAS ─────────────────────────────────────
  const titles = (items) => {
    const all = [...new Set(items.map((charge) => chargeTitle(charge)))];

    return all.length > MAX_NAMED ? `${all.length} contas` : joinNames(all);
  };
  // Como fica depois de juntar, para quem está lendo.
  const restLine = ({ restCents, restDebtor }, me, who) => (restCents
    ? restDebtor === me ? `você paga *${formatCents(restCents)}* para ${who}` : `${who} te paga *${formatCents(restCents)}*` : 'vocês ficam quites');

  function showPlan(world, other, plan, lead = null) {
    const who = nameIn(world, other);

    return {
      message: [
        ...(lead ? [lead, ''] : []),
        `Hoje você deve ${formatCents(plan.toPayCents)} para ${who} (${titles(plan.iOwe)}) e tem ${formatCents(plan.toReceiveCents)} a receber (${titles(plan.theyOwe)}).`,
        '',
        `Juntando tudo, ${restLine(plan, world.tag, who)}.`,
        '',
        `Só vale quando ${who} concordar, e cada conta continua no histórico. Posso mandar a proposta?`,
      ].join('\n'),
      // `compensa` é o valor que a pessoa viu: a proposta só sai se ele continuar o mesmo.
      pendingAction: { compensa: plan.offsetCents, pessoa: other, tipo: 'agreement_send' },
    };
  }

  // Só há conta de um lado, ou a do outro lado ainda não pode entrar.
  function noPlan(world, other, { toPayCents, toReceiveCents }) {
    const who = nameIn(world, other);
    const open = world.entries.filter(({ view }) => view.other === other);
    const bothSides = new Set(open.map(({ view }) => view.role)).size > 1;
    const side = toPayCents ? `você deve ${formatCents(toPayCents)} para ${who}` : toReceiveCents ? `${who} te deve ${formatCents(toReceiveCents)}` : '';

    // De um lado só, o caminho é pagar ou lembrar.
    const next = toPayCents ? `Quando pagar, é só me dizer: *paguei ${who}*` : `Para lembrar ${who}: *cobrar ${who}*`;

    return bothSides
      ? `Ainda não dá para juntar as contas com ${who}${side ? `: por enquanto só entra o que já está certo, e ${side}` : ''}. As que esperam aceite, confirmação de pagamento ou o fechamento da fatura ficam de fora.`
      : side ? `Entre vocês só há conta de um lado: ${side}. ${next}` : `Você e ${who} não têm contas em aberto nos dois sentidos.`;
  }

  async function netting(session, { name, soft }) {
    const world = await board.load(session);
    const named = name ? board.findPeople(world, name).tags : null;

    if (named && !named.length) {
      return soft ? null : `Não encontrei o amigo "${name}". Confira o apelido em: *meus amigos*`;
    }

    const both = [...new Set(world.lists.received.map(({ tagOrigem }) => tagOrigem))].filter((tag) => world.lists.sent.some(({ tagDestino }) => tagDestino === tag));
    const found = await Promise.all((named || both).map(async (tag) => ({ plan: await settlements.preview(world.me, tag), tag })));
    const possible = found.filter(({ plan }) => plan.code === 'plan');

    if (possible.length === 1) {
      return showPlan(world, possible[0].tag, possible[0].plan);
    }

    if (possible.length > 1) {
      const options = possible.map(({ plan, tag }) => ({ nome: `${nameIn(world, tag)}: ${restLine(plan, tag === plan.restDebtor ? null : world.tag, nameIn(world, tag))}`.replace(/\*/g, ''), tag }));

      return {
        message: ['Com quem você quer juntar as contas?', '', ...options.map(({ nome }, index) => `${index + 1}. ${nome}`)].join('\n'),
        pendingAction: { acao: 'juntar', opcoes: options, tipo: 'agreement_pick' },
      };
    }

    return named || found.length === 1 ? noPlan(world, found[0].tag, found[0].plan)
      : 'Para juntar, precisa haver contas nos dois sentidos com a mesma pessoa, e hoje não há nenhuma assim.';
  }

  async function sendNetting(session, { compensa: expected = null, pessoa: other }) {
    const world = await board.load(session);
    const who = nameIn(world, other);
    const result = await settlements.propose(world.me, other, { expected });

    switch (result.code) {
      case 'proposed': return told(result, `Proposta enviada para ${who} ✅ Eu te conto a resposta. Até lá, nada muda.`);
      case 'already_sent': return `Você já fez essa proposta para ${who}, e falta a resposta. Para desistir: *cancelar proposta*`;
      case 'answer_theirs': return await openNotice(session, NETTING, result.record.id) || KEPT;
      case 'alone': return `${who} não tem mais conta aqui, então não há com quem combinar.`;
      case 'not_allowed': return `Não dá para combinar isso com ${who} agora.`;
      case 'busy': return { busy: true, message: BUSY };
      case 'changed': return showPlan(world, other, result, 'Essas contas mudaram enquanto a gente conversava. Agora está assim:');
      default: return noPlan(world, other, result);
    }
  }

  // ─── DESISTIR ─────────────────────────────────────────────
  // As propostas que a pessoa fez e que ainda esperam resposta.
  async function mine(tag) {
    const [bills, parcels, names] = await Promise.all([settlements.sentBy(tag), plans.sentBy(tag), nicknames(tag)]);

    return [
      ...bills.map(({ id, nomePara, para }) => ({ id, nome: `Juntar as contas com ${names.get(para) || nomePara}`, tag: para, tipo: NETTING })),
      ...parcels.map(({ charge, id, parcels: list }) => {
        const [other, otherName] = charge.tagDestino === tag ? [charge.tagOrigem, charge.nomeOrigem] : [charge.tagDestino, charge.nomeDestino];

        return { id, nome: `Acertar ${chargeTitle(charge)} em ${list.length} vezes com ${names.get(other) || firstName(otherName)}`, tag: other, tipo: PLAN };
      }),
    ];
  }

  async function withdraw(session, { name }) {
    const world = await board.load(session);
    const people = name ? board.findPeople(world, name).tags : null;
    const open = (await mine(world.tag)).filter(({ tag }) => !people || people.includes(tag));

    if (!open.length) {
      return 'Você não tem nenhuma proposta esperando resposta.';
    }

    return open.length === 1 ? await takeBack(world.me, open[0]) : {
      message: ['Qual proposta você quer cancelar?', '', ...open.map(({ nome }, index) => `${index + 1}. ${nome}`)].join('\n'),
      pendingAction: { acao: 'desistir', opcoes: open, tipo: 'agreement_pick' },
    };
  }

  async function takeBack(me, { id, nome, tipo }) {
    const { code } = tipo === NETTING ? await settlements.withdraw(me, id) : await plans.withdraw(me, id);

    return code === 'withdrawn' ? `Proposta cancelada: ${nome}. As contas continuam como estavam.` : code === 'busy' ? { busy: true, message: BUSY } : 'Essa proposta já foi respondida.';
  }

  // ─── OS LEMBRETES ─────────────────────────────────────────
  const days = (count) => `${count} ${count === 1 ? 'dia' : 'dias'}`;

  function remindersText({ before, muted, repeat }) {
    return muted ? ['🔕 Os lembretes das contas com amigos estão desligados. Para ligar: *reativar lembretes*'] : [
      `• Antes de vencer: ${before ? `${days(before)} antes` : 'não'}`,
      '• No dia do vencimento: sim',
      `• Se atrasar: ${repeat ? `a cada ${days(repeat)}` : 'não repito'}`,
    ];
  }

  async function reminders(session, { before = null, repeat = null }) {
    const me = { phone: session.phone, tag: sessionTag(session) };
    const changes = before !== null || repeat !== null;
    const { code, settings } = changes ? await charges.setReminders(me, { before, muted: false, repeat }) : { code: 'saved', settings: await charges.reminderSettings(me.tag) };

    if (code !== 'saved') {
      return 'Posso avisar até 15 dias antes e repetir a cada 1 a 30 dias. Quantos dias você quer? Exemplo: *me lembra 2 dias antes*';
    }

    return [
      changes ? 'Combinado 🔔 Os lembretes do que você deve aos amigos ficaram assim:' : '🔔 *Lembretes do que você deve aos amigos*',
      ...remindersText(settings),
      '',
      // Sem as mensagens automáticas ligadas neste servidor, a escolha fica guardada, e o bot não promete o que não faz.
      ...(reminds ? [] : ['Por enquanto os lembretes automáticos estão desligados por aqui. A sua escolha fica guardada para quando eles forem ligados.', '']),
      ...(changes || settings.muted ? [] : ['Para mudar: *me lembra 2 dias antes*, *repetir lembretes a cada 3 dias* ou *lembrar só no dia*. Para desligar: *parar de lembrar*']),
    ].join('\n').trim();
  }

  // ─── O QUE ESPERA A RESPOSTA DA PESSOA ────────────────────
  function read(text, answer) {
    const command = normalizedCommand(text);
    const [, digit] = command.match(/^(?:(?:a )?opcao |numero )?([1-9])$/) || [];

    if (digit) {
      return bare('opcao', { number: Number(digit) });
    }

    if (NO.test(command)) {
      return said('recusar');
    }

    if (YES.test(command)) {
      return said('concordar');
    }

    // A proposta termina em "Você concorda?", e aqui ninguém passa a dever nada novo: "fechado" e "beleza" respondem.
    return command === 'agora nao' || (answer.no && !answer.later && !answer.leave) ? bare('recusar')
      : answer.later || answer.leave ? bare('adiar') : answer.sure || answer.agreed ? bare('concordar') : null;
  }

  // O número respondido vale para as opções na ordem em que elas foram mostradas.
  async function chosen(session, kind, item, reading) {
    const saved = (await friendService.inbox.open(sessionTag(session), kind)).find(({ id }) => id === item.id);

    return reading.action === 'opcao' ? Object.values(saved?.acoes || item.options.map(({ action }) => action))[reading.number - 1] : reading.action;
  }

  const noticeOf = (kind, { decide, list }) => ({
    kind,
    read,
    waiting: async (session) => await list(sessionTag(session)),
    async answer(session, item, reading) {
      const action = await chosen(session, kind, item, reading);

      return action === 'adiar' ? KEPT
        : ['concordar', 'recusar'].includes(action) ? await decide({ phone: session.phone, tag: sessionTag(session) }, item, action === 'concordar')
          : { message: `Esse número não está entre as opções.\n\n${item.text}\n\n${item.options.map(({ label }, index) => `${index + 1}. ${label}`).join('\n')}` };
    },
  });

  const nettingNotice = noticeOf(NETTING, {
    async decide(me, { id, who }, agreed) {
      const result = agreed ? await settlements.accept(me, id) : await settlements.decline(me, id);

      switch (result.code) {
        case 'settled': return [
          `Contas simplificadas ✅ ${formatCents(result.offsetCents)} se compensaram.`,
          result.restCents ? `Agora ${result.restDebtor === me.tag ? `você deve ${formatCents(result.restCents)} para ${who}` : `${who} te deve ${formatCents(result.restCents)}`}.` : `Você e ${who} estão quites.`,
          told(result, `Avisei ${who}.`),
        ].join(' ');
        case 'declined': return `Tudo bem, cada conta continua como estava. Avisei ${who}.`;
        case 'changed': return `As contas mudaram depois dessa proposta, então ela não vale mais, e nada foi alterado. Para propor de novo: *juntar as contas com ${who}*`;
        case 'accepted_before': return 'Essa proposta já tinha sido aceita.';
        case 'busy': return { busy: true, message: BUSY };
        default: return 'Essa proposta não vale mais.';
      }
    },
    list: async (tag) => await Promise.all((await settlements.waitingOn(tag)).map(async (record) => {
      const described = await settlements.describe(tag, record);

      return { ...described, id: record.id, label: `${described.who} quer juntar as contas de vocês em um pagamento só` };
    })),
  });

  const planNotice = noticeOf(PLAN, {
    async decide(me, { charge, id, who }, agreed) {
      const result = await plans.answer(me, id, agreed);

      switch (result.code) {
        case 'agreed': return ['Combinado ✅', `*${chargeTitle(charge)}* fica em ${result.parcels.length} vezes:`, ...parcelLines(result.parcels), told(result, `Avisei ${who}.`)].join('\n').replace('✅\n', '✅ ');
        case 'declined': return `Certo, a conta continua como estava. ${told(result, `Avisei ${who}.`)}`;
        case 'changed': return 'O valor da conta mudou depois dessa proposta, então ela não vale mais. Nada foi alterado.';
        case 'busy': return { busy: true, message: BUSY };
        default: return 'Essa proposta não vale mais.';
      }
    },
    async list(tag) {
      const [waiting, names] = await Promise.all([plans.waitingOn(tag), nicknames(tag)]);

      return waiting.map(({ charge, id, parcels }) => {
        const [other, otherName] = charge.tagDestino === tag ? [charge.tagOrigem, charge.nomeOrigem] : [charge.tagDestino, charge.nomeDestino];
        const who = names.get(other) || firstName(otherName) || 'Alguém';

        return {
          charge, id, label: `${who} propôs acertar ${chargeTitle(charge)} em ${amountText(parcels.map(({ cents }) => cents))}`, options: AGREE_OPTIONS, text: planText(charge, tag, who), who,
        };
      });
    },
  });
  const notices = [nettingNotice, planNotice];

  // As linhas para a central de pendências. O código diz de que assunto é cada uma.
  async function pending(tag) {
    const session = { tag };
    const items = (await Promise.all(notices.map(async (notice) => (await notice.waiting(session)).map(({ id, label }) => ({ line: label, ref: `${notice.kind}:${id}` }))))).flat();
    const sent = await mine(tag);

    return {
      groups: items.length ? [{ heading: '🤝 *Propostas para você responder*', items }] : [],
      // Uma linha para todas. `refs` diz de quais propostas ela fala.
      waiting: sent.length ? [{
        line: `🤝 ${sent.length === 1 ? 'Uma proposta sua espera' : `${sent.length} propostas suas esperam`} resposta: ${sent.map(({ nome }) => nome).join('; ')}. Para desistir: *cancelar proposta*`,
        refs: sent.map(({ id, tipo }) => `${tipo}:${id}`),
      }] : [],
    };
  }

  // Dá para juntar as contas com essa pessoa agora?
  const canNet = async (me, other) => (await settlements.preview(me, other)).code === 'plan';

  async function process(session, text) {
    const command = parseAgreementCommand(normalizedCommand(text));

    switch (command?.action) {
      case 'netting': return await netting(session, command);
      case 'reminders': return await reminders(session, command);
      case 'withdraw': return await withdraw(session, command);
      default: return null;
    }
  }

  const optionOf = ({ opcoes }, command) => Object.values(opcoes || {})[Number(command.match(/^(?:(?:o|a|com o|com a|numero|opcao) )*(\d{1,2})[ªº]?$/)?.[1]) - 1] ||
    Object.values(opcoes || {}).filter(({ nome }) => command.length > 2 && normalizedCommand(nome).includes(command.replace(/^(?:com )?(?:[oa] )?/, '')))[0] || null;

  const isAnswerTo = (pending, said) => pending?.tipo === 'agreement_send' ? said.yes || said.no : pending?.tipo === 'agreement_pick' ? Boolean(optionOf(pending, normalizedCommand(said.text))) : false;

  // Devolve null quando a mensagem não responde à pergunta. `once` roda a ação uma única vez por pergunta.
  async function answer(session, pending, said, once = async (execute) => await execute()) {
    const act = async (work) => {
      const result = await once(work);

      return result?.busy ? { message: result.message, pendingAction: { ...pending, id: undefined } } : result;
    };

    if (pending.tipo === 'agreement_send') {
      return said.no ? NOTHING_CHANGED : said.yes ? await act(async () => await sendNetting(session, pending)) : null;
    }

    const option = optionOf(pending, normalizedCommand(said.text));

    if (!option) {
      return said.no ? NOTHING_CHANGED : null;
    }

    return pending.acao === 'desistir' ? await act(async () => await takeBack({ phone: session.phone, tag: sessionTag(session) }, option))
      : await act(async () => await showNetting(session, option.tag));
  }

  async function showNetting(session, other) {
    const world = await board.load(session);
    const plan = await settlements.preview(world.me, other);

    return plan.code === 'plan' ? showPlan(world, other, plan) : noPlan(world, other, plan);
  }

  return { answer, canNet, isAnswerTo, notices, pending, process, questions: QUESTIONS };
}

module.exports = { createAgreementService };
