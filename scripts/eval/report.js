'use strict';

const { RUBRIC } = require('./judge');

// O relatório em texto. A primeira coisa que ele diz é se quem respondeu foi um roteiro ou um modelo
// de verdade: um resultado simulado não pode ser lido como a qualidade de um modelo.
const LINE = '═'.repeat(88);
const MAX_REPLY = 420;
const NOTICE = {
  real: 'RESULTADO COM MODELO REAL',
  simulado: 'RESULTADO SIMULADO: nenhum modelo de IA respondeu aqui, e nada foi gasto',
};
const REASONS = {
  circuit_open: 'o provedor falhou várias vezes seguidas e ficou em pausa',
  controle_indisponivel: 'o controle de custos não respondeu',
  erro_provedor: 'o provedor devolveu erro',
  limite_categoria: 'o teto de gasto da rodada foi atingido',
  limite_mensal: 'o teto de gasto da rodada foi atingido',
  prazo: 'o tempo da resposta acabou',
  sem_provedor: 'nenhum modelo configurado tem chave',
  tarifa_nao_configurada: 'falta o preço do modelo ou o valor do dólar',
  teto: 'o teto de gasto da rodada foi atingido',
  timeout: 'o provedor não respondeu a tempo',
};

const count = (value) => Number(value || 0).toLocaleString('pt-BR');
const reais = (value, places = 4) => `R$ ${Number(value || 0).toLocaleString('pt-BR', { maximumFractionDigits: places, minimumFractionDigits: places })}`;
const seconds = (ms) => (ms === null || ms === undefined ? '—' : `${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} s`);
const total = (turns, key) => turns.reduce((sum, turn) => sum + Number(turn[key] || 0), 0);
const calls = (value) => `${count(value)} ${value === 1 ? 'chamada' : 'chamadas'}`;

function banner({ data, modelos = [], modo, totals }) {
  return [
    LINE,
    modo === 'real' ? `${NOTICE.real}: ${modelos.join(', ') || 'fila configurada no ambiente'}` : NOTICE.simulado,
    ...(modo === 'real'
      ? [`${new Date(data).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' })} · gasto estimado desta rodada: ${reais(totals.custoTotalBrl)}`]
      : ['No lugar da IA responde um roteiro. Isto prova que o bot e a avaliação funcionam;', 'não diz nada sobre a qualidade, o preço ou a velocidade de um modelo.']),
    LINE,
  ];
}

function measured(turns) {
  return `${calls(total(turns, 'calls'))} · ${count(total(turns, 'tokensIn'))} tokens de entrada, ${count(total(turns, 'tokensOut'))} de saída · ` +
    `${reais(total(turns, 'costBrl'))} · ${seconds(total(turns, 'ms'))}`;
}

function scenarioLines(result, { conversation, real }) {
  const { id, ok, turns, unanswered, what } = result;
  const lines = [`  ${ok ? '✔' : unanswered ? '?' : '✘'} ${id}: ${what}`];

  if (unanswered) {
    lines.push(`      sem avaliação: ${REASONS[unanswered] || unanswered}`);
  }

  turns.forEach((turn) => {
    const failed = turn.checks.filter((check) => !check.ok);

    if (!conversation && !failed.length) {
      return;
    }

    lines.push(`      › ${turn.who === 'ana' || !turn.who ? '' : `(${turn.who}) `}${turn.user}`);
    lines.push(`        ${String(turn.reply || '(sem resposta)').replace(/\s*\n\s*/g, ' ⏎ ').slice(0, MAX_REPLY)}`);
    failed.forEach(({ detail, name }) => lines.push(`        ✘ ${name}${detail ? ` (${detail})` : ''}`));

    if (turn.note) {
      lines.push(`        nota: ${RUBRIC.map((key) => `${key} ${turn.note[key]}`).join(' · ')}${turn.note.comentario ? ` (${turn.note.comentario})` : ''}`);
    }
  });

  // Quanto custou e quanto demorou só existe quando houve um modelo de verdade.
  if (real && total(turns, 'calls')) {
    lines.push(`      ${measured(turns)}`);
  }

  return lines;
}

