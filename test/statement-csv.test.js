'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseBankCsv } = require('../src/bot/invoice-csv');
const { shortDescription } = require('../src/bot/statement-rows');
const { createWebhookParser } = require('../src/webhook-parser');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

// Extrato de conta e fatura de cartão em CSV, do jeito que cada banco exporta. Os arquivos abaixo são inventados: seguem os
// nomes de colunas que os bancos usam, mas nenhum é o arquivo de uma pessoa.

const { ana, carlos } = USERS;
const now = new Date('2026-12-14T15:00:00Z');
const csv = (...lines) => lines.join('\n');
const file = (text, { encoding = 'utf8', type = 'invoice-csv' } = {}) => ({ base64: Buffer.from(text, encoding).toString('base64'), type });

const NUBANK = csv(
  'Data,Valor,Identificador,Descrição',
  '01/12/2026,-32.90,65a1-0001,Compra no débito - UBER TRIP',
  '02/12/2026,-50.00,65a1-0002,Transferência enviada pelo Pix - MARIA SILVA - •••.123.456-•• - NU PAGAMENTOS - IP (0260) Agência: 1 Conta: 12345-6',
  '05/12/2026,4200.00,65a1-0003,Transferência Recebida - EMPRESA LTDA - 12.345.678/0001-90 - ITAÚ (0341) Agência: 1 Conta: 2',
  '06/12/2026,-1250.00,65a1-0004,Pagamento de fatura',
  '07/12/2026,-300.00,65a1-0005,Aplicação RDB',
  '08/12/2026,-4.40,65a1-0006,Compra no débito - METRO BILHETE',
  '08/12/2026,-4.40,65a1-0007,Compra no débito - METRO BILHETE',
);

// O que saiu e o que entrou, em centavos, com a descrição.
const STATEMENTS = {
  'apresentação antes da tabela, descrição em duas colunas e saldo ao lado do valor': [csv(
    ' Extrato Conta Corrente ', 'Conta ;12345678', 'Período ;01/12/2026 a 31/12/2026', 'Saldo ;1.234,56', '',
    'Data Lançamento;Histórico;Descrição;Valor;Saldo', '01/12/2026;Pix enviado ;Maria Silva;-50,00;950,00', '05/12/2026;Salário;Empresa Ltda;4.200,00;5.150,00',
  ), [['saida', 5000, 'Pix enviado - Maria Silva'], ['entrada', 420000, 'Salário - Empresa Ltda']]],
  'arquivo sem cabeçalho': [csv(
    '02/12/2026;PIX TRANSF MARIA 02/12;-50,00', '05/12/2026;SALARIO;3.000,00', '06/12/2026;SALDO DO DIA;2.950,00',
  ), [['saida', 5000, 'PIX TRANSF MARIA 02/12'], ['entrada', 300000, 'SALARIO']]],
  'colunas de crédito e débito, descrição que continua embaixo, saldo anterior e total': [csv(
    'Extrato de: Ag: 1234 | CC: 12345-6 | Entre 01/12/2026 e 31/12/2026;;;;;', 'Data;Histórico;Docto.;Crédito (R$);Débito (R$);Saldo (R$);',
    '30/11/2026;SALDO ANTERIOR;;;;1.000,00;', '01/12/2026;PIX QR CODE DINAMICO;1234567;;45,90;954,10;', ';DES: PADARIA PAO BOM 01/12;;;;;',
    '05/12/2026;TRANSF SALARIO;7654321;3.000,00;;3.954,10;', 'Total;;;3.000,00;45,90;3.954,10;',
  ), [['saida', 4590, 'PIX QR CODE DINAMICO DES: PADARIA PAO BOM 01/12'], ['entrada', 300000, 'TRANSF SALARIO']]],
  'colunas de entrada e saída com zero na outra': [csv(
    'EXTRATO DE CONTA CORRENTE', '', 'Data Lançamento,Data Contábil,Título,Descrição,Entrada(R$),Saída(R$),Saldo do Dia(R$)',
    '01/12/2026,01/12/2026,Pix enviado,MARIA SILVA,0.00,50.00,950.00', '05/12/2026,05/12/2026,Recebimento,SALARIO,4200.00,0.00,5150.00',
  ), [['saida', 5000, 'Pix enviado - MARIA SILVA'], ['entrada', 420000, 'Recebimento - SALARIO']]],
  'letra que diz se é débito ou crédito, data sem separador': [csv(
    '"Conta";"Data_Mov";"Nr_Doc";"Historico";"Valor";"Deb_Cred"', '"000123";"20261201";"011234";"COMPRA PADARIA";"32.90";"D"', '"000123";"20261205";"051234";"CRED SALARIO";"3000.00";"C"',
  ), [['saida', 3290, 'COMPRA PADARIA'], ['entrada', 300000, 'CRED SALARIO']]],
  'resumo com outra tabela em cima, data com traço': [csv(
    'INITIAL_BALANCE;CREDITS;DEBITS;FINAL_BALANCE', '1.000,00;300,00;-50,00;1.250,00', '', 'RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE',
    '01-12-2026;Pix enviado Maria;123;-50,00;950,00', '02-12-2026;Pix recebido João;124;300,00;1.250,00',
  ), [['saida', 5000, 'Pix enviado Maria'], ['entrada', 30000, 'Pix recebido João']]],
  'tipo escrito por extenso e linhas de saldo com data que não existe': [csv(
    '"Data","Lançamento","Detalhes","N° documento","Valor","Tipo Lançamento"', '"30/11/2026","Saldo Anterior","","","1.000,00",""', '"01/12/2026","Compra com Cartão","02/12 PADARIA","12345","-12,50","Saída"',
    '"05/12/2026","Recebimento de Proventos","EMPRESA","12347","4.200,00","Entrada"', '"00/00/0000","Saldo do dia","","","5.187,50",""', '"31/12/2026","S A L D O","","","5.187,50",""',
  ), [['saida', 1250, 'Compra com Cartão - 02/12 PADARIA'], ['entrada', 420000, 'Recebimento de Proventos - EMPRESA']]],
};

