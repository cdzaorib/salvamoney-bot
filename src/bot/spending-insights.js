'use strict';

const { formatMoney, fromCents, toCents } = require('./finance-utils');
const { DEFAULT_SUBCATEGORY, classifyExpense, findSubcategory } = require('./merchants');
const { normalizeText } = require('./text-utils');

// Cálculos puros do raio-x de gastos: categoria → subcategoria → estabelecimento.
// Nada aqui lê banco de dados nem chama IA.

const STOP_WORDS = new Set([
  'a', 'as', 'com', 'da', 'das', 'de', 'do', 'dos', 'e', 'em', 'na', 'nas', 'no', 'nos', 'o', 'os', 'para', 'pra', 'pro', 'um', 'uma',
]);
const CATEGORY_EMOJI = {
  academia: '🏋️',
  alimentacao: '🍽️',
  educacao: '📚',
  lazer: '🎉',
  moradia: '🏠',
  outros: '📦',
  roupas: '👕',
  saude: '💊',
  transporte: '🚗',
};
// Compras do dia a dia: repetir no mês não significa assinatura.
const EVERYDAY_SUBS = new Set([
  'Apps de transporte',
  'Bebidas',
  'Combustível',
  'Delivery',
  'Estacionamento e pedágio',
  'Mercado',
  'Padaria, café e doces',
  'Restaurante',
  'Transporte público',
]);

function money(cents) {
  return formatMoney(fromCents(cents));
}

function signedMoney(cents) {
  return `${cents >= 0 ? '+' : '-'}${money(Math.abs(cents))}`;
}

function percent(part, total) {
  if (!total || total <= 0 || part <= 0) {
    return '0%';
  }

  const value = Math.round((part / total) * 100);

  return value < 1 ? '<1%' : `${value}%`;
}

function signedPercent(delta, base) {
  if (!base || base <= 0) {
    return '';
  }

  const value = Math.round((delta / base) * 100);

  return `${value >= 0 ? '+' : ''}${value}%`;
}

