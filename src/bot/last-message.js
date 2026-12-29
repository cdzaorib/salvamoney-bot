'use strict';

const { MONEY_TEXT, formatShort, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { normalizeText } = require('./text-utils');
const { readChange, saysAmount, saysItIsWrong, withAmount } = require('./value-fix');

const KEEP_MS = 30 * 60 * 1000;
const JUST_AMOUNT = new RegExp(`^(${MONEY_TEXT})(?: reais)?$`, 'i');
// "Quanto foi?" e "De quanto é o boleto?" pedem um valor. "Por quanto tempo?" e "quer guardar? SIM", não.
const ASKS_AMOUNT = /(?<!\p{L}|por )(?:quanto|qual (?:é |foi )?(?:o (?:novo )?(?:valor|limite)|sua renda))(?!\p{L})[^?]*\?/iu;
const ASKS_YES = /\bSIM\b/;

// A última coisa que a pessoa disse, e se ela foi anotada. Depois de "posso comprar um tênis de 300?",
// "na verdade é 350" fala do tênis, não do gasto anterior. Fica só na memória e por pouco tempo.
function createLastMessage({ isLastQuestion = () => true, now = () => new Date() } = {}) {
  const said = new Map();
  const isOld = ({ at }) => now().getTime() - at > KEEP_MS;

  // "Errei" e "errei, foi 60" não entram no lugar da frase que corrigem: o valor certo pode vir depois.
  function keep(phone, { isSaved, text }) {
    const last = said.get(phone);
    const change = readChange(text);
    const isWrong = saysItIsWrong(text);
    const isFix = !isSaved && (isWrong || Boolean(change && !change.name));

    if (!isFix) {
      said.set(phone, { isSaved, isWrong: false, text });
    } else if (last) {
      said.set(phone, { ...last, isWrong: isWrong && !last.isSaved });
    }

    if (said.has(phone)) {
      said.get(phone).at = now().getTime();
    }

    [...said].filter(([, item]) => isOld(item)).forEach(([key]) => said.delete(key));
  }

  function asksAmount(phone, question) {
    const isOpen = Date.parse(question?.expiresAt) > now().getTime() && isLastQuestion(phone, question);

    return isOpen && ASKS_AMOUNT.test(question.pergunta || '') && !ASKS_YES.test(question.pergunta);
  }

  // "Mudar mercado para 60" fala do mercado, e "o tênis foi 350", de uma compra que já aconteceu.
  function isAbout({ kind, name }, text) {
    return !name || (['agora', 'conta', 'correcao'].includes(kind) && normalizeText(text).includes(name));
  }

  // O que vale no lugar da correção: { text } com a frase refeita, ou { message } quando falta saber algo.
  // Null quando a correção é de algo já anotado.
  function reread(phone, text, question) {
    const kept = said.get(phone);
    const last = kept && !isOld(kept) && !kept.isSaved && saysAmount(kept.text) ? kept : null;
    const [, alone] = (last?.isWrong && String(text).trim().match(JUST_AMOUNT)) || [];
    const fix = alone ? { value: parsePositiveMoney(alone) } : readChange(text);

    if (!fix?.value) {
      return last && saysItIsWrong(text) ? {
        message: withAmount(last.text, 1) ? 'Qual é o valor certo? Responda só o número, como *45*.' : 'Tudo bem. Me conte de novo a frase inteira, já com o valor certo.',
      } : null;
    }

    if (!fix.name && (fix.isBare || (!last && !question?.anotou)) && asksAmount(phone, question)) {
      return { text: plainValue(fix.value) };
    }

    if (!last || !isAbout(fix, last.text)) {
      return null;
    }

    const again = JUST_AMOUNT.test(last.text.trim()) ? null : withAmount(last.text, fix.value, fix.wrong);

    // "Não foi 50, foi 60", sem nenhum 50 na última frase, fala de outra coisa.
    return again ? { text: again } : fix.wrong ? null : { message: `Entendi, ${formatShort(toCents(fix.value))}. Me conte de novo a frase inteira, já com esse valor.` };
  }

  return { keep, reread };
}

module.exports = { createLastMessage };
