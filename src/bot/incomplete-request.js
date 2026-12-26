'use strict';

const { isAccountName } = require('../bank/classify');
const { parsearParcelamento } = require('../expense-parser');
const { hasAmount } = require('./amount-text');
const { VALUE_SLOT, limitCommand } = require('./command-builder');
const { normalizedCommand, plainValue } = require('./finance-utils');
const { loanReply, readLoan } = require('./lent-money');
const { DETAIL_SLOT, TIMES_SLOT } = require('./missing-piece');
const { sessionTag } = require('./user-data');

// Pedidos que vieram pela metade: "limite mercado", "tenho na conta", "comprei um celular em 10x". O bot
// pergunta só o que falta, e a resposta entra no comando que ele já montou.
const WANTS = '(?:(?:eu|quero|queria|preciso|preciso de|vou|gostaria de|me ajuda a|como) )*';
const CREATE = '(?:(?:cri|coloc|defin|bot|adicion|faz|p[oõ]|quer|cadastr|ativ)\\w* )?';
const LIMIT = new RegExp(`^${WANTS}${CREATE}(?:(?:um|uma|o|meu|novo|de) )*(?:limite|alerta|teto)(?: (?:de )?gastos?| mensal| (?:por|no|do) mes)*(?: (?:(?:d[eoa]|para|pr[ao]|em|n[oa]|com) )?(?:[oa] )?(\\D{2,30}))?$`);
const LIMIT_WHEN = /^me avis[ae](?: (?:quando|se))?(?: eu)? (?:gastar|passar|estiver gastando) (?:muito|demais|bastante|dinheiro demais)(?: (?:com|em|n[oa]|de) (?:[oa] )?(\D{2,30}))?$/;
const BANK_LIMIT = /^(?:meu )?(?:cartao|credito|cheque especial)\b/;
const OTHER_PERIOD = /^(?:diario|semanal|anual|por (?:dia|semana|ano))$/;

const SAME_WORDS = '(?: (?:um |uma |algum )?(?:dinheiro|grana|pouco|valor|algo|pix|deposito))?';
const BALANCE = /^(?:(?:eu )?(?:tenho|tem)(?: dinheiro)? (?:na|em)(?: minha)? conta|(?:(?:mud|atualiz|inform|corrig|alter|diz|coloc|anot)\w+ )(?:o )?(?:meu )?saldo(?: (?:da|na)(?: minha)? conta| d?no banco)?|(?:o )?(?:meu )?saldo(?: (?:da|na)(?: minha)? conta)? (?:e|esta em|esta))$/;
const RESERVE = /^(?:eu )?(?:ja )?tenho (?:uma |alguma )?reserva(?: de emergencia| guardada| financeira)?$/;
const SPARE = /^(?:(?:eu )?tenho (?:um |uma |algum )?(?:dinheiro|grana)(?: (?:parad[oa]|sobrando|guardad[oa]|disponivel|extra))*(?: para (?:investir|aplicar|render))?|(?:me )?sobrou (?:um |uma |algum )?(?:dinheiro|grana|troco)(?: (?:esse|este|nesse|no|do|da|desse) .{1,20})?|quero investir (?:um |uma |meu |algum )?(?:dinheiro|grana))$/;
const SET_ASIDE = /^(?:(?:quero|preciso|vou|queria) )?(?:separar|reservar)(?: (?:um |uma |algum )?(?:dinheiro|grana|valor))?(?: (?:para|pra|pro) (?:[oa] )?(\D{2,40}))?$/;