function joinNames(items) {
  if (items.length <= 1) {
    return items.join('');
  }

  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

function emojiFor(category) {
  return CATEGORY_EMOJI[normalizeText(category)] || '🏷️';
}

function cleanDescription(desc) {
  return String(desc || '')
    .replace(/\s*\(\d+\/\d+x\)\s*$/i, '')
    .replace(/[*_~`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function significantWords(text) {
  return normalizeText(text)
    .split(/[^a-z0-9&]+/)
    .filter((word) => word && !STOP_WORDS.has(word));
}

function displayName(desc) {
  const text = cleanDescription(desc).split(' ').filter(Boolean).slice(0, 4).join(' ').slice(0, 28).trim();

  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : 'Gasto';
}

// "mercado", "almoço": descrição genérica, não ajuda a dizer onde foi o gasto.
function isGenericDescription(desc, category) {
  const words = significantWords(cleanDescription(desc));

  if (!words.length) {
    return true;
  }

  if (words.length > 1) {
    return false;
  }

  return normalizeText(category) === words[0] || Boolean(findSubcategory(words[0], category));
}

function placeOf(expense, info) {
  if (info.estabelecimento) {
    return { conhecido: true, key: `m:${info.estabelecimento}`, nome: info.estabelecimento };
  }

  if (isGenericDescription(expense.desc, info.categoria)) {
    return null;
  }

  const nome = displayName(expense.desc);

  return { conhecido: false, key: `d:${normalizeText(nome)}`, nome };
}

function bump(map, key, create, cents) {
  const item = map.get(key) || create();

  item.totalCents += cents;
  item.count += 1;
  map.set(key, item);

  return item;
}

function byTotal(a, b) {
  return b.totalCents - a.totalCents || a.nome.localeCompare(b.nome);
}

function sortSubs(a, b) {
  if ((a.nome === DEFAULT_SUBCATEGORY) !== (b.nome === DEFAULT_SUBCATEGORY)) {
    return a.nome === DEFAULT_SUBCATEGORY ? 1 : -1;
  }

  return byTotal(a, b);
}

// Agrupa gastos em categoria → subcategoria → estabelecimento, sempre em centavos.
function buildBreakdown(expenses = []) {
  const categories = new Map();
  const places = new Map();
  const days = new Map();
  let totalCents = 0;
  let count = 0;
  let biggest = null;

  for (const expense of expenses) {
    const cents = toCents(expense?.value);

    if (cents <= 0) {
      continue;
    }

    const info = classifyExpense(expense);
    const place = placeOf(expense, info);
    const category = bump(categories, normalizeText(info.categoria), () => ({
      count: 0,
      nome: info.categoria,
      subs: new Map(),
      totalCents: 0,
    }), cents);
    const sub = bump(category.subs, info.sub, () => ({
      count: 0,
      nome: info.sub,
      places: new Map(),
      totalCents: 0,
    }), cents);

    if (place) {
      bump(sub.places, place.key, () => ({ conhecido: place.conhecido, count: 0, nome: place.nome, totalCents: 0 }), cents);
      bump(places, `${normalizeText(info.categoria)}|${place.key}`, () => ({
        categoria: info.categoria,
        conhecido: place.conhecido,
        count: 0,
        nome: place.nome,
        sub: info.sub,
        totalCents: 0,
      }), cents);
    }

    const day = String(expense.date || '').slice(0, 10);

    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      days.set(day, (days.get(day) || 0) + cents);
    }

    if (!biggest || cents > biggest.cents) {
      biggest = { cents, date: day, desc: displayName(expense.desc) };
    }

    totalCents += cents;
    count += 1;
  }

  return {
    biggest,
    categories: [...categories.values()]
      .map((category) => ({
        ...category,
        subs: [...category.subs.values()]
          .map((sub) => ({ ...sub, places: [...sub.places.values()].sort(byTotal) }))
          .sort(sortSubs),
      }))
      .sort(byTotal),
    count,
    days,
    places: [...places.values()].sort(byTotal),
    totalCents,
  };
}

function findCategory(breakdown, name) {
  const key = normalizeText(name);

  return breakdown.categories.find((category) => normalizeText(category.nome) === key) || null;
}

function findSub(breakdown, categoryName, subName) {
  return findCategory(breakdown, categoryName)?.subs.find((sub) => sub.nome === subName) || null;
}

// Diferenças por categoria entre dois períodos (ordenadas da maior alta para a maior queda).
function compareBreakdowns(current, previous) {
  const names = new Map();

  [...current.categories, ...previous.categories].forEach((category) => {
    names.set(normalizeText(category.nome), category.nome);
  });

  const categories = [...names.values()].map((nome) => {
    const now = findCategory(current, nome)?.totalCents || 0;
    const before = findCategory(previous, nome)?.totalCents || 0;

    return { anteriorCents: before, atualCents: now, deltaCents: now - before, nome };
  }).sort((a, b) => b.deltaCents - a.deltaCents);

  return {
    anteriorCents: previous.totalCents,
    atualCents: current.totalCents,
    categories,
    deltaCents: current.totalCents - previous.totalCents,
  };
}

function compareSubs(currentCategory, previousCategory) {
  const names = new Set([
    ...(currentCategory?.subs || []).map((sub) => sub.nome),
    ...(previousCategory?.subs || []).map((sub) => sub.nome),
  ]);

  return [...names].map((nome) => {
    const now = currentCategory?.subs.find((sub) => sub.nome === nome)?.totalCents || 0;
    const before = previousCategory?.subs.find((sub) => sub.nome === nome)?.totalCents || 0;

    return { anteriorCents: before, atualCents: now, deltaCents: now - before, nome };
  }).sort((a, b) => b.deltaCents - a.deltaCents);
}

// Projeção simples: contas mensais e parcelas não se repetem; o resto segue o ritmo diário.
function projectMonth(expenses, { dayOfMonth, daysInMonth }) {
  if (!dayOfMonth || !daysInMonth || dayOfMonth < 5 || dayOfMonth >= daysInMonth) {
    return null;
  }

  let fixedCents = 0;
  let variableCents = 0;

  for (const expense of expenses) {
    const cents = toCents(expense?.value);

    if (cents <= 0) {
      continue;
    }

    const info = classifyExpense(expense);
    const monthly = Boolean(expense.parcelaId) || info.assinatura || normalizeText(info.categoria) === 'moradia';

    if (monthly) {
      fixedCents += cents;
    } else {
      variableCents += cents;
    }
  }

  if (!variableCents) {
    return null;
  }

  return fixedCents + variableCents + Math.round((variableCents / dayOfMonth) * (daysInMonth - dayOfMonth));
}

function placesText(places, limit = 3, totalCents = null) {
  const shown = places.slice(0, limit);
  const parts = shown.map((place) =>
    `${place.nome} ${money(place.totalCents)}${place.count > 1 ? ` (${place.count}x)` : ''}`);

  // O que não tem estabelecimento identificado aparece como "outros".
  if (totalCents !== null && shown.length) {
    const rest = totalCents - shown.reduce((sum, place) => sum + place.totalCents, 0);

    if (rest > 0) {
      parts.push(`outros ${money(rest)}`);
    }
  }

  return joinNames(parts);
}

// Estabelecimentos conhecidos ou descrições que se repetem (uma compra avulsa não é "lugar").
function rankedPlaces(breakdown) {
  return breakdown.places.filter((place) => place.conhecido || place.count >= 2);
}

// Frases curtas para o relatório semanal: divisão da maior categoria e lugares que mais pesaram.
function periodHighlights(breakdown, categoryName) {
  const category = breakdown ? findCategory(breakdown, categoryName) : null;
  const subs = category ? category.subs.filter((sub) => sub.totalCents > 0).slice(0, 3) : [];
  const places = breakdown ? rankedPlaces(breakdown) : [];

  return {
    detail: subs.length >= 2 ? `sendo ${joinNames(subs.map((sub) => `${sub.nome} ${money(sub.totalCents)}`))}` : '',
    places: places.length ? placesText(places, 3) : '',
  };
}

function subLine(sub, categoryTotal) {
  const head = `• *${sub.nome}* ${money(sub.totalCents)} (${percent(sub.totalCents, categoryTotal)})`;
  const where = placesText(sub.places, 3, sub.totalCents);

  if (where) {
    return `${head} — ${where}`;
  }

  return `${head} — ${sub.count} ${sub.count === 1 ? 'gasto' : 'gastos'}`;
}

function comparisonSentence({ currentCents, previousCents, previousLabel, cutoffDay, subject = '' }) {
  if (!previousCents) {
    return `📈 Sem gastos${subject} em ${previousLabel} para comparar.`;
  }

  const delta = currentCents - previousCents;
  const period = cutoffDay ? `${previousLabel}, até o dia ${cutoffDay},` : `${previousLabel}`;

  if (delta === 0) {
    return `📈 Em ${period} foi o mesmo valor: ${money(previousCents)}.`;
  }

  return `📈 Em ${period} foram ${money(previousCents)}: você gastou ${money(Math.abs(delta))} a ${delta > 0 ? 'mais' : 'menos'} (${signedPercent(delta, previousCents)}).`;
}

// Uma dica objetiva (sem julgamento) escolhida pelos números da categoria.
function categoryTip(category) {
  const delivery = category.subs.find((sub) => sub.nome === 'Delivery');

  if (delivery && delivery.count >= 4 && delivery.totalCents * 100 >= category.totalCents * 30) {
    const average = Math.round(delivery.totalCents / delivery.count);

    return `💡 Foram ${delivery.count} pedidos de delivery (média de ${money(average)}). Trocar 1 a cada 4 por comida de casa libera cerca de ${money(Math.round(delivery.totalCents / 4))} por mês.`;
  }

  const rides = category.subs.find((sub) => sub.nome === 'Apps de transporte');

  if (rides && rides.count >= 6 && rides.totalCents * 100 >= category.totalCents * 40) {
    const average = Math.round(rides.totalCents / rides.count);

    return `💡 Foram ${rides.count} corridas por app (média de ${money(average)}). Vale comparar com transporte público nos trajetos do dia a dia.`;
  }

  const streaming = category.subs.find((sub) => sub.nome === 'Streaming e assinaturas');

  if (streaming && streaming.places.length >= 3) {
    return `💡 ${streaming.places.length} assinaturas somam ${money(streaming.totalCents)} no mês — ${money(streaming.totalCents * 12)} por ano. Veja todas: minhas assinaturas`;
  }

  return '';
}

// Dica do mês: a primeira que os números justificarem.
function monthTip({ breakdown, comparison = null, previousLabel = '' }) {
  for (const category of breakdown.categories) {
    const tip = categoryTip(category);

    if (tip) {
      return tip;
    }
  }

  const up = comparison?.categories?.[0];

  if (up && up.anteriorCents > 0 && up.deltaCents >= 5000 && up.deltaCents * 100 >= up.anteriorCents * 20) {
    return `💡 ${up.nome} subiu ${signedPercent(up.deltaCents, up.anteriorCents)} em relação a ${previousLabel}. Veja o que mudou: _detalhar ${up.nome.toLowerCase()}_`;
  }

  return '';
}

function categoryMessage({
  breakdown,
  category,
  cutoffDay = null,
  monthLabel,
  previousBreakdown = null,
  previousLabel = '',
}) {
  const found = findCategory(breakdown, category);

  if (!found) {
    return `Não encontrei gastos com ${category} em ${monthLabel}.`;
  }

  const lines = [
    `${emojiFor(found.nome)} *${found.nome} em ${monthLabel}*`,
    `Você gastou *${money(found.totalCents)}* com ${found.nome.toLowerCase()} (${percent(found.totalCents, breakdown.totalCents)} do mês, ${found.count} ${found.count === 1 ? 'gasto' : 'gastos'}), sendo:`,
    '',
    ...found.subs.map((sub) => subLine(sub, found.totalCents)),
  ];

  if (previousBreakdown) {
    const previous = findCategory(previousBreakdown, found.nome);
    const rising = compareSubs(found, previous)[0];

    lines.push('', comparisonSentence({
      currentCents: found.totalCents,
      cutoffDay,
      previousCents: previous?.totalCents || 0,
      previousLabel,
      subject: ` com ${found.nome.toLowerCase()}`,
    }));

    if (previous && rising && rising.deltaCents > 0 && found.subs.length > 1) {
      lines.push(`O que mais subiu: ${rising.nome} (${signedMoney(rising.deltaCents)}).`);
    }
  }

  const tip = categoryTip(found);

  if (tip) {
    lines.push(tip);
  }

  return lines.join('\n');
}

function subcategoryMessage({ breakdown, category, monthLabel, sub }) {
  const found = findSub(breakdown, category, sub);

  if (!found) {
    return `Não encontrei gastos com ${sub.toLowerCase()} em ${monthLabel}.`;
  }

  const parent = findCategory(breakdown, category);
  const average = Math.round(found.totalCents / found.count);
  const lines = [
    `${emojiFor(category)} *${found.nome} em ${monthLabel}*`,
    `Você gastou *${money(found.totalCents)}* com ${found.nome.toLowerCase()} — ${found.count} ${found.count === 1 ? 'gasto' : 'gastos'}, média de ${money(average)}.`,
    `Isso é ${percent(found.totalCents, parent.totalCents)} de ${parent.nome} e ${percent(found.totalCents, breakdown.totalCents)} do mês.`,
  ];

  if (found.places.length) {
    const namedCents = found.places.reduce((sum, place) => sum + place.totalCents, 0);

    lines.push('', ...found.places.slice(0, 6).map((place) =>
      `• ${place.nome}: ${money(place.totalCents)} (${place.count}x)`));

    if (found.totalCents > namedCents) {
      lines.push(`• Sem identificação: ${money(found.totalCents - namedCents)}`);
    }
  }

  return lines.join('\n');
}

function placesMessage({ breakdown, monthLabel, names }) {
  const wanted = new Set(names.map((name) => normalizeText(name)));
  const found = breakdown.places.filter((place) => wanted.has(normalizeText(place.nome)));

  if (!found.length) {
    return `Não encontrei gastos em ${joinNames(names)} em ${monthLabel}.`;
  }

  const total = found.reduce((sum, place) => sum + place.totalCents, 0);
  const count = found.reduce((sum, place) => sum + place.count, 0);
  const lines = [
    `🏪 *${joinNames(found.map((place) => place.nome))} em ${monthLabel}*`,
    `Você gastou *${money(total)}* em ${count} ${count === 1 ? 'compra' : 'compras'} (${percent(total, breakdown.totalCents)} do mês, média de ${money(Math.round(total / count))}).`,
  ];

  if (found.length > 1) {
    lines.push('', ...found.map((place) => `• ${place.nome}: ${money(place.totalCents)} (${place.count}x) — ${place.sub}`));
  } else {
    lines.push(`Categoria: ${found[0].categoria} · ${found[0].sub}`);
  }

  return lines.join('\n');
}

function monthMessage({
  breakdown,
  budget = null,
  cutoffDay = null,
  daysInMonth = null,
  monthLabel,
  pendingCents = 0,
  previousBreakdown = null,
  previousLabel = '',
  projectionCents = null,
}) {
  if (!breakdown.count) {
    return `📭 Ainda não há gastos em ${monthLabel} para analisar. Registre um: _mercado 45,90_`;
  }

  const days = cutoffDay || daysInMonth || breakdown.days.size || 1;
  const lines = [
    `🔎 *Raio-x de ${monthLabel}*${cutoffDay ? ` (até o dia ${cutoffDay})` : ''}`,
    `Total: *${money(breakdown.totalCents)}* em ${breakdown.count} ${breakdown.count === 1 ? 'gasto' : 'gastos'} · média de ${money(Math.round(breakdown.totalCents / days))} por dia`,
    '',
  ];
  const shown = breakdown.categories.slice(0, 6);

  shown.forEach((category, index) => {
    lines.push(`${index + 1}) ${emojiFor(category.nome)} *${category.nome}* ${money(category.totalCents)} (${percent(category.totalCents, breakdown.totalCents)})`);

    // Só detalha quando há alguma subcategoria identificada.
    if (!(category.subs.length === 1 && category.subs[0].nome === DEFAULT_SUBCATEGORY)) {
      lines.push(`   ${category.subs.slice(0, 3).map((sub) => `${sub.nome} ${money(sub.totalCents)}`).join(' · ')}`);
    }
  });

  if (breakdown.categories.length > shown.length) {
    const rest = breakdown.categories.slice(shown.length).reduce((sum, category) => sum + category.totalCents, 0);
    const extra = breakdown.categories.length - shown.length;

    lines.push(extra === 1 ? `+ outra categoria: ${money(rest)}` : `+ outras ${extra} categorias: ${money(rest)}`);
  }

  lines.push('');

  const topPlaces = rankedPlaces(breakdown);
  let comparison = null;

  if (topPlaces.length) {
    lines.push(`🏪 Onde mais foi dinheiro: ${placesText(topPlaces, 3)}`);
  }

  if (previousBreakdown) {
    comparison = compareBreakdowns(breakdown, previousBreakdown);

    lines.push(comparisonSentence({
      currentCents: breakdown.totalCents,
      cutoffDay,
      previousCents: previousBreakdown.totalCents,
      previousLabel,
    }));

    if (previousBreakdown.totalCents) {
      const up = comparison.categories[0];
      const down = comparison.categories[comparison.categories.length - 1];
      const moves = [];

      if (up && up.deltaCents > 0) {
        moves.push(`mais subiu: ${up.nome} (${signedMoney(up.deltaCents)})`);
      }

      if (down && down.deltaCents < 0) {
        moves.push(`mais caiu: ${down.nome} (${signedMoney(down.deltaCents)})`);
      }

      if (moves.length) {
        lines.push(`   ${moves.join(' · ')}`);
      }
    }
  }

  if (projectionCents) {
    let projection = `🔮 No ritmo atual, ${monthLabel} fecha perto de ${money(Math.round(projectionCents / 1000) * 1000)}.`;

    if (budget) {
      const budgetCents = toCents(budget);

      projection += projectionCents > budgetCents
        ? ` Passaria ${money(projectionCents - budgetCents)} do orçamento de ${money(budgetCents)}.`
        : ` Dentro do orçamento de ${money(budgetCents)}.`;
    }

    lines.push(projection);
  } else if (budget) {
    lines.push(`🎯 Orçamento: ${money(breakdown.totalCents)} de ${money(toCents(budget))} (${percent(breakdown.totalCents, toCents(budget))}).`);
  }

  if (pendingCents > 0) {
    lines.push(`⏳ Cobranças pendentes (fora do total): ${money(pendingCents)}`);
  }

  const tip = monthTip({ breakdown, comparison, previousLabel });

  if (tip) {
    lines.push(tip);
  }

  lines.push('', `Para abrir uma categoria: _detalhar ${shown[0].nome.toLowerCase()}_ · _minhas assinaturas_`);

  return lines.join('\n');
}

function comparisonMessage({ breakdown, cutoffDay = null, monthLabel, previousBreakdown, previousLabel }) {
  if (!breakdown.count && !previousBreakdown.count) {
    return `📭 Ainda não há gastos em ${monthLabel} nem em ${previousLabel} para comparar.`;
  }

  const comparison = compareBreakdowns(breakdown, previousBreakdown);
  const lines = [
    `📊 *${monthLabel} x ${previousLabel}*${cutoffDay ? ` (os dois até o dia ${cutoffDay})` : ''}`,
    `${money(comparison.atualCents)} agora · ${money(comparison.anteriorCents)} antes · diferença ${signedMoney(comparison.deltaCents)}${comparison.anteriorCents ? ` (${signedPercent(comparison.deltaCents, comparison.anteriorCents)})` : ''}`,
    '',
    ...comparison.categories
      .filter((category) => category.atualCents || category.anteriorCents)
      .slice(0, 8)
      .map((category) => `• ${category.nome}: ${money(category.atualCents)} (${category.deltaCents === 0 ? 'igual' : signedMoney(category.deltaCents)})`),
  ];

  return lines.join('\n');
}

function topPlacesMessage({ breakdown, monthLabel }) {
  const places = rankedPlaces(breakdown);

  if (!places.length) {
    return `Ainda não identifiquei estabelecimentos nos gastos de ${monthLabel}. Dica: registre com o nome do lugar, ex.: _ifood 42_ ou _assaí 310_.`;
  }

  return [
    `🏪 *Onde você mais gastou em ${monthLabel}*`,
    ...places.slice(0, 8).map((place, index) =>
      `${index + 1}. ${place.nome} — ${money(place.totalCents)} (${place.count}x) · ${place.sub === DEFAULT_SUBCATEGORY ? place.categoria : place.sub}`),
  ].join('\n');
}

function placeKeyOf(expense) {
  const info = classifyExpense(expense);
  const place = placeOf(expense, info);

  return place ? place.key : `g:${normalizeText(cleanDescription(expense.desc))}`;
}

// Assinaturas e contas recorrentes a partir dos últimos meses (mais recente por último).
function detectRecurring(months = []) {
  const groups = new Map();

  months.forEach((expenses, monthIndex) => {
    (expenses || []).forEach((expense) => {
      const cents = toCents(expense?.value);

      if (cents <= 0 || expense.parcelaId) {
        return;
      }

      const info = classifyExpense(expense);
      const place = placeOf(expense, info) || { key: `g:${normalizeText(cleanDescription(expense.desc))}`, nome: displayName(expense.desc) };
      const group = groups.get(place.key) || {
        assinatura: info.assinatura,
        categoria: info.categoria,
        key: place.key,
        meses: new Map(),
        nome: place.nome,
        sub: info.sub,
      };
      const month = group.meses.get(monthIndex) || { cents: 0, count: 0 };

      month.cents += cents;
      month.count += 1;
      group.meses.set(monthIndex, month);
      groups.set(place.key, group);
    });
  });

  const lastIndex = months.length - 1;

  return [...groups.values()].map((group) => {
    const values = [...group.meses.values()];
    const single = values.every((month) => month.count === 1);
    const amounts = values.map((month) => month.cents).sort((a, b) => a - b);
    const median = amounts[Math.floor(amounts.length / 2)];
    const stable = amounts.every((amount) => Math.abs(amount - median) <= median * 0.15);
    const repeated = group.meses.size >= 2 && single && stable && !EVERYDAY_SUBS.has(group.sub);

    if (!group.assinatura && !repeated) {
      return null;
    }

    const latestMonth = Math.max(...group.meses.keys());

    return {
      ativa: latestMonth >= lastIndex - 1,
      categoria: group.categoria,
      conhecida: group.assinatura,
      key: group.key,
      mensalCents: group.meses.get(latestMonth).cents,
      meses: group.meses.size,
      nome: group.nome,
    };
  }).filter((item) => item && item.ativa).sort((a, b) => b.mensalCents - a.mensalCents || a.nome.localeCompare(b.nome));
}

function recurringMessage({ fixed = [], installments = [], recurring = [] }) {
  if (!recurring.length && !fixed.length && !installments.length) {
    return [
      'Ainda não identifiquei assinaturas ou contas recorrentes nos seus gastos.',
      'Dica: registre com o nome do serviço (ex.: _netflix 44,90_) ou cadastre: _gasto fixo internet 99 dia 10_',
    ].join('\n');
  }

  const lines = ['🔁 *Assinaturas e contas recorrentes*'];
  let monthly = 0;

  if (recurring.length) {
    lines.push('', 'Identificadas nos seus gastos:');
    recurring.slice(0, 12).forEach((item) => {
      monthly += item.mensalCents;
      lines.push(`• ${item.nome}: ${money(item.mensalCents)}/mês (${money(item.mensalCents * 12)}/ano)`);
    });
  }

  const recurringKeys = new Set(recurring.map((item) => item.key));
  const extraFixed = fixed.filter((item) => !recurringKeys.has(placeKeyOf(item)));

  if (extraFixed.length) {
    lines.push('', 'Gastos fixos cadastrados:');
    extraFixed.slice(0, 10).forEach((item) => {
      const cents = toCents(item.value);

      monthly += cents;
      lines.push(`• ${displayName(item.desc)}: ${money(cents)}/mês${item.dia ? ` (dia ${item.dia})` : ''}`);
    });
  }

  if (installments.length) {
    const total = installments.reduce((sum, item) => sum + toCents(item.value), 0);

    lines.push('', `Parcelas neste mês: ${installments.length} — ${money(total)}`);
    installments.slice(0, 5).forEach((item) => {
      lines.push(`• ${cleanDescription(item.desc)}: ${money(toCents(item.value))}${item.parcelaNum && item.parcelaTotal ? ` (${item.parcelaNum}/${item.parcelaTotal})` : ''}`);
    });
  }

  if (monthly > 0) {
    lines.push('', `Total recorrente: *${money(monthly)} por mês* — ${money(monthly * 12)} por ano.`);
    lines.push('Vale revisar o que você realmente usa: cada assinatura cancelada vira dinheiro para sua meta.');
  }

  return lines.join('\n');
}

module.exports = {
  buildBreakdown,
  categoryMessage,
  cleanDescription,
  compareBreakdowns,
  comparisonMessage,
  detectRecurring,
  displayName,
  emojiFor,
  findCategory,
  findSub,
  monthMessage,
  monthTip,
  money,
  periodHighlights,
  placeKeyOf,
  placesMessage,
  projectMonth,
  recurringMessage,
  significantWords,
  subcategoryMessage,
  topPlacesMessage,
};
