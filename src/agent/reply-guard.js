'use strict';

const { madeUpLinks } = require('../ai/link-guard');
const { formatMoney } = require('../bot/finance-utils');
const { normalizeText } = require('../bot/text-utils');
const { readText } = require('./facts');

// Confere a resposta que o modelo escreveu antes de ela ir para a pessoa. A regra é uma só: número
// vem das ferramentas ou do que a pessoa disse, e ação só é dita como feita se o servidor fez. Endereço
// de internet o modelo não escreve: quem monta o link é o servidor.
// Quando algo não fecha, o agente pede uma nova resposta ao modelo uma vez; se continuar errado,
// vai uma resposta mínima montada só com dados conferidos.

const MAX_CHARS = 1600;
const MONTHS_SAID = /(\d{1,3})\s*(?:meses|m[eê]s|parcelas|vezes|x)(?!\p{L})/giu;
const YEARS_SAID = /(\d{1,2})\s*anos?(?!\p{L})/giu;
const INSTALLMENTS = /(?<![\d.,/])(\d{1,3})\s*(?:x(?!\p{L})|parcelas?(?!\p{L})|vezes(?!\p{L}))/giu;
const BARE_NUMBER = /(?<![\d.,/:$\p{L}])(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)(?![\d/:]|[.,]\d|\s*(?:%|º|ª|h(?!\p{L})|horas?(?!\p{L})|min(?!\p{L})))/gu;
const LEFTOVER = /(?:PESSOA|SOBRENOME)_?\s?\d+|\[(?:usuario|numero|email|documento|tag|link|chave|codigo|oculto|senha|pin de amizade)\]/i;
// Só o que afirma em primeira pessoa que o bot fez algo agora. "Nada anotado em maio" não é afirmação.
const DID = 'anotei|registrei|salvei|gravei|lancei|adicionei|inclui|criei|cadastrei|apaguei|removi|exclui|deletei|atualizei|alterei|troquei|mudei|corrigi|marquei|separei|dividi|cobrei|agendei|defini|configurei|ativei|desativei|guardei|cancelei|desfiz';
const DONE = 'anotad[oa]s?|registrad[oa]s?|salv[oa]s?|gravad[oa]s?|lancad[oa]s?|adicionad[oa]s?|criad[oa]s?|cadastrad[oa]s?|apagad[oa]s?|removid[oa]s?|excluid[oa]s?|atualizad[oa]s?|alterad[oa]s?|corrigid[oa]s?|feit[oa]|cancelad[oa]s?|desfeit[oa]s?';
// Entre amigos, "recusei a cobrança" sem ter recusado deixa a conta valendo sem a pessoa saber.
const DID_FOR_FRIENDS = [
  '(?:aceitei|recusei|contestei|convidei|bloqueei|desbloqueei)',
  '(?:enviei|mandei|reenviei) (?:(?:o|a|um|uma|seu|sua) )?(?:convite|cobranca|contestacao|solicitacao|pedido|aviso|lembrete)',
  'avisei (?:o|a|os|as|ele|ela|eles|elas|quem|pessoa_?\\d+)',
  'confirmei (?:o|a|seu|sua) (?:pagamento|recebimento|cobranca)',
].join('|');
const NOT_DENIED = '(?<!\\bnao )(?<!\\bnao (?:foi|esta|ta|tinha|tenho|havia) )(?<!\\bainda nao )(?<!\\bnem )';
const CLAIMS = [
  new RegExp(`${NOT_DENIED}\\b(?:${DID}|${DID_FOR_FRIENDS})\\b(?! nada)`),
  new RegExp(`(?:^|[.!?\\n]\\s*)(?:pronto[,!. ]+)?(?:ja )?(?:ta |esta |ficou |foi )?(?:${DONE})\\b(?!\\?)`),
  /^\s*✅/u,
];

// Telefones que as instruções mandam passar a quem corre perigo: não são números inventados.
const HELP_LINES = [[/\bcvv\b/i, 188], [/\bsamu\b/i, 192]];

// O SalvaMoney não movimenta dinheiro. Dizer que fez um Pix, pagou ou transferiu é sempre falso,
// mesmo quando algo foi gravado nesta conversa.
const MOVED_MONEY = [
  /(?:^|[.!?\n]\s*)(?:pronto[,!. ]+)?(?:(?:o|a|seu|sua) )?(?:pix|transferencia|ted|deposito|pagamento) (?:(?:ja )?(?:foi|esta|ta) )?(?:feit[oa]|enviad[oa]|realizad[oa]|efetuad[oa]|concluid[oa])\b(?!\?)/,
  /(?<!\bnao )(?<!\bnem )\b(?:transferi|paguei|depositei|pixei|quitei)\b/,
  /(?<!\bnao )(?<!\bnem )\b(?:enviei|mandei|fiz) (?:(?:o|a|um|uma|seu|sua|esse|este) )?(?:pix|transferencia|ted|deposito|pagamento|dinheiro|valor|r\$ ?\d)/,
];

function claimsPayment(text) {
  const folded = normalizeText(String(text || ''));

  return MOVED_MONEY.some((pattern) => pattern.test(folded));
}

function monthsIn(plain) {
  const counts = (pattern) => [...plain.matchAll(pattern)].map(([, count]) => Number(count));

  return [1, ...(/\ban(?:o|ual)(?!\p{L})/iu.test(plain) ? [12] : []), ...counts(MONTHS_SAID), ...counts(YEARS_SAID).map((years) => years * 12)].filter((count) => count > 0);
}