const HOW_TO = [
  [/^(?:gastei|comprei|paguei|gasto|nov[oa] (?:gasto|compra|despesa)|(?:anot|registr|lanc)(?:ar|a|e)(?: (?:um |uma )?(?:gasto|compra|despesa|conta|coisa))?|(?:adicion|cadastr)(?:ar|a|e) (?:um |uma )?(?:gasto|compra|despesa)|inclu(?:ir|i|a) (?:um |uma )?(?:gasto|compra|despesa)|(?:gastei|comprei|paguei) (?:um |uma )?(?:gasto|compra|conta|coisa))$/,
    'Quanto foi, e com o quê? Exemplo: *50 no mercado*.'],
  [/^(?:r\$ ?)?\d[\d.,]*(?: mil)?(?: reais)? (?:todo (?:santo )?dia \d{1,2}|(?:todo|por|ao|cada) mes|mensa(?:l|is))$/,
    'Esse valor é o seu salário ou uma conta?\n• Salário: *recebo 3000 todo dia 5*\n• Conta: *aluguel 900 todo dia 10*'],
  [/^(?:(?:adicion|cadastr|inclu|coloc|cri|nov)\w+ )(?:uma? |a |minha |nova )*conta(?: (?:fixa|mensal|nova|do mes|para pagar|a pagar))?$/,
    'Qual conta? Envie com o valor e o dia: *luz 150 todo dia 10*.\nSe for só desta vez: *boleto 300 dia 28*.'],
  [/^(?:(?:a|minha|uma) )?conta d[aeo] (?:agua|luz|gas|internet|telefone|celular|energia|tv|condominio)$/,
    'Já pagou? Envie com o valor, assim: *paguei luz 150*.\nPara eu separar o dinheiro dela todo mês: *luz 150 todo dia 10*.'],
  [/^mov(?:er|a|e) (?!.* para )(?:o |a )?\D{2,40}$/, 'Para qual categoria? Envie assim: *mover uber para Trabalho*.\nPara ver as que existem: *minhas categorias*.'],
  [/^(?:mud|troc|corrig|alter)\w+(?: a| de)? categoria$/, 'De qual gasto, e para qual categoria? Envie assim: *mover uber para Trabalho*.'],
  [/^(?:cri\w+|nova|adicion\w+|cadastr\w+)(?: uma| nova)* categoria$/, 'Qual é o nome dela? Envie assim: *criar categoria Trabalho*.'],
  [/^(?:mud|alter|corrig|troc)\w+(?: a| minha)* meta$/, 'Qual meta, e para quanto? Envie assim: *mudar meta Viagem para 6000*.'],
  [/^(?:quero )?(?:simul\w+|fazer uma simulacao)(?: (?:uma |um )?(?:compra|parcelamento|investimento))?$|^quanto (?:rende|renderia)$/,
    'O que você quer simular?\n• Uma compra: *posso comprar celular de 1500 em 10x?*\n• Um investimento: *quanto rende 1000 em 1 ano?*'],
];
const IN_COUNT = /\s+(?:(?:em|de|por)\s+)?(\d{1,2})\s*(?:x|vezes|parcelas)\b/i;
const SAMPLE = { total: 1000, times: 10 };

const ask = (message, comando) => ({ message, pending: { acao: 'valor', comando } });

// O nome do jeito que a pessoa escreveu, com os acentos. Ele fica no fim da frase.
function asTyped(text, name) {
  return String(text).normalize('NFC').trim().replace(/[?!.]+$/, '').split(/\s+/).slice(-name.split(' ').length).join(' ');
}

// "Comprei um celular em 10x": falta o total. "Parcelei o celular": faltam o total e as vezes.
function readInstallments(text) {
  const typed = String(text).trim().replace(/[!.]+$/, '');

  if (hasAmount(typed.replace(IN_COUNT, ' '))) {
    return null;
  }

  const [found, count] = typed.match(IN_COUNT) || [];
  const template = found
    ? typed.replace(found, ` ${VALUE_SLOT} em ${count}x`)
    : `${typed} ${VALUE_SLOT} em ${TIMES_SLOT}x`;
  const sample = parsearParcelamento(template.replace(VALUE_SLOT, plainValue(SAMPLE.total)).replace(TIMES_SLOT, String(SAMPLE.times)));

  return sample?.valor === SAMPLE.total && sample.parcelas === (Number(count) || SAMPLE.times)
    ? ask(`Quanto foi *${sample.desc}* no total? 💸 Se só souber a parcela, responda assim: *${count || 10}x de 150*.`, template)
    : null;
}