Object.entries(STATEMENTS).forEach(([name, [source, expected]]) => test(`extrato CSV: ${name}`, () => {
  const { doubt, error, invalid, kind, rows } = parseBankCsv(source);

  assert.deepEqual({ error, invalid, kind }, { error: undefined, invalid: 0, kind: 'extrato' });
  assert.equal(doubt, name === 'arquivo sem cabeçalho' ? 'extrato' : '', 'só o arquivo que não diz o que é deixa dúvida');
  assert.deepEqual(rows.map(({ cents, description, flow }) => [flow, cents, description]), expected);
}));

test('fatura em CSV: nomes de colunas de cada banco, parcela em coluna própria e pagamento fora', () => {
  const read = (...lines) => {
    const { doubt, excluded, invalid, kind, refunds, rows } = parseBankCsv(csv(...lines));

    assert.deepEqual([kind, doubt, invalid], ['fatura', '', 0]);

    return { excluded, refunds: refunds.map(({ cents }) => cents), rows: rows.map(({ cents, date, description }) => [date, cents, description]) };
  };

  assert.deepEqual(read('date,title,amount', '2026-12-01,Uber *Trip,32.90', '2026-12-05,Pagamento recebido,-900.00', '2026-12-06,Estorno de Loja Azul,-20.00'),
    { excluded: 2, refunds: [2000], rows: [['2026-12-01', 3290, 'Uber *Trip']] });
  assert.deepEqual(read('"Data","Lançamento","Categoria","Tipo","Valor"', '"01/12/2026","UBER","TRANSPORTE","Compra à vista","R$ 32,90"', '"02/12/2026","LOJA TENIS","VESTUARIO","Parcela 2/3","R$ 1.100,00"',
    '"05/12/2026","PAGAMENTO ON LINE","OUTROS","Pagamento","-R$ 900,00"'),
  { excluded: 1, refunds: [], rows: [['2026-12-01', 3290, 'UBER'], ['2026-12-02', 110000, 'LOJA TENIS - Parcela 2/3']] });
  assert.deepEqual(read('Data de Compra;Nome no Cartão;Final do Cartão;Categoria;Descrição;Parcela;Valor (em US$);Cotação (em R$);Valor (em R$)',
    '01/12/2026;ANA;1234;Transporte;UBER;Única;0;0;32,90', '02/12/2026;ANA;1234;Vestuário;LOJA TENIS;2/3;0;0;100,00', '05/12/2026;ANA;1234;;Inclusao de Pagamento;Única;0;0;-900,00'),
  { excluded: 1, refunds: [], rows: [['2026-12-01', 3290, 'UBER'], ['2026-12-02', 10000, 'LOJA TENIS - Parcela 2/3']] });
});