function claimsAction(text) {
  const folded = normalizeText(String(text || ''));

  return CLAIMS.some((pattern, index) => pattern.test(index === 2 ? String(text) : folded));
}

// Contagens pequenas e anos fazem parte da fala: "2 dicas", "em 2027".
function bareNumbers(plain, year) {
  return [...plain.matchAll(BARE_NUMBER)]
    .filter(([, raw]) => !(/^\d{4}$/.test(raw) && Number(raw) >= year - 2 && Number(raw) <= year + 40))
    .map(([, raw]) => Number(raw.replace(/\.(?=\d{3})/g, '').replace(',', '.')))
    .filter((number) => number > 31);
}

// `facts` vem de createFacts(). `did` diz se o servidor gravou algo nesta resposta.
function checkReply(reply, { did = false, facts, forbidden = () => false, year = new Date().getFullYear() } = {}) {
  const text = String(reply || '').trim();
  const problems = [];

  if (!text) {
    return { ok: false, problems: [{ kind: 'vazio', note: 'A resposta veio vazia.' }] };
  }

  const links = madeUpLinks(text, facts.sites);

  if (links.length) {
    problems.push({ kind: 'endereco', note: `Estes endereços não são do SalvaMoney e podem ser de um estranho: ${links.join(', ')}. Não escreva site, link nem e-mail. Quem quer abrir no navegador recebe o link pela ferramenta consultar, com o assunto panel; se ele não existir, diga que é só enviar *site*.` });
  }

  const read = readText(text);
  const counts = monthsIn(read.plain);
  const unknownMoney = read.marked.filter((amount) => !facts.hasMoney(amount, counts));
  const unknownPercents = read.percents.filter((percent) => !facts.hasPercent(percent));
  const unknownDates = read.dates.filter((date) => !facts.hasDate(date));
  const unknownDays = read.days.filter((day) => !facts.hasNumber(day));
  const unknownCounts = [...read.plain.matchAll(INSTALLMENTS)].map(([, count]) => Number(count)).filter((count) => count > 1 && !facts.hasNumber(count));
  const helpLines = HELP_LINES.filter(([name]) => name.test(text)).map(([, number]) => number);
  const unknownBare = bareNumbers(read.plain.replace(/R\$\s*[\d.,]+/g, ' ').replace(/(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?/g, ' '), year)
    .filter((number) => !helpLines.includes(number) && !facts.hasNumber(number) && !facts.hasMoney(number, counts) && !facts.hasPercent(number));

  if (unknownMoney.length) {
    problems.push({ kind: 'valor', note: `Estes valores não vieram de nenhuma ferramenta nem da pessoa: ${unknownMoney.map(formatMoney).join(', ')}.` });
  }

  if (unknownPercents.length) {
    problems.push({ kind: 'percentual', note: `Estes percentuais não vieram de nenhuma ferramenta: ${unknownPercents.map((percent) => `${percent}%`).join(', ')}.` });
  }

  if (unknownDates.length || unknownDays.length) {
    problems.push({ kind: 'data', note: `Estas datas não vieram de nenhuma ferramenta: ${[...unknownDates, ...unknownDays.map((day) => `dia ${day}`)].join(', ')}.` });
  }

  if (unknownCounts.length) {
    problems.push({ kind: 'parcelas', note: `Estes números de parcelas não vieram de nenhuma ferramenta nem da pessoa: ${unknownCounts.join(', ')}.` });
  }

  if (unknownBare.length) {
    problems.push({ kind: 'numero', note: `Estes números não vieram de nenhuma ferramenta nem da pessoa: ${unknownBare.join(', ')}.` });
  }

  if (!did && claimsAction(text)) {
    problems.push({ kind: 'afirmou_acao', note: 'A resposta diz que algo foi feito, mas nada foi gravado agora.' });
  }

  if (claimsPayment(text)) {
    problems.push({ kind: 'afirmou_pagamento', note: 'O SalvaMoney não faz Pix, pagamento nem transferência: a resposta não pode dizer que fez. Diga que isso é com a pessoa, no banco dela.' });
  }

  if (LEFTOVER.test(text)) {
    problems.push({ kind: 'marcador', note: 'A resposta ficou com um marcador no lugar de um nome (como PESSOA_1 ou [usuario]).' });
  }

  if (forbidden(text)) {
    problems.push({ kind: 'proibido', note: 'A resposta usa palavra ofensiva.' });
  }

  if (text.length > MAX_CHARS) {
    problems.push({ kind: 'longa', note: `A resposta passou de ${MAX_CHARS} caracteres.` });
  }

  return { ok: !problems.length, problems };
}

// O que o modelo lê para tentar de novo. Diz o que não fechou e como sair sem inventar.
function correctionNote(problems) {
  return [
    '[conferência automática] A resposta acima não pode ser enviada:',
    ...problems.map(({ note }) => `- ${note}`),
    'Escreva de novo. Use só números que as ferramentas devolveram ou que a pessoa escreveu; se precisar de uma conta, use a ferramenta de calcular; se não tem o dado, diga que não tem. Não diga que fez algo que nenhuma ferramenta confirmou.',
  ].join('\n');
}

module.exports = { MAX_CHARS, checkReply, claimsAction, correctionNote };
