import { activityLabel, addMonths, channelLabel, currentMonth, formatCents, formatDate, formatDateTime, formatDay, formatMonth, isMonth, newMessageId, parseEmphasis } from '@/lib/format';

describe('dinheiro e datas na tela', () => {
  test('centavos inteiros viram reais sem passar por número quebrado', () => {
    expect(formatCents(0)).toBe('R$ 0,00');
    expect(formatCents(5)).toBe('R$ 0,05');
    expect(formatCents(4590)).toBe('R$ 45,90');
    expect(formatCents(123456789)).toBe('R$ 1.234.567,89');
    expect(formatCents(-1990)).toBe('−R$ 19,90');
    // 0,1 + 0,2 em reais daria 0,30000000000000004: em centavos a soma é exata.
    expect(formatCents(10 + 20)).toBe('R$ 0,30');
  });

  test('valor ausente ou inválido vira um traço, nunca um número inventado', () => {
    expect(formatCents(undefined)).toBe('—');
    expect(formatCents(null)).toBe('—');
    expect(formatCents(Number.NaN)).toBe('—');
    expect(formatCents(Number.POSITIVE_INFINITY)).toBe('—');
  });

  test('meses andam certo na virada do ano', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-03', -24)).toBe('2024-03');
    expect(formatMonth('2026-09')).toBe('setembro de 2026');
    expect(formatMonth('2026-13')).toBe('');
    expect(formatMonth(null)).toBe('');
    expect(isMonth('2026-00')).toBe(false);
    expect(currentMonth(new Date(2027, 0, 1))).toBe('2027-01');
  });

  test('datas do servidor aparecem no formato do Brasil', () => {
    expect(formatDay('2026-09-25')).toBe('25/09');
    expect(formatDate('2027-01-05')).toBe('05/01/2027');
    expect(formatDay('lixo')).toBe('');
    expect(formatDateTime('nada')).toBe('');
    expect(formatDateTime(new Date(2026, 8, 25, 9, 5).toISOString())).toBe('25/09/2026 09:05');
  });
});

describe('texto da conversa', () => {
  test('negrito e itálico do WhatsApp viram trechos destacados', () => {
    expect(parseEmphasis('Você tem *R$ 10* livres e _pouco_ tempo.')).toEqual([
      { bold: false, italic: false, text: 'Você tem ' },
      { bold: true, italic: false, text: 'R$ 10' },
      { bold: false, italic: false, text: ' livres e ' },
      { bold: false, italic: true, text: 'pouco' },
      { bold: false, italic: false, text: ' tempo.' },
    ]);
  });

  test('o que não é marcação aparece exatamente como veio', () => {
    expect(parseEmphasis('conta_de_luz e 2 * 3')).toEqual([{ bold: false, italic: false, text: 'conta_de_luz e 2 * 3' }]);
    expect(parseEmphasis('<b>oi</b>')).toEqual([{ bold: false, italic: false, text: '<b>oi</b>' }]);
    expect(parseEmphasis('')).toEqual([]);
  });

  test('cada mensagem ganha um identificador novo, no formato que a API aceita', () => {
    const first = newMessageId();
    const second = newMessageId();

    expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(second).not.toBe(first);
    // Mesmo com o pior sorteio possível, o formato continua válido.
    expect(newMessageId(() => 0, () => 0)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(newMessageId(() => 0.999999999, () => Number.MAX_SAFE_INTEGER)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  test('atividade desconhecida tem um nome neutro em vez de um código', () => {
    expect(activityLabel('plano_alterado')).toBe('Plano alterado');
    expect(activityLabel('algo_novo')).toBe('Atividade na conta');
    expect(channelLabel('operador')).toBe('operador do SalvaMoney');
  });

  test('criar, usar e revogar uma chave de acesso têm nome próprio na atividade', () => {
    expect(activityLabel('chave_criada')).toBe('Chave de acesso criada');
    expect(activityLabel('chave_usada')).toBe('Outro programa leu seus dados com uma chave');
    expect(activityLabel('chave_revogada')).toBe('Chave de acesso revogada');
    expect(activityLabel('chaves_revogadas')).toBe('Todas as chaves de acesso revogadas');
    expect(channelLabel('api')).toBe('outro programa');
  });
});