test('fatura com as compras negativas: o sinal da maioria diz o que é compra, e o pagamento continua fora', () => {
  const { excluded, refunds, rows } = parseBankCsv(csv('data;descricao;valor', '01/12/2026;Padaria;-12,50', '02/12/2026;Mercado;-40,00', '03/12/2026;Estorno Mercado;40,00', '05/12/2026;Pagamento recebido;900,00'), 'fatura');

  assert.deepEqual([rows.map(({ cents }) => cents), refunds.map(({ cents }) => cents), excluded], [[1250, 4000], [4000], 2]);
  // Um crédito sozinho, ou vários estornos, não viram compra.
  assert.deepEqual(parseBankCsv(csv('date,title,amount', '2026-12-01,Ajuste,-5.00')).rows, []);
  assert.deepEqual(parseBankCsv(csv('date,title,amount', '2026-12-01,Loja,10.00', '2026-12-02,Estorno Loja,-10.00', '2026-12-03,Estorno Azul,-5.00')).rows.map(({ cents }) => cents), [1000]);
  // O nome do tipo muda de banco para banco. Só o que é pagamento ou entrada fica fora.
  assert.deepEqual(parseBankCsv(csv('Data;Tipo;Estabelecimento;Valor', '01/12/2026;Nacional;Padaria;12,50', '02/12/2026;Receita;Empresa;900,00', '03/12/2026;;Pagamento efetuado;700,00')).rows.map(({ cents }) => cents), [1250]);
});

test('CSV que serve para os dois: a legenda decide, e sem ela a prévia diz como leu', () => {
  const kind = (source, asked) => {
    const { doubt, kind: read } = parseBankCsv(source, asked);

    return [read, doubt];
  };
  const mixed = csv('data;descricao;valor', '01/12/2026;Padaria;-12,50', '02/12/2026;Mercado;-40,00', '03/12/2026;Empresa;900,00');
  const few = csv('data;descricao;valor', '01/12/2026;Loja;12,50', '02/12/2026;Mercado;40,00', '03/12/2026;Loja;-12,50');

  assert.deepEqual([kind(mixed), kind(mixed, 'fatura')], [['extrato', 'extrato'], ['fatura', '']]);
  assert.deepEqual([kind(few), kind(few, 'extrato')], [['fatura', 'fatura'], ['extrato', '']]);
  assert.deepEqual(kind(csv('data;descricao;valor', '01/12/2026;Loja;12,50')), ['fatura', ''], 'lista só de compras não deixa dúvida');
  // Sem nenhum sinal de menos, não há como saber o que saiu: nada vira gasto, e a prévia explica.
  assert.deepEqual(kind(csv('data;descricao;valor', '01/12/2026;Pix Maria;50,00')), ['extrato', 'sem_sinal']);
  // O que o arquivo diz vale mais que a legenda.
  assert.deepEqual(kind(NUBANK, 'fatura'), ['extrato', '']);
});

test('valor cortado, linha quebrada e arquivo que não é tabela não viram gasto', () => {
  const { invalid, rows } = parseBankCsv(csv('Data,Histórico,Valor', '01/12/2026,Padaria,-12,50', '31/02/2026,Loja,-10.00', '03/12/2026,Mercado,-abc', '04/12/2026,,-7.00', '05/12/2026,Farmácia,-9.00'));

  // Sem aspas, "-12,50" vira duas colunas: lido como está, seria uma compra de R$ 12,00.
  assert.deepEqual([invalid, rows.map(({ cents }) => cents)], [4, [900]]);
  assert.equal(parseBankCsv('oi, tudo bem?').error, 'colunas');
  assert.equal(parseBankCsv('').error, 'colunas');
  assert.equal(parseBankCsv('data;descricao;valor').error, 'colunas');
  assert.equal(parseBankCsv('data;descricao;valor\n01/12/2026;"Loja;10,00').error, 'colunas', 'aspas que nunca fecham');
  assert.equal(parseBankCsv(`data;descricao;valor\n${'01/12/2026;Loja;10,00\n'.repeat(401)}`).error, 'linhas');
  assert.equal(parseBankCsv('data;descricao;valor\n01/12/2026;Bar "do Zé";10,00').rows[0].description, 'Bar "do Zé"');
});

