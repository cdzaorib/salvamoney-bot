'use strict';

const { shortDate } = require('../social/charge-texts');
const { readRecurring } = require('./agreement-commands');
const { MONTH_NAMES } = require('./date-text');
const { firstName, formatCents, joinNames, normalizedCommand, parsePositiveMoney, toCents } = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { sessionTag } = require('./user-data');

// As divisões de todo mês: o aluguel, a internet, a assinatura. No dia combinado o bot pergunta a quem paga se já pode
// enviar, porque o valor e as pessoas mudam: nada é cobrado de ninguém sem esse "sim". As regras ficam em
// src/social/recurring-splits.js.
const QUESTIONS = new Set(['repeat_confirm', 'repeat_pick']);
const KIND = 'recorrente';
const KEPT = 'Sem problema, fica guardado em *pendências*. Se não for dividir este mês, é só responder *pular*.';
const NOTHING_CHANGED = 'Tudo bem, não mudei nada.';
const BUSY = 'Ainda estou terminando outra mudança nas suas contas. Tente de novo em alguns segundos.';
const OPTIONS = [
  { action: 'enviar', label: 'Enviar', say: 'pode enviar' },
  { action: 'pular', label: 'Pular este mês', say: 'pular este mês' },
  { action: 'parar', label: 'Parar de repetir', say: 'parar de repetir' },
];

const SEND = /^(?:(?:sim|pode|ok|ja|claro|isso)[, ]+)*(?:(?:mand|envi|cobr|divid)(?:ar?|e|ir))(?: (?:ai|sim|ja|as cobrancas|as solicitacoes|para (?:eles|elas|todos)|pra (?:eles|elas|todos|todo mundo)|tudo|igual|normal))*$/;
const SKIP = /^(?:(?:pode )?pul(?:ar?|e)|(?:n?est[ea]|n?ess[ea]) (?:mes )?nao|nao (?:n?est[ea]|n?ess[ea]) mes|(?:n?est[ea]|n?ess[ea]) mes nao (?:precisa|vai ter|tem|teve))(?: (?:n?est[ea]|n?ess[ea]) (?:mes|vez))?$/;
const STOP = /^(?:(?:pode )?(?:parar?|pare) de (?:repetir|dividir|cobrar)|nao (?:quero )?repet(?:ir|e|a)(?: mais)?|encerr(?:ar?|e)|nao vai ter mais|acabou)(?: (?:isso|essa(?: conta| divisao)?))?$/;
const VALUE = /^(?:(?:mas|na verdade|so que)[, ]+)?(?:(?:n?est[ea]|n?ess[ea]) (?:mes|vez) )?(?:(?:foi|deu|veio|ficou(?: em)?|e|eh|sao|subiu para|baixou para|o (?:valor|total) (?:foi|e|eh|deu|ficou em)) )?(?:r\$ ?)?(\d[\d.,]*)(?: reais| conto| pila)?(?: (?:n?est[ea]|n?ess[ea]) (?:mes|vez))?$/;

const loose = (action, extra) => ({ action, strength: 'loose', ...extra });
const bare = (action, extra) => ({ action, strength: 'bare', ...extra });
const monthName = (month) => MONTH_NAMES[Number(month.slice(5)) - 1];