function groupedLines(results, options) {
  const groups = [...new Set(results.map(({ group }) => group))];

  return groups.flatMap((group) => {
    const own = results.filter((result) => result.group === group);

    return [`${group || 'cenários'}: ${own.filter(({ ok }) => ok).length} de ${own.length}`, ...own.flatMap((result) => scenarioLines(result, options)), ''];
  });
}

function modelLines(models) {
  return Object.entries(models).flatMap(([name, model]) => [
    `  ${name}: ${calls(model.chamadas)} · ${count(model.erros)} com erro, ${count(model.tempoEsgotado)} sem resposta a tempo, ${count(model.inuteis)} com resposta inútil` +
      `${model.bloqueadas ? `, ${count(model.bloqueadas)} barradas antes de sair` : ''}`,
    `    metade das respostas em até ${seconds(model.p50Ms)}, 95% em até ${seconds(model.p95Ms)} · ${count(model.tokensEntrada)} tokens de entrada, ` +
      `${count(model.tokensSaida)} de saída · ${reais(model.custoBrl)}`,
  ]);
}

function totalLines({ naoRodaram = [], parou, totals }, real) {
  return [
    `Cenários aprovados: ${totals.cenariosAprovados} de ${totals.cenarios} · conferências: ${totals.conferenciasAprovadas} de ${totals.conferencias}`,
    ...(totals.cenariosSemResposta ? [`Sem avaliação, porque nenhum modelo respondeu: ${totals.cenariosSemResposta}`] : []),
    ...(naoRodaram.length ? [`A rodada parou antes do fim (${REASONS[parou] || parou}): ${naoRodaram.length} cenário(s) não rodaram.`] : []),
    `Mensagens respondidas sem IA: ${totals.turnosDoMotor} · com IA${real ? '' : ' (roteiro)'}: ${totals.turnosComIA} · refeitas: ${totals.respostasRefeitas} · ` +
      `mínimas (resposta do modelo recusada): ${totals.respostasMinimas} · erros de ferramenta: ${totals.errosDeFerramenta}`,
    ...(real ? [
      `Conversa: ${calls(totals.chamadasAoModelo)} · ${count(totals.tokensEntrada)} tokens de entrada, ${count(totals.tokensSaida)} de saída · ${reais(totals.custoBrl)}`,
      ...(totals.chamadasDoAvaliador ? [`Modelo avaliador: ${calls(totals.chamadasDoAvaliador)} · ${reais(totals.custoDoAvaliadorBrl)}`] : []),
      `Tempo por mensagem com IA: ${seconds(totals.msMedio)} em média, ${seconds(totals.msMaximo)} no pior caso`,
      ...(totals.notas ? [`Notas do modelo avaliador (1 a 5): ${RUBRIC.map((key) => `${key} ${totals.notas[key]}`).join(' · ')}`] : []),
      ...(Object.keys(totals.modelos).length ? ['', 'Por modelo:', ...modelLines(totals.modelos)] : []),
    ] : []),
  ];
}

// `falhas` e `lacunas` são rodadas à parte, só do modo simulado.
function report({ falhas = null, lacunas = null, ...outcome }, { details = false } = {}) {
  const real = outcome.modo === 'real';

  return [
    ...banner(outcome),
    '',
    ...groupedLines(outcome.results, { conversation: real || details, real }),
    ...(falhas ? groupedLines(falhas.results, { conversation: details, real: false }) : []),
    ...(lacunas ? [
      `lacunas conhecidas (o bot ainda erra; não contam na aprovação): ${lacunas.totals.cenariosAprovados} de ${lacunas.totals.cenarios} já resolvidas`,
      ...lacunas.results.flatMap((result) => [
        `  ${result.ok ? '✔ (já funciona: pode virar um cenário)' : '·'} ${result.id}: ${result.what}`,
        ...(details ? scenarioLines(result, { conversation: true, real: false }).slice(1) : []),
      ]),
      '',
    ] : []),
    ...(outcome.totals.cenarios ? totalLines(outcome, real) : []),
    ...(falhas ? [`Falhas do provedor aprovadas: ${falhas.totals.cenariosAprovados} de ${falhas.totals.cenarios}`] : []),
    ...(real ? [] : ['', `${NOTICE.simulado}.`]),
  ].join('\n');
}

module.exports = { NOTICE, REASONS, report };