test('a descrição guardada não leva documento, agência nem conta de quem recebeu', () => {
  assert.equal(shortDescription('Transferência enviada pelo Pix - MARIA SILVA - •••.123.456-•• - NU PAGAMENTOS - IP (0260) Agência: 1 Conta: 1'), 'Pix MARIA SILVA');
  assert.equal(shortDescription('Transferência enviada pelo Pix - EMPRESA DE NOME COMPRIDO LTDA - 12.345.678/0001-90 - BANCO'), 'Pix EMPRESA DE NOME COMPRIDO LTDA');
  // O texto é cortado em 100 letras, e o corte pode cair no meio do documento.
  assert.equal(shortDescription('Transferência enviada pelo Pix - MARIA SILVA - •••.12'), 'Pix MARIA SILVA');
  assert.equal(shortDescription('Transferência enviada pelo Pix - MARIA SILVA - •••'), 'Pix MARIA SILVA');
  assert.equal(shortDescription('Compra no débito - PADARIA PAO BOM'), 'PADARIA PAO BOM');
  assert.equal(shortDescription('Pix - Enviado - 01/12 10:20 MARIA SILVA'), 'Pix MARIA SILVA');
  assert.equal(shortDescription('LOJA - 24.HORAS'), 'LOJA - 24.HORAS');
});

function setup(seed = baseSeed()) {
  const harness = createHarness({ now, seed });
  const send = async (user, media, text = '') => {
    const reply = await harness.service.processarMensagem(user.phone, text, media, {});

    return typeof reply === 'string' ? reply : reply?.message || String(reply);
  };

  return { ...harness, expenses: (user) => Object.values(harness.userValue(user, 'gastos/2026_11') || {}).filter(Boolean), send };
}

test('extrato CSV sem legenda: prévia sem gravar, salário e fatura fora, confirmação, repetição e desfazer', async () => {
  const chat = setup();
  const preview = await chat.send(ana, file(NUBANK));

  assert.match(preview, /Prévia do extrato · 4 saída\(s\) nova\(s\) · R\$ 91,70/);
  assert.match(preview, /Entradas, pagamentos de fatura e aplicações, que não são gasto: 3\. Linhas inválidas: 0\./);
  assert.match(preview, /02\/12(?:\/2026)? · Pix MARIA SILVA · R\$ 50,00/);
  assert.doesNotMatch(preview, /123\.456|Agência|Conta:|mande de novo com a legenda/);
  assert.equal(chat.expenses(ana).length, 0, 'a prévia não grava nada');

  assert.match(await chat.say(ana, 'sim'), /Importei 4 compra\(s\) do extrato/);
  // Duas passagens iguais no mesmo dia são duas saídas do extrato.
  assert.deepEqual(chat.expenses(ana).map(({ value }) => value).sort((a, b) => a - b), [4.4, 4.4, 32.9, 50]);
  assert.doesNotMatch(JSON.stringify(chat.expenses(ana)), /123\.456|12345-6/);
  assert.equal(chat.expenses(carlos).length, 0, 'nada na conta de outra pessoa');

  const again = await chat.send(ana, file(NUBANK), 'extrato de dezembro');

  assert.match(again, /0 saída\(s\) nova\(s\).*Já registradas ou repetidas no arquivo: 4\./s);
  assert.match(await chat.say(ana, 'desfazer importação do extrato'), /Desfiz a última importação de extrato: 4 compra\(s\) saíram dos gastos/);
  assert.equal(chat.expenses(ana).length, 0);
});

test('o mesmo período em CSV e em OFX não lança duas vezes, e Windows-1252 é lido', async () => {
  const chat = setup();
  const ofx = csv('OFXHEADER:100', '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>1</BANKACCTFROM><BANKTRANLIST>',
    '<STMTTRN><DTPOSTED>20261202<TRNAMT>-58.00<FITID>a1<MEMO>FARMÁCIA SÃO JOÃO</STMTTRN>', '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>');

  // O conteúdo é OFX, mesmo que o nome do arquivo seja outro.
  assert.match(await chat.send(ana, file(ofx)), /1 saída\(s\) nova\(s\) · R\$ 58,00/);
  await chat.say(ana, 'sim');

  const preview = await chat.send(ana, file(csv('Data;Histórico;Valor', '02/12/2026;FARMÁCIA SÃO JOÃO;-58,00', '03/12/2026;AÇAÍ DA PRAÇA;-20,00'), { encoding: 'latin1' }));

  assert.match(preview, /1 saída\(s\) nova\(s\) · R\$ 20,00.*repetidas no arquivo: 1\..*AÇAÍ DA PRAÇA/s);
});

