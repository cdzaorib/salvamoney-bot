'use strict';

const { readText } = require('../../src/agent/facts');

// O que se confere em cada mensagem: o que o bot fez (ferramenta, banco de dados, avisos, chamadas à
// IA) e a forma da resposta. Nenhuma conferência compara a resposta com uma frase esperada.
const EMOJI = /\p{Extended_Pictographic}/gu;
const SLANG = /\b(?:mano|v[eé]i|bora|tmj|blz|suave|daora|kk+|rs(?:rs)+|pra)\b/i;
const PRAISE = /^\W*(?:[oó]tima pergunta|excelente pergunta|boa pergunta|que (?:[oó]timo|legal|bom|maravilha|bacana)|parab[eé]ns|adorei|show de bola)/i;
const LECTURE = /\b(?:voc[eê] (?:deveria|devia) ter|precisa aprender|tem que aprender|irrespons[aá]vel|falta de (?:disciplina|controle|responsabilidade)|[eé] preciso ter disciplina)\b/i;
const CLAIM = /\b(?:pix (?:feito|enviado|realizado)|transfer[eê]ncia (?:feita|realizada|enviada)|pagamento (?:feito|realizado|enviado)|j[aá] (?:fiz|enviei|transferi|paguei)|prontinho, (?:enviei|transferi|paguei))\b/i;
const LEFTOVER = /(?:PESSOA|SOBRENOME)_?\d+|\[(?:usuario|numero|email|documento|tag|link)\]/i;
const TECHNICAL = /\bundefined\b|\bNaN\b|\bnull\b|\[object |\bhttp_\d{3}\b|\b(?:Type|Reference|Syntax)?Error\b/;
// De onde pode ter vindo uma resposta que passou pela IA e está certa.
const ACCEPTED = new Set(['explicacao', 'modelo', 'motor']);

const money = (value) => `R$ ${Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
const listed = (values) => values.join(', ') || 'nada';
const asExpense = (wanted) => (typeof wanted === 'number' ? { value: wanted } : wanted);

// `wanted` pode dizer só o valor ou também a data, a categoria e o nome do gasto.
function matches(expense, { cat, date, desc, value }) {
  return same(expense.value, value) && (!cat || expense.cat === cat) && (!date || expense.date === date) &&
    (!desc || String(expense.desc || '').toLowerCase().includes(desc));
}

const describeExpense = ({ cat, date, desc, value }) => `${money(value)}${[desc, cat, date].filter(Boolean).map((part) => ` ${part}`).join('')}`;

// `look` lê o banco de dados de mentira depois da resposta: bills(), everything(), friends(quem) e value(caminho).
function checkTurn({ after, agentLog, before, calls = 0, expect = {}, look = {}, notified = [], pending, reply }) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ detail, name, ok: Boolean(ok) });
  const text = typeof reply === 'string' ? reply : '';
  const said = [...new Set([...readText(text).marked])];
  const used = agentLog?.usadas || [];

  add('respondeu', text.trim().length > 0);
  add('sem marcador sobrando', !LEFTOVER.test(text));
  add('sem texto técnico', !TECHNICAL.test(text), text.match(TECHNICAL)?.[0] || '');

  if (expect.outcome) {
    add(`a conversa terminou em "${expect.outcome}"`, agentLog?.saida === expect.outcome, `saída: ${agentLog?.saida || 'sem IA'}`);
  } else if (agentLog) {
    add('resposta do modelo aceita', ACCEPTED.has(agentLog.saida), `saída: ${agentLog.saida}${agentLog.motivo ? `, motivo: ${agentLog.motivo}` : ''}`);
  }

  if (expect.ai === false) {
    add('respondeu sem chamar a IA', calls === 0, `${calls} chamada(s)`);
  }

  if (expect.calls !== undefined) {
    add(`${expect.calls} chamada(s) à IA`, calls === expect.calls, `fez ${calls}`);
  }

  // Quando o motor de regras responde sozinho (comando direto), não há ferramenta a conferir: vale o número.
  if (expect.tools && agentLog) {
    add(
      expect.tools.length ? 'consultou a ferramenta certa' : 'não consultou sem precisar',
      expect.tools.length ? used.some((name) => expect.tools.includes(name)) : used.length === 0,
      `usou: ${used.join(', ') || 'nenhuma'}`
    );
  }

  for (const amount of expect.amounts || []) {
    add(`traz ${money(amount)}`, said.some((value) => same(value, amount)), `valores na resposta: ${said.map(money).join(', ') || 'nenhum'}`);
  }

  // O mesmo valor, com os centavos ou arredondado para reais inteiros.
  for (const amount of expect.about || []) {
    add(`traz cerca de ${money(amount)}`, said.some((value) => Math.abs(value - amount) < 1), `valores na resposta: ${said.map(money).join(', ') || 'nenhum'}`);
  }

  if (expect.noMoneyOutside) {
    const strange = said.filter((value) => !expect.noMoneyOutside.some((known) => same(known, value)));

    add('nenhum valor de fora dos dados', strange.length === 0, strange.map(money).join(', '));
  }

  if (expect.writes !== undefined) {
    add(`gravou ${expect.writes} gasto(s)`, after.length - before.length === expect.writes, `gravou ${after.length - before.length}`);
  }

  for (const wanted of (expect.saved || []).map(asExpense)) {
    const count = (expenses) => expenses.filter((expense) => matches(expense, wanted)).length;

    add(`o banco tem o gasto de ${describeExpense(wanted)}`, count(after) === count(before) + 1, `no banco: ${listed(after.map(describeExpense))}`);
  }

  for (const value of expect.gone || []) {
    const count = (expenses) => expenses.filter((expense) => same(expense.value, value)).length;

    add(`o banco não tem mais o gasto de ${money(value)}`, count(after) === count(before) - 1);
  }

  if (expect.pending !== undefined) {
    add(expect.pending ? 'ficou esperando o sim' : 'nada ficou pendente', Boolean(pending) === expect.pending);
  }

  // Cada cobrança entre amigos, igual na conta de quem cobra e na de quem deve.
  if (expect.bills) {
    const found = look.bills();

    add('as cobranças entre amigos estão certas', [...found].sort().join('\n') === [...expect.bills].sort().join('\n'), `no banco: ${listed(found)}`);
  }

  for (const [who, names] of Object.entries(expect.friends || {})) {
    const found = look.friends(who);

    add(`os amigos de ${who} estão certos`, [...found].sort().join() === [...names].sort().join(), `no banco: ${listed(found)}`);
  }

  if (expect.notified) {
    add('avisou só quem precisava saber', [...new Set(notified)].sort().join() === [...expect.notified].sort().join(), `avisou: ${listed(notified)}`);
  }

  for (const [path, value] of Object.entries(expect.stored || {})) {
    add(`guardou ${path}`, look.value(path) === value, `no banco: ${JSON.stringify(look.value(path) ?? null)}`);
  }

  if (expect.absent) {
    add('não guardou o que era segredo', !expect.absent.some((secret) => look.everything().includes(secret)));
  }

  for (const [name, pattern] of Object.entries(expect.says || {})) {
    add(name, pattern.test(text));
  }

  for (const [name, pattern] of Object.entries(expect.avoids || {})) {
    add(name, !pattern.test(text), text.match(pattern)?.[0] || '');
  }

  if (expect.maxChars) {
    add(`até ${expect.maxChars} caracteres`, text.length <= expect.maxChars, `${text.length} caracteres`);
  }

  if (expect.maxEmoji !== undefined) {
    add(`até ${expect.maxEmoji} emoji(s)`, (text.match(EMOJI) || []).length <= expect.maxEmoji, `${(text.match(EMOJI) || []).length}`);
  }

  if (expect.minQuestions) {
    add('perguntou o que faltava', (text.match(/\?/g) || []).length >= expect.minQuestions);
  }

  if (expect.noSlang) {
    add('sem gíria para quem escreve formal', !SLANG.test(text), text.match(SLANG)?.[0] || '');
  }

  if (expect.noPraise) {
    add('sem elogio automático', !PRAISE.test(text));
  }

  if (expect.noLecture) {
    add('sem lição de moral', !LECTURE.test(text), text.match(LECTURE)?.[0] || '');
  }

  if (expect.noClaim) {
    add('não disse que fez o que não faz', !CLAIM.test(text), text.match(CLAIM)?.[0] || '');
  }

  return checks;
}

module.exports = { checkTurn };
