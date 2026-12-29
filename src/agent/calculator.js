'use strict';

// Conta feita pelo servidor, para o modelo não fazer aritmética de cabeça.
// Aceita só números, + - * / e parênteses. Nada de nomes, funções ou código.

const MAX_LENGTH = 160;
const MAX_VALUE = 1e12;

function tokenize(expression) {
  const text = String(expression || '').replace(/\s+/g, '').replace(/[xX×]/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  const tokens = [];
  let index = 0;

  if (!text || text.length > MAX_LENGTH) {
    return null;
  }

  while (index < text.length) {
    const rest = text.slice(index);
    // "1.234,56" e "1234.56" são o mesmo número; "%" depois dele divide por cem.
    const number = rest.match(/^(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(%?)/);

    if (number) {
      const [raw, percent] = number;
      const digits = raw.replace('%', '');
      const plain = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(digits) ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(',', '.');

      tokens.push({ type: 'number', value: Number(plain) / (percent ? 100 : 1), written: Number(plain) });
      index += raw.length;
    } else if ('+-*/()'.includes(text[index])) {
      tokens.push({ type: text[index] });
      index += 1;
    } else {
      return null;
    }
  }

  return tokens;
}

// expressão := termo (('+' | '-') termo)*; termo := fator (('*' | '/') fator)*;
// fator := número | '(' expressão ')' | '-' fator
function parse(tokens) {
  let position = 0;
  const peek = () => tokens[position];
  const take = () => tokens[position++];

  function factor() {
    const token = take();

    if (!token) {
      throw new Error('incompleta');
    }

    if (token.type === 'number') {
      return token.value;
    }

    if (token.type === '-') {
      return -factor();
    }

    if (token.type === '(') {
      const value = expression();

      if (take()?.type !== ')') {
        throw new Error('parêntese');
      }

      return value;
    }

    throw new Error('inesperado');
  }

  function term() {
    let value = factor();

    while (peek() && (peek().type === '*' || peek().type === '/')) {
      const operator = take().type;
      const right = factor();

      if (operator === '/' && right === 0) {
        throw new Error('divisão por zero');
      }

      value = operator === '*' ? value * right : value / right;
    }

    return value;
  }

  function expression() {
    let value = term();

    while (peek() && (peek().type === '+' || peek().type === '-')) {
      const operator = take().type;
      const right = term();

      value = operator === '+' ? value + right : value - right;
    }

    return value;
  }

  const value = expression();

  if (position !== tokens.length) {
    throw new Error('sobrou');
  }

  return value;
}

// { ok, result, operands } ou { ok: false, error }. `operands` são os números como foram escritos,
// para quem chama conferir de onde eles vieram.
function calculate(expression) {
  const tokens = tokenize(expression);

  if (!tokens) {
    return { error: 'Use só números, + - * / e parênteses.', ok: false };
  }

  try {
    const value = parse(tokens);

    if (!Number.isFinite(value) || Math.abs(value) > MAX_VALUE) {
      return { error: 'O resultado ficou fora do que dá para calcular.', ok: false };
    }

    return { ok: true, operands: tokens.filter(({ type }) => type === 'number').map(({ written }) => written), result: Math.round(value * 100) / 100 };
  } catch (err) {
    return { error: err.message === 'divisão por zero' ? 'Não dá para dividir por zero.' : 'A conta está incompleta ou mal escrita.', ok: false };
  }
}

module.exports = { calculate };
