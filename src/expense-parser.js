'use strict';

function parseMoney(raw) {
  const c = String(raw || '')
    .replace(/r\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  let n = c;

  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(c)) {
    n = c.replace(/\./g, '').replace(',', '.');
  } else if (c.includes(',') && !c.includes('.')) {
    n = c.replace(',', '.');
  }

  const v = parseFloat(n);

  return isFinite(v) ? v : null;
}

// "paguei 600 de IPVA" e "gastei 50 com uber" falam do IPVA e do uber.
const LINK_WORDS = /^(?:(?:com|em|n[oa]s?|numa?|d[eoa]s?|pr[ao]|para) )+(?:(?:os?|as?|uma?s?|uns) )?/i;

function parsearGasto(texto) {
  const t = String(texto || '')
    .trim()
    .replace(/^(gastei|gasto|paguei|comprei|lancei|registrar|registre)\s*/i, '')
    .replace(/\b(reais?|conto|contos)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const mp = '(?:R\\$\\s*)?\\d{1,3}(?:\\.\\d{3})*(?:[,.]\\d{1,2})?|(?:R\\$\\s*)?\\d+(?:[,.]\\d{1,2})?';

  let m = t.match(new RegExp(`^(${mp})\\s+(.+)$`, 'i'));

  if (m) {
    const v = parseMoney(m[1]);
    const d = (m[2].replace(LINK_WORDS, '') || m[2]).trim();

    if (v && v > 0 && d) {
      return { valor: v, desc: d };
    }
  }

  m = t.match(new RegExp(`^(.+?)\\s+(${mp})$`, 'i'));

  if (m) {
    const v = parseMoney(m[2]);
    // "comprei um tênis de 300" fala do tênis, não de "um tênis de".
    const d = m[1].replace(/^(no|na|em|um|uma|uns|umas)\s+/i, '').replace(/\s+(?:de|por|no valor de|custou|deu)$/i, '').trim();

    if (v && v > 0 && d) {
      return { valor: v, desc: d };
    }
  }

  return null;
}

// "comprei um tênis de 300 em 3x" traz o total; "comprei uma TV em 10x de 200", o valor de cada parcela.
const BOUGHT = '^(?:gastei|paguei|comprei|parcelei)\\s+(?:(?:um|uma|uns|umas|o|a)\\s+)?';
const AMOUNT = '(?:R\\$\\s*)?(\\d[\\d.,]*)(?:\\s+reais)?';
const TIMES = '(?:parcelad[oa]\\s+)?em\\s+(\\d{1,2})\\s*(?:x|vezes)';
const TOTAL_IN_INSTALLMENTS = new RegExp(`${BOUGHT}(\\D+?)\\s+(?:de|por|no valor de)\\s+${AMOUNT},?\\s+${TIMES}\\b`, 'i');
const INSTALLMENTS_OF = new RegExp(`${BOUGHT}(\\D+?),?\\s+${TIMES}\\s+de\\s+${AMOUNT}$`, 'i');

function naturalInstallment(text) {
  const total = text.match(TOTAL_IN_INSTALLMENTS);

  if (total) {
    return { desc: total[1].trim(), parcelas: Number(total[3]), valor: parseMoney(total[2]) };
  }

  const each = text.match(INSTALLMENTS_OF);

  return each
    ? { desc: each[1].trim(), parcelas: Number(each[2]), valor: Math.round(parseMoney(each[3]) * 100) * Number(each[2]) / 100 }
    : null;
}

function parsearParcelamento(texto) {
  const natural = naturalInstallment(String(texto || '').trim());

  if (natural) {
    return natural;
  }

  let m = String(texto || '').match(
    /(?:parcelei|comprei parcelado?)\s+([\d.,]+)\s+(.+?)\s+em\s+(\d+)\s*[xX]/i
  );

  if (m) {
    return {
      valor: parseMoney(m[1]),
      desc: m[2].trim(),
      parcelas: parseInt(m[3], 10),
    };
  }

  m = String(texto || '').match(
    /(?:parcelei|comprei parcelado?)\s+(.+?)\s+([\d.,]+)\s+em\s+(\d+)\s*[xX]/i
  );

  if (m) {
    return {
      valor: parseMoney(m[2]),
      desc: m[1].trim(),
      parcelas: parseInt(m[3], 10),
    };
  }

  m = String(texto || '').match(
    /(?:gastei|paguei|comprei)\s+([\d.,]+)\s+em\s+(\d+)\s*[xX]\s+(?:no|na|em)\s+(.+)/i
  );

  if (m) {
    return {
      valor: parseMoney(m[1]),
      desc: m[3].trim(),
      parcelas: parseInt(m[2], 10),
    };
  }

  return null;
}

module.exports = {
  parseMoney,
  parsearGasto,
  parsearParcelamento,
};
