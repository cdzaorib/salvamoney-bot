'use strict';

// Confere os argumentos que o modelo mandou para uma ferramenta contra o esquema dela.
// Cobre o que as ferramentas daqui usam do JSON Schema: object, string (enum, maxLength), number e
// integer (minimum, maximum), boolean e array (items, maxItems). O que não está no esquema é
// descartado; o que está errado devolve um erro em português, que volta para o modelo corrigir.

const MAX_STRING = 300;

function asNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  // Alguns modelos mandam o número como texto: "30", "30.5" ou "30,50".
  if (typeof value === 'string' && /^-?\d+(?:[.,]\d+)?$/.test(value.trim())) {
    return Number(value.trim().replace(',', '.'));
  }

  return null;
}

function check(schema, value, path, errors) {
  const type = schema?.type;

  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${path}: esperava um objeto`);
      return undefined;
    }

    const result = {};

    Object.entries(schema.properties || {}).forEach(([key, child]) => {
      const given = value[key];

      if (given === undefined || given === null || given === '') {
        if ((schema.required || []).includes(key)) {
          errors.push(`${path}.${key}: é obrigatório`);
        }

        return;
      }

      const checked = check(child, given, `${path}.${key}`, errors);

      if (checked !== undefined) {
        result[key] = checked;
      }
    });

    return result;
  }

  if (type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${path}: esperava uma lista`);
      return undefined;
    }

    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push(`${path}: no máximo ${schema.maxItems} itens`);
      return undefined;
    }

    return value.map((item, index) => check(schema.items || {}, item, `${path}[${index}]`, errors)).filter((item) => item !== undefined);
  }

  if (type === 'string') {
    if (typeof value !== 'string') {
      errors.push(`${path}: esperava um texto`);
      return undefined;
    }

    const text = value.trim();

    if (schema.enum && !schema.enum.includes(text)) {
      errors.push(`${path}: use um destes valores: ${schema.enum.join(', ')}`);
      return undefined;
    }

    if (text.length > (schema.maxLength || MAX_STRING)) {
      errors.push(`${path}: texto longo demais (máximo ${schema.maxLength || MAX_STRING} caracteres)`);
      return undefined;
    }

    if (schema.pattern && !new RegExp(schema.pattern).test(text)) {
      errors.push(`${path}: formato inválido${schema.format ? ` (use ${schema.format})` : ''}`);
      return undefined;
    }

    return text;
  }

  if (type === 'number' || type === 'integer') {
    const number = asNumber(value);

    if (number === null || (type === 'integer' && !Number.isInteger(number))) {
      errors.push(`${path}: esperava um número${type === 'integer' ? ' inteiro' : ''}`);
      return undefined;
    }

    if (schema.minimum !== undefined && number < schema.minimum) {
      errors.push(`${path}: o mínimo é ${schema.minimum}`);
      return undefined;
    }

    if (schema.exclusiveMinimum !== undefined && number <= schema.exclusiveMinimum) {
      errors.push(`${path}: precisa ser maior que ${schema.exclusiveMinimum}`);
      return undefined;
    }

    if (schema.maximum !== undefined && number > schema.maximum) {
      errors.push(`${path}: o máximo é ${schema.maximum}`);
      return undefined;
    }

    return number;
  }

  if (type === 'boolean') {
    if (typeof value === 'boolean') {
      return value;
    }

    if (value === 'true' || value === 'false') {
      return value === 'true';
    }

    errors.push(`${path}: esperava verdadeiro ou falso`);
    return undefined;
  }

  errors.push(`${path}: tipo não aceito`);
  return undefined;
}

function validateArgs(schema, args) {
  const errors = [];
  const value = check(schema || { properties: {}, type: 'object' }, args ?? {}, 'argumentos', errors);

  return errors.length ? { errors, ok: false } : { ok: true, value };
}

module.exports = { validateArgs };