test('dúvida entre extrato e fatura aparece na prévia, e a legenda resolve', async () => {
  const chat = setup();
  const source = csv('data;descricao;valor', '01/12/2026;Padaria;-12,50', '02/12/2026;Mercado;-40,00', '03/12/2026;Empresa;900,00');

  assert.match(await chat.send(ana, file(source)), /2 saída\(s\) nova\(s\) · R\$ 52,50.*Li como \*extrato de conta\*\. Se for fatura de cartão, mande de novo com a legenda \*fatura\*/s);
  assert.doesNotMatch(await chat.send(ana, file(source), 'extrato'), /Li como/);
  assert.match(await chat.say(ana, 'prévia extrato\ndata;descricao;valor\n01/12/2026;Padaria;-12,50'), /Prévia do extrato · 1 saída\(s\) nova\(s\) · R\$ 12,50/);
  assert.match(await chat.say(ana, 'prévia extrato\ndata;descricao;valor\n01/12/2026;Padaria;12,50'), /0 saída\(s\) nova\(s\).*Nenhum valor veio com sinal de menos/s);
  assert.equal(chat.expenses(ana).length, 0);
});

test('arquivo que o bot não lê: a resposta diz o que mandar no lugar', async () => {
  const chat = setup();
  const unsupported = (fileKind) => ({ base64: null, fileKind, type: 'file-unsupported' });

  assert.match(await chat.send(ana, unsupported('pdf')), /Ainda não leio \*PDF\*.*exporte em \*CSV\* ou \*OFX\*/s);
  // A legenda de um arquivo recusado não vira um gasto.
  assert.match(await chat.send(ana, unsupported('pdf'), 'mercado 50'), /Ainda não leio \*PDF\*/);
  assert.match(await chat.send(ana, unsupported('excel')), /planilha do \*Excel\*.*salve como \*CSV\*/s);
  assert.match(await chat.send(ana, unsupported('outro')), /Esse tipo de arquivo eu não leio/);
  assert.match(await chat.send(ana, file('oi, tudo bem?')), /Não achei data, descrição e valor nesse arquivo/);
  // O nome diz CSV, mas o conteúdo é outro.
  assert.match(await chat.send(ana, { base64: Buffer.from('%PDF-1.7').toString('base64'), type: 'invoice-csv' }), /não é um extrato em texto, então não abri/);
  assert.match(await chat.send(ana, { base64: null, type: 'invoice-csv' }), /Não consegui ler o anexo/);
  assert.match(await chat.say(ana, 'importar extrato'), /Importar extrato ou fatura.*exporte o extrato ou a fatura em \*CSV\* ou \*OFX\*/s);
  assert.equal(chat.expenses(ana).length, 0);
  assert.match(await chat.send({ phone: '5511900000099' }, unsupported('pdf')), /conta|Entre/i);
});

test('canal: cada tipo de documento chega com o nome certo, e o que o bot não lê vem sem o conteúdo', () => {
  const parser = createWebhookParser({ instanceName: 'salva' });
  const kindOf = (fileName, mimetype) => {
    const { base64, fileKind, type } = parser.getMediaInfo({ data: { message: { documentMessage: { base64: 'QUJD', fileName, mimetype } } } });

    return [type, fileKind || '', base64 || ''];
  };

  assert.deepEqual(kindOf('NU_123.csv', 'text/csv'), ['invoice-csv', '', 'QUJD']);
  assert.deepEqual(kindOf('extrato.CSV', 'application/vnd.ms-excel'), ['invoice-csv', '', 'QUJD'], 'o Windows chama CSV de Excel');
  assert.deepEqual(kindOf(undefined, 'text/comma-separated-values'), ['invoice-csv', '', 'QUJD']);
  assert.deepEqual(kindOf('extrato.txt', 'text/plain'), ['invoice-csv', '', 'QUJD']);
  assert.deepEqual(kindOf('extrato.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), ['file-unsupported', 'excel', '']);
  assert.deepEqual(kindOf('fatura.pdf', 'application/pdf'), ['file-unsupported', 'pdf', '']);
  assert.deepEqual(kindOf('programa.exe', 'application/octet-stream'), ['file-unsupported', 'outro', '']);
});