function createRepeatService({ friendService, inbox, recurring, reminds = false, userData }) {
  const meOf = (session) => ({ phone: session.phone, tag: sessionTag(session) });
  const total = ({ kind, participants, totalCents }) => (kind === 'split' ? totalCents : participants.reduce((all, { cents }) => all + cents, 0));
  const nextLine = (rule) => `A próxima é em ${shortDate(rule.next)}.`;

  // Os nomes do jeito que a pessoa chama os amigos hoje, e não no dia em que a repetição foi criada.
  async function withNames(tag, draft) {
    const names = await friendService.nicknamesOf(tag);

    return { ...draft, participants: Object.values(draft.participants).map((person) => ({ ...person, apelido: names.get(person.tag) || firstName(person.apelido) || 'Alguém' })) };
  }

  const partLines = (draft) => [
    ...(draft.kind === 'split' ? [`Total: ${formatCents(draft.totalCents)}`, ...(draft.payerCents ? [`Com você: ${formatCents(draft.payerCents)}`] : [])] : []),
    ...draft.participants.map(({ apelido, cents }) => `${apelido}: ${formatCents(cents)}`),
  ];

  // ─── A PERGUNTA DO MÊS ────────────────────────────────────
  async function describe(tag, rule) {
    const draft = await withNames(tag, rule.modelo);

    return {
      id: rule.id,
      label: `${draft.description} de ${monthName(rule.month)}: ${formatCents(total(draft))} com ${joinNames(draft.participants.map(({ apelido }) => apelido))}`,
      options: OPTIONS,
      rule,
      text: [
        `🔁 *${draft.description}* de ${monthName(rule.month)}: já posso ${draft.kind === 'split' ? 'dividir' : 'cobrar'}?`,
        '',
        ...partLines(draft),
        '',
        `Se o valor mudou, é só me dizer quanto foi.`,
      ].join('\n'),
    };
  }

  const waiting = async (tag) => await Promise.all((await recurring.waitingOn(tag)).map(async (rule) => await describe(tag, rule)));

  // Chamado de tempos em tempos pelo servidor. Pergunta uma vez por mês; sem resposta, a divisão fica nas pendências.
  async function askDue(tag) {
    const due = (await recurring.waitingOn(tag)).filter(({ isAsked }) => !isAsked);
    const contact = due.length ? await userData.getContact(tag) : null;
    let asked = 0;

    for (const rule of contact?.phone ? due : []) {
      const { id, options, text } = await describe(tag, rule);

      // Marca antes de enviar: uma queda no meio do caminho não faz a mesma pergunta chegar duas vezes.
      await recurring.markAsked(tag, rule);
      asked += (await inbox.ask(contact, { id, kind: KIND, options, text })).ok ? 1 : 0;
    }

    return asked;
  }

  // ─── RESPONDER ────────────────────────────────────────────
  function read(text, { agreed, later, leave, no, sure }) {
    const command = normalizedCommand(text);
    const [, digit] = command.match(/^(?:(?:a )?opcao |numero )?([1-9])$/) || [];
    const [, value] = digit ? [] : command.match(VALUE) || [];

    if (digit) {
      return bare('opcao', { number: Number(digit) });
    }

    if (value && parsePositiveMoney(value)) {
      return loose('valor', { cents: toCents(parsePositiveMoney(value)) });
    }

    return SKIP.test(command) ? loose('pular') : STOP.test(command) ? loose('parar') : SEND.test(command) ? loose('enviar')
      : later || leave || no ? bare('adiar') : sure || agreed ? bare('enviar') : null;
  }

  const notice = {
    kind: KIND,
    read,
    waiting: async (session) => await waiting(sessionTag(session)),
    async answer(session, item, reading) {
      const me = meOf(session);
      const saved = (await inbox.open(me.tag, KIND)).find(({ id }) => id === item.id);
      const action = reading.action === 'opcao' ? Object.values(saved?.acoes || OPTIONS.map((option) => option.action))[reading.number - 1] : reading.action;

      switch (action) {
        case 'adiar': return KEPT;
        case 'enviar': return await finish(me, item.id, async () => await send(me, item.rule));
        case 'parar': return await finish(me, item.id, async () => await stop(me, item.rule));
        case 'pular': return await finish(me, item.id, async () => await skip(me, item.rule));
        case 'valor': return await askValue(me, item.rule, reading.cents);
        default: return { message: `Esse número não está entre as opções.\n\n${item.text}\n\n${OPTIONS.map(({ label }, index) => `${index + 1}. ${label}`).join('\n')}` };
      }
    },
  };

  // Só fecha o aviso quando a pergunta foi mesmo respondida.
  async function finish(me, id, work) {
    const result = await work();

    if (!result?.busy) {
      await inbox.close(me.tag, KIND, id);
    }

    return result;
  }

  // "Foi 1600": mostra como fica antes de enviar.
  async function askValue(me, rule, cents) {
    const { code, draft } = await recurring.preview(me.tag, rule.id, cents);

    if (code !== 'plan') {
      return code === 'invalid_value' ? 'Com esse valor, alguém ficaria com menos de um centavo. Qual foi o total?' : 'Essa divisão já foi resolvida.';
    }

    const named = await withNames(me.tag, draft);

    return {
      message: [`*${named.description}* de ${monthName(rule.month)} fica assim:`, '', ...partLines(named), '', 'Posso enviar?'].join('\n'),
      pendingAction: { cents, regra: rule.id, tipo: 'repeat_confirm' },
    };
  }

  async function send(me, rule, totalCents = null) {
    const result = await recurring.send(me, rule.id, { totalCents });
    const draft = result.draft ? await withNames(me.tag, result.draft) : null;
    const after = await recurring.get(me.tag, rule.id);

    switch (result.code) {
      case 'created': {
        const names = joinNames(draft.participants.map(({ apelido }) => apelido));
        const isTold = result.told?.every(({ ok }) => ok);

        return [
          `*${draft.description}* de ${monthName(result.rule.month)} enviado ✅ ${formatCents(total(draft))} com ${names}.`,
          isTold ? '' : 'Algum aviso não saiu agora. Ele vai assim que for possível.',
          draft.kind === 'split' && draft.payerCents
            ? `${result.reused ? 'O gasto que já estava anotado passou a contar só a sua parte' : 'O seu gasto ficou em'}${result.reused ? ':' : ''} ${formatCents(draft.payerCents)}.` : '',
          after ? nextLine(after) : '',
        ].filter(Boolean).join(' ');
      }
      case 'created_before': return `A divisão de ${monthName(rule.month)} já tinha sido enviada.`;
      case 'not_friends': return `Você e ${joinNames(result.people.map(({ apelido }) => apelido))} não são mais amigos por aqui, então nada foi enviado. Para encerrar: *parar de repetir ${rule.modelo.description.toLowerCase()}*`;
      case 'not_due': return after ? nextLine(after) : 'Essa divisão já foi resolvida.';
      case 'busy': return { busy: true, message: BUSY };
      case 'expense_changed': return { busy: true, message: 'O gasto deste mês mudou enquanto a gente conversava. Tente de novo.' };
      default: return result.code === 'not_found' ? 'Essa divisão não se repete mais.' : 'Não consegui enviar essa divisão. Nada foi gravado.';
    }
  }

  async function skip(me, rule) {
    const { code, rule: after } = await recurring.skip(me, rule.id);

    return code === 'skipped' ? `Certo, *${rule.modelo.description}* de ${monthName(rule.month)} fica de fora. ${nextLine(after)}` : 'Essa divisão já foi resolvida.';
  }

  async function stop(me, rule) {
    const { code } = await recurring.stop(me, rule.id);

    return code === 'stopped' ? `Certo, *${rule.modelo.description}* não se repete mais. O que já foi enviado continua valendo.` : 'Essa divisão já não se repetia.';
  }

  // ─── VER, MUDAR E ENCERRAR ────────────────────────────────
  async function lineOf(tag, rule) {
    const draft = await withNames(tag, rule.modelo);

    return `${draft.description}: ${formatCents(total(draft))} com ${joinNames(draft.participants.map(({ apelido }) => apelido))}, todo dia ${rule.dia}. ${rule.isDue ? `A de ${monthName(rule.month)} espera o seu ok em *pendências*` : `Próxima em ${shortDate(rule.next)}`}`;
  }

  async function show(me) {
    const rules = await recurring.list(me.tag);

    if (!rules.length) {
      return 'Você ainda não tem divisões que se repetem. Para criar uma: *dividir 1500 de aluguel com* o nome do amigo *todo mês dia 10*.';
    }

    const [{ dia, modelo }] = rules;
    const name = modelo.description.toLowerCase();
    // Os exemplos usam uma conta da própria pessoa, com um valor e um dia diferentes dos de hoje.
    const amount = Math.ceil(total({ ...modelo, participants: Object.values(modelo.participants) }) * 1.1 / 1000) * 10;
    const lines = await Promise.all(rules.map(async (rule) => await lineOf(me.tag, rule)));

    return [
      '🔁 *Divisões de todo mês*',
      '',
      ...lines.map((line) => `• ${line}`),
      '',
      reminds ? 'Eu sempre pergunto antes de enviar.' : 'Nenhuma é enviada sem o seu ok: no dia, ela aparece em *pendências*.',
      `Para mudar: *mudar o valor da divisão de ${name} para ${amount}* ou *mudar o dia da divisão de ${name} para ${dia === 5 ? 10 : 5}*. Para encerrar: *parar de repetir ${name}*`,
    ].join('\n');
  }

  // De qual divisão a pessoa fala. Todas as palavras precisam estar no nome da conta ou no de quem participa.
  async function find(tag, about) {
    const rules = await recurring.list(tag);
    const words = normalizeNickname(about || '').split(' ').filter((word) => word.length > 1 && !/^(?:com|de|do|da|dos|das|os|as|divisao|conta)$/.test(word));

    return rules.filter(({ modelo }) => {
      const known = ` ${normalizeNickname([modelo.description, ...Object.values(modelo.participants).map(({ apelido }) => apelido)].join(' '))} `;

      return words.every((word) => known.includes(` ${word} `));
    });
  }

  async function change(me, rule, { amount, day }) {
    const { code, rule: after } = await recurring.change(me, rule.id, { day, totalCents: amount ? toCents(amount) : null });

    if (code !== 'changed') {
      return code === 'not_found' ? 'Essa divisão já não se repetia.' : code === 'invalid_day' ? 'O dia precisa ser de 1 a 31.' : 'Com esse valor, alguém ficaria com menos de um centavo. Qual é o total?';
    }

    const draft = await withNames(me.tag, after.modelo);

    return amount
      ? [`Pronto ✅ *${draft.description}* passa a ser assim, a partir de ${shortDate(after.next)}:`, '', ...partLines(draft)].join('\n')
      : `Pronto ✅ *${draft.description}* agora se repete todo dia ${after.dia}. ${after.isDue ? 'A deste mês já está em *pendências*.' : nextLine(after)}`;
  }

  async function process(session, text) {
    const command = readRecurring(normalizedCommand(text));

    if (!command) {
      return null;
    }

    const me = meOf(session);

    if (command.action === 'recurring_list') {
      return await show(me);
    }

    const found = await find(me.tag, command.about);

    if (!found.length) {
      // "Parar de repetir os avisos" pode ser outro assunto: só responde quem tem alguma divisão assim.
      const hasAny = (await recurring.list(me.tag)).length > 0;

      return hasAny ? `Não encontrei uma divisão mensal com esse nome. Veja as suas: *divisões mensais*` : null;
    }

    const isStop = command.action === 'recurring_stop';

    if (found.length === 1) {
      return isStop ? await finish(me, found[0].id, async () => await stop(me, found[0])) : await change(me, found[0], command);
    }

    const options = await Promise.all(found.map(async (rule) => ({ id: rule.id, nome: await lineOf(me.tag, rule) })));

    return {
      message: ['Qual delas?', '', ...options.map(({ nome }, index) => `${index + 1}. ${nome}`)].join('\n'),
      pendingAction: { acao: isStop ? 'parar' : 'mudar', dados: { amount: command.amount || null, day: command.day || null }, opcoes: options, tipo: 'repeat_pick' },
    };
  }

  const optionOf = ({ opcoes }, command) => Object.values(opcoes || {})[Number(command.match(/^(?:(?:o|a|numero|opcao) )*(\d{1,2})[ªº]?$/)?.[1]) - 1] || null;

  function isAnswerTo(pending, said) {
    const command = normalizedCommand(said.text);

    return pending?.tipo === 'repeat_confirm' ? said.yes || said.no || SEND.test(command) || VALUE.test(command) : pending?.tipo === 'repeat_pick' ? Boolean(optionOf(pending, command)) : false;
  }

  async function answer(session, pending, said, once = async (execute) => await execute()) {
    const me = meOf(session);
    const command = normalizedCommand(said.text);
    const act = async (work) => {
      const result = await once(work);

      return result?.busy ? { message: result.message, pendingAction: { ...pending, id: undefined } } : result;
    };

    if (pending.tipo === 'repeat_confirm') {
      const rule = await recurring.get(me.tag, pending.regra);
      const [, value] = command.match(VALUE) || [];

      if (!rule) {
        return 'Essa divisão não se repete mais.';
      }

      if (value && parsePositiveMoney(value)) {
        return await askValue(me, rule, toCents(parsePositiveMoney(value)));
      }

      return said.no ? KEPT : said.yes || SEND.test(command) ? await act(async () => await finish(me, rule.id, async () => await send(me, rule, pending.cents))) : null;
    }

    const option = optionOf(pending, command);

    if (!option) {
      return said.no ? NOTHING_CHANGED : null;
    }

    return await act(async () => {
      const rule = await recurring.get(me.tag, option.id);

      return !rule ? 'Essa divisão não se repete mais.' : pending.acao === 'parar' ? await finish(me, rule.id, async () => await stop(me, rule)) : await change(me, rule, pending.dados);
    });
  }

  // As linhas para a central de pendências.
  async function pending(tag) {
    const items = (await waiting(tag)).map(({ id, label }) => ({ line: label, ref: `${KIND}:${id}` }));

    return { groups: items.length ? [{ heading: '🔁 *Divisões do mês para você enviar*', items }] : [], waiting: [] };
  }

  return { answer, askDue, isAnswerTo, notices: [notice], pending, process, questions: QUESTIONS };
}

module.exports = { createRepeatService };
