'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { formatPhone, phoneEnding, phoneHash, phoneKey, phoneVariants, samePhone } = require('../src/bot/phone');

const forms = (typed, options) => phoneVariants(typed, options).variants;

test('telefone: o número digitado vale em qualquer formato, com e sem o 9 do celular', () => {
  for (const typed of ['11 98888-7777', '(11) 98888-7777', '+55 11 98888 7777', '5511988887777', '011 98888.7777', '11 8888-7777', '551188887777']) {
    assert.deepEqual(forms(typed), ['5511988887777', '551188887777'], typed);
  }

  // Telefone fixo nunca ganhou o 9.
  assert.deepEqual(forms('11 3333-4444'), ['551133334444']);
  // O DDD 55 (Rio Grande do Sul) não se confunde com o código do Brasil.
  assert.deepEqual(forms('55 99999-1234'), ['5555999991234', '555599991234']);
  assert.deepEqual(forms('+55 55 99999-1234'), ['5555999991234', '555599991234']);
  // Número de outro país só é aceito escrito com + na frente.
  assert.deepEqual(forms('+351 912 345 678'), ['351912345678']);
});

test('telefone: sem DDD vale o DDD de quem pediu; só o final não serve', () => {
  assert.deepEqual(forms('98888-7777', { ownerPhone: '5531911112222' }), ['5531988887777', '553188887777']);
  assert.deepEqual(phoneVariants('98888-7777'), { error: 'short' });
  assert.deepEqual(phoneVariants('87777'), { error: 'short' });
  assert.deepEqual(phoneVariants('7777', { ownerPhone: '5531911112222' }), { error: 'short' });
  assert.deepEqual(phoneVariants('Carlos'), { error: 'invalid' });
  assert.deepEqual(phoneVariants(''), { error: 'invalid' });
  assert.deepEqual(phoneVariants('1234567890123456'), { error: 'invalid' });
});

test('telefone: as duas formas do mesmo número são a mesma pessoa', () => {
  assert.equal(samePhone('5531988887777', '553188887777'), true);
  assert.equal(samePhone('+55 (31) 98888-7777', '5531988887777'), true);
  assert.equal(samePhone('5531988887777', '5531988887778'), false);
  assert.equal(samePhone('', ''), false);
  assert.equal(phoneKey('553188887777'), '5531988887777');
  assert.equal(phoneHash('553188887777'), phoneHash('5531988887777'));
  assert.notEqual(phoneHash('5531988887777'), phoneHash('5531988887778'));
  assert.match(phoneHash('5531988887777'), /^[0-9a-f]{40}$/);
});

test('telefone: mostra o número do jeito que a pessoa lê, ou só o final', () => {
  assert.equal(formatPhone('5511988887777'), '(11) 98888-7777');
  assert.equal(formatPhone('551133334444'), '(11) 3333-4444');
  assert.equal(formatPhone('351912345678'), '+351912345678');
  assert.equal(formatPhone(''), '');
  assert.equal(phoneEnding('5511988887777'), '7777');
});
