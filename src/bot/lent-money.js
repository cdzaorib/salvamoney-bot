'use strict';

const { isAccountName } = require('../bank/classify');
const { VALUE_SLOT } = require('./command-builder');
const { MONEY_TEXT, formatShort, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { INVITE } = require('./missing-piece');
const { cleanLabel, titleCase } = require('./text-utils');

// Dinheiro emprestado não é gasto nem renda: ele volta. O bot diz o que dá para anotar e quem pode cobrar por aqui.
const AMOUNT = `(?:uns )?(${MONEY_TEXT})(?: reais)?`;
const WHO = '(?:[oa] |meu |minha |um |uma )*([\\p{L}][\\p{L} ]{1,30}?)';
const START = '^(?:(?:eu|hoje|ontem|j[aá]|tamb[eé]m) )*';
const END = '(?: (?:hoje|ontem))?$';
const FROM = '(?:com|d[eoa]|n[oa]|para|pr[ao]|ao?)';
const LENT = [
  new RegExp(`${START}emprestei ${AMOUNT}(?: (?:para|pr[ao]|a[o]?) ${WHO})?${END}`, 'iu'),
  new RegExp(`${START}emprestei (?:dinheiro )?(?:para|pr[ao]|a[o]?) ${WHO} ${AMOUNT}${END}`, 'iu'),
];
const LENT_NO_VALUE = new RegExp(`${START}emprestei(?: (?:um )?dinheiro)?(?: (?:para|pr[ao]|a[o]?) ${WHO})?${END}`, 'iu');
const BORROWED = [
  new RegExp(`${START}(?:peguei|pedi|tomei) ${AMOUNT} emprestad[oa]s?(?: ${FROM} ${WHO})?${END}`, 'iu'),
  new RegExp(`${START}(?:peguei|pedi|tomei) emprestad[oa]s? ${AMOUNT}(?: ${FROM} ${WHO})?${END}`, 'iu'),
];
const LENT_TO_ME = new RegExp(`^${WHO} me emprestou ${AMOUNT}${END}`, 'iu');
const OWES_ME = new RegExp(`^${WHO} (?:me deve|(?:est[aá]|t[aá]) me devendo|ficou me devendo) ${AMOUNT}(?: .{1,40})?$`, 'iu');

const clean = (value) => String(value || '').normalize('NFC').trim().replace(/[?!.]+$/, '').replace(/\s+/g, ' ');
const nameOf = (value) => titleCase(cleanLabel(value || ''));

// { kind: 'emprestou' | 'pegou' | 'deve', valor, quem }. Sem o valor, ele vem null.
function readLoan(text) {
  const said = clean(text);
  const [lent, reversed] = LENT.map((pattern) => said.match(pattern));

  if (lent || reversed) {
    return { kind: 'emprestou', quem: nameOf(lent ? lent[2] : reversed[1]), valor: parsePositiveMoney(lent ? lent[1] : reversed[2]) };
  }

  const borrowed = BORROWED.map((pattern) => said.match(pattern)).find(Boolean);

  if (borrowed) {
    return { kind: 'pegou', quem: nameOf(borrowed[2]), valor: parsePositiveMoney(borrowed[1]) };
  }

  const [, lender, lentValue] = said.match(LENT_TO_ME) || [];
  const [, debtor, owed] = said.match(OWES_ME) || [];

  if (lender || debtor) {
    return { kind: lender ? 'pegou' : 'deve', quem: nameOf(lender || debtor), valor: parsePositiveMoney(lentValue || owed) };
  }

  const missing = said.match(LENT_NO_VALUE);

  return missing ? { kind: 'emprestou', quem: nameOf(missing[1]), valor: null } : null;
}

const NOT_A_PERSON = /^(?:quem|quanto|alguem|ninguem|algo|isso)$/;
const A_BANK = /^(?:banco|financeira|crefisa|consignado)\b/;

// `canCharge` diz se dá para cobrar alguém por aqui, e `friends`, quem já pode ser cobrado.
function loanReply(text, { canCharge = false, friends = [] } = {}) {
  const { kind, quem = '', valor } = readLoan(text) || {};
  const name = normalizedCommand(quem);

  if (!kind || NOT_A_PERSON.test(name)) {
    return null;
  }

  if (!valor) {
    return {
      message: `Quanto você emprestou${quem ? ` para *${quem}*` : ''}? Responda só o valor.`,
      pending: { acao: 'valor', comando: `emprestei ${VALUE_SLOT}${quem ? ` para ${quem}` : ''}` },
    };
  }

  const amount = plainValue(valor);
  const money = formatShort(toCents(valor));
  const back = `envie *recebi ${amount}${quem ? ` de ${quem}` : ''}*.`;

  if (kind === 'pegou') {
    return A_BANK.test(name) || isAccountName(quem)
      ? `Empréstimo do banco é uma dívida. Envie assim, com os juros se souber: *dívida empréstimo ${amount} juros 3% ao mês*.`
      : [
        `Certo: você recebeu ${money} e vai devolver, então não conta como renda.`,
        'Para o seu saldo ficar certo, me conte duas coisas:',
        '1. Quanto tem na conta agora, já com esse dinheiro: *tenho 1500 na conta*',
        `2. Quando devolve: *devo ${amount} para ${quem || 'Fulano'} dia 28*`,
      ].join('\n');
  }

  if (kind === 'deve') {
    return canCharge
      ? `*${quem}* ainda não está entre seus amigos por aqui, então não consigo cobrar.\n${INVITE}\nQuando receber, ${back}`
      : `Ainda não guardo quem deve para você. Quando receber, ${back}`;
  }

  const desc = `Empréstimo${quem ? ` para ${quem}` : ''}`;
  const friend = friends.find(({ apelido }) => normalizedCommand(apelido) === name);

  return {
    message: [
      `🤝 Anoto que ${money} saíram da sua conta, como *${desc}*? Responda *SIM* ou *NÃO*.`,
      ...(friend ? [`Para cobrar por aqui: *cobrar ${amount} de ${friend.apelido}*.`] : []),
      `Quando o dinheiro voltar, ${back}`,
    ].join('\n'),
    pending: { acao: 'opcao', opcoes: [{ gasto: { cat: 'Outros', desc, valor } }] },
  };
}

module.exports = { loanReply, readLoan };