function createIncompleteRequests({ canCharge = false, financeData, loadFriends = async () => [] }) {
  // "Limite mercado" e "me avise quando eu gastar muito com ifood": falta o valor.
  async function askLimit(session, text, name) {
    if (BANK_LIMIT.test(name) || isAccountName(name)) {
      return 'Esse limite é o banco que controla. Aqui dá para criar um limite de gastos: *limite de 300 para mercado*.';
    }

    if (OTHER_PERIOD.test(name)) {
      return 'Os limites valem para o mês. Envie assim: *limite de 300 para mercado*.\nPara ver quanto dá por dia: *quanto posso gastar?*';
    }

    const custom = name ? await financeData.read(sessionTag(session), 'categorias') : null;
    const { command, error } = limitCommand({ categoria: name, valor: SAMPLE.total }, custom || {});

    return command
      ? ask(`Qual é o limite por mês${name ? ` para *${asTyped(text, name)}*` : ''}? Responda só o valor, como *300*.`, command.replace(plainValue(SAMPLE.total), VALUE_SLOT))
      : error;
  }

  // Antes dos outros comandos: sem o valor, eles só repetiriam o exemplo.
  async function process(session, text) {
    const command = normalizedCommand(text);
    const limit = hasAmount(text) ? null : command.match(LIMIT) || command.match(LIMIT_WHEN);

    return limit ? await askLimit(session, text, limit[1] || null) : null;
  }

  // Depois de todos: ninguém entendeu a frase.
  async function finish(session, text) {
    const loan = readLoan(text) && loanReply(text, { canCharge, friends: canCharge ? await loadFriends(session) : [] });

    if (loan) {
      return loan;
    }

    const command = normalizedCommand(text);
    const [aside, target] = command.match(SET_ASIDE) || [];
    const [, howTo] = HOW_TO.find(([pattern]) => pattern.test(command)) || [];

    if (aside) {
      return target
        ? ask(`Quanto você quer separar para *${asTyped(text, target)}*? Responda só o valor.`, `separar ${VALUE_SLOT} para ${asTyped(text, target)}`)
        : 'Quanto, e para quê? Envie assim: *separar 300 para o dentista*.\nPara guardar todo mês, veja: *quanto devo guardar?*';
    }

    if (new RegExp(`^(?:recebi|ganhei|entrou|caiu)${SAME_WORDS}$`).test(command)) {
      return ask('Quanto entrou? Responda o valor e de onde veio, como *500 de freela*.\nSe foi o salário, conte assim: *recebo 3000 todo dia 5*.', `recebi ${DETAIL_SLOT}`);
    }

    if (new RegExp(`^(?:guardei|economizei|poupei|juntei|investi|apliquei)${SAME_WORDS}$`).test(command)) {
      return ask(`Boa! 👏 Quanto você ${/^(?:investi|apliquei)/.test(command) ? 'investiu' : 'guardou'}?`, `guardei ${VALUE_SLOT}`);
    }

    if (BALANCE.test(command)) {
      return ask('Quanto você tem na conta agora? Responda só o valor.', `tenho ${VALUE_SLOT} na conta`);
    }

    if (RESERVE.test(command)) {
      return ask('Quanto você tem na reserva? Responda só o valor.', `minha reserva é ${VALUE_SLOT}`);
    }

    return SPARE.test(command)
      ? ask('Boa! 🎉 Quanto é? Com o valor eu mostro o que combina com o seu momento.', `tenho ${VALUE_SLOT} para investir`)
      : howTo || null;
  }

  return { finish, process };
}

module.exports = { createIncompleteRequests, readInstallments };
