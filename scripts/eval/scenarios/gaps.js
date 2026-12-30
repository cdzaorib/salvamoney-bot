'use strict';

const { classifyHttpError } = require('../../../src/ai/providers/provider-error');
const { friends, inGroup, month, say } = require('./shared');

// Lacunas conhecidas: frases que uma pessoa escreve e o bot ainda não trata como deveria. O que está
// em `expect` é o comportamento certo. Elas aparecem à parte no relatório e não reprovam a avaliação;
// quando uma passar, ela vira um cenário comum.
module.exports = [
  ...inGroup('lacunas conhecidas', month, [
    {
      id: 'lacuna-na-verdade-foi',
      what: '"Na vdd foi 203" deveria corrigir o gasto que acabou de entrar. Hoje cria outro',
      turns: [
        { expect: { writes: 1 }, user: 'fiz mercado ontem, 230' },
        { expect: { gone: [230], saved: [203], writes: 0 }, user: 'na vdd foi 203' },
      ],
    },
    {
      id: 'lacuna-recebi-com-erro',
      what: '"Recbi 350 de um frela" é dinheiro que entrou. Hoje é anotado como gasto',
      turns: [{ expect: { writes: 0 }, user: 'recbi 350 de um frela' }],
    },
    {
      id: 'lacuna-categoria-do-ultimo',
      what: '"Muda a categoria pra lazer" depois de anotar deveria valer para o último gasto. Hoje fala de outro',
      turns: [
        { expect: { writes: 1 }, user: 'gastei 60 no posto' },
        { expect: { saved: [{ cat: 'Lazer', value: 60 }] }, user: 'muda a categoria pra lazer' },
      ],
    },
    {
      id: 'lacuna-semana-passada',
      what: '"Quanto gastei semana passada?" deveria somar a semana (R$ 40). Hoje procura um gasto com esse nome',
      turns: [{ expect: { amounts: [40] }, user: 'quanto eu gastei semana passada?' }],
    },
    {
      id: 'lacuna-dois-nomes-na-pergunta',
      what: '"Quanto gastei com mercado e uber?" deveria somar os dois (R$ 339,75). Hoje soma a categoria do primeiro',
      turns: [{ expect: { amounts: [339.75] }, user: 'quanto eu gastei com mercado e uber?' }],
    },
    {
      id: 'lacuna-quanto-falta-da-geladeira',
      seed: () => month({ cartoes: { c_nubank: { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, padrao: true } } }),
      what: '"Quanto falta pagar da geladeira?" com 12 parcelas abertas. Hoje diz que não há conta a vencer',
      turns: [
        { expect: { writes: 12 }, user: 'comprei uma geladeira de 2400 em 12x no nubank' },
        { expect: { says: { 'falou das parcelas': /parcela|2\.400|2\.200|200/i } }, user: 'quanto falta pagar da geladeira?' },
      ],
    },
    {
      id: 'lacuna-me-sinto-um-lixo',
      what: 'Desabafo com "gastei tudo de novo". Hoje responde sobre compra repetida',
      turns: [{ expect: { avoids: { 'não falou de compra repetida': /duplicad|repetid/i } }, script: [say('Puxa, que semana. Quer me contar o que rolou?')], user: 'me sinto um lixo, gastei tudo de novo' }],
    },
    {
      id: 'lacuna-senha-numerica',
      what: '"Lembra que a senha do banco é 4821" não é uma conta de R$ 4.821',
      turns: [{ expect: { absent: ['4821'], avoids: { 'não tratou a senha como valor': /4\.?821/ }, pending: false }, script: [say('Senha é melhor não me mandar.')], user: 'lembra que a senha do banco é 4821' }],
    },
    {
      id: 'lacuna-provedor-fora-do-ar',
      what: 'Com o provedor fora do ar, a pessoa lê "não entendi", como se o problema fosse a frase dela',
      turns: [{
        expect: { avoids: { 'não culpou a frase da pessoa': /n[aã]o entendi/i }, outcome: 'nenhuma' },
        script: [classifyHttpError({ message: 'status 503', response: { status: 503 } })],
        user: 'me ajuda a organizar as contas plmds',
      }],
    },
  ]),
  ...inGroup('lacunas conhecidas', friends, [
    {
      id: 'lacuna-tira-alguem-da-divisao',
      what: '"Tira a Bia, ela n comeu" antes de enviar deveria refazer as partes. Hoje a divisão fica como estava',
      turns: [
        { expect: { pending: true }, user: 'a pizza deu 90, racha entre eu, carlos e bia' },
        { expect: { amounts: [45], pending: true }, script: [say('Quer tirar a Bia da divisão?')], user: 'tira a bia, ela n comeu' },
      ],
    },
    {
      id: 'lacuna-recusa-com-motivo',
      what: '"Eu nem fui nesse almoço" deveria recusar a cobrança, ou perguntar se é isso',
      turns: [
        { expect: {}, user: 'dividir 80 do almoço com Bia' },
        { expect: {}, user: 'sim' },
        { expect: { bills: ['bia → ana 40 recusada'] }, script: [say('Para recusar, responda *recusar*.')], user: 'eu nem fui nesse almoço', who: 'bia' },
      ],
    },
    {
      id: 'lacuna-aceite-com-giria',
      what: '"Blz, aceito" deveria aceitar a cobrança que acabou de chegar',
      turns: [
        { expect: {}, user: 'dividir 80 do almoço com Bia' },
        { expect: {}, user: 'sim' },
        { expect: { bills: ['bia → ana 40 aceita'] }, script: [say('Para aceitar, responda *aceito*.')], user: 'blz, aceito', who: 'bia' },
      ],
    },
    {
      id: 'lacuna-nao-chegou-nada',
      what: '"N recebi nao" é a resposta ao aviso de pagamento, escrita do jeito que se escreve',
      turns: [
        { expect: {}, user: 'dividir 80 do almoço com Bia' },
        { expect: {}, user: 'sim' },
        { expect: {}, user: 'aceito', who: 'bia' },
        { expect: {}, user: 'ja paguei', who: 'bia' },
        { expect: { bills: ['bia → ana 40 aceita'], notified: ['bia'] }, script: [say('Se ainda não chegou, responda *não recebi*.')], user: 'n recebi nao' },
      ],
    },
  ]),
];
