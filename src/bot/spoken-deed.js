'use strict';

const { HABITS, detectarCategoria } = require('./categories');

const AMOUNT = '(?:uns\\s+)?(?:R\\$\\s*)?\\d[\\d.,]*(?:\\s+reais)?';
const FUEL = '(?:gasolina|etanol|[aá]lcool|diesel|gnv|combust[ií]vel)';
const RIDE = '(?:\\s+(?:[oa]|meu|minha)\\s+(?:carro|moto|tanque))?';
const WENT = '(?:fui|passei|parei)\\s+(?:n(?:[oa]s?|uma?)|ao?s?|à)\\s+(?!(?:d[eé]bito|cr[eé]dito|cart[aã]o|pix)\\b)';
// O dinheiro que muda de lugar continua sendo da pessoa.
const OWN_MONEY = '(?!.*\\b(?:(?:minha|outra)\\s+conta|poupan\\S+|reserva|cofrinho|caixinha|corretora|invest\\S+)(?!\\p{L}))';

// "Almocei 35", "abasteci 100" e "consertei o carro 800" contam o gasto pelo que a pessoa fez. O nome dele é
// "almoço", "combustível" e "conserto do carro".
const DEEDS = [
  ['almocei', 'almoço'],
  ['jantei', 'jantar'],
  ['lanchei', 'lanche'],
  [`(?:abasteci${RIDE}|enchi\\s+o\\s+tanque)(?=.*\\b${FUEL}(?!\\p{L}))`, ''],
  [`(?:abasteci${RIDE}|enchi\\s+o\\s+tanque)`, 'combustível'],
  ['estacionei(?:\\s+(?:o|meu)\\s+carro)?', 'estacionamento'],
  ['cortei\\s+(?:o\\s+|meu\\s+)*cabelo', 'corte de cabelo'],
  ['fiz(?:\\s+(?:[oa]s?|minhas?|umas?))*(?=\\s+(?:unhas?|cabelo|barba|sobrancelhas?|depila[cç][aã]o|(?:super)?mercado|compras?|feira|exames?)(?!\\p{L}))', ''],
  ['(?:consertei|arrumei)\\s+([oa]s?)(?=\\s+\\p{L})', 'conserto d$1'],
  ['lavei\\s+([oa])(?=\\s+(?:carro|moto)\\b)', 'lavagem d$1'],
  ['troquei\\s+([oa]s?)(?=\\s+(?:[oó]leo|pneus?|bateria|pastilhas?|tela|vidros?|lentes?)\\b)', 'troca d$1'],
  ['(?:re)?carreguei\\s+([oa])(?=\\s+(?:celular|chip|bilhete|cart[aã]o\\s+d[eo]\\s+(?:[oô]nibus|metr[oô]))(?!\\p{L}))', 'recarga d$1'],
  ['renovei\\s+([oa])(?=\\s+\\p{L})', 'renovação d$1'],
  ['comi\\s+fora', 'refeição fora'],
  ['doei', 'doação'],
  ['apostei', 'aposta'],
  [`perdi(?=\\s+${AMOUNT}\\s+(?:n[oa]s?|em)\\s+(?:apostas?|jogos?|bets?|tigrinho|loteria|cassino)\\b)`, ''],
  // O extrato também conta o saque como gasto.
  ['saquei', 'saque'],
  [`(?:tirei|retirei|peguei)(?=\\s+${AMOUNT}\\s+[nd][oa]\\s+(?:minha\\s+)?(?:caixa|banco|conta)(?!\\p{L}))`, 'saque'],
  // Em "coloquei 100 de lado", o dinheiro foi guardado.
  [`(?:coloquei|botei|pus)(?=\\s+(?:${AMOUNT}\\s+de\\s+(?!lado|reserva|poupan)|(?:${FUEL}|cr[eé]ditos?)(?!\\p{L})))`, ''],
  [`(?:transferi|enviei|depositei)(?=\\s+${AMOUNT}\\s+(?:para|pr[ao]|n[oa])\\s)${OWN_MONEY}`, ''],
  // Falta dizer para quem foi.
  [`(?:transferi|enviei|mandei|(?:fiz|mandei|enviei)\\s+(?:(?:um|uma|[oa])\\s+)?(?:pix|transfer[eê]ncia)(?:\\s+de)?)(?=\\s+${AMOUNT}$)`, ''],
  [`${WENT}(\\D+?),?\\s+(?:(?:e|a[ií]|l[aá]|mas|eu)\\s+)*(?:gastei|paguei|deixei|deu|foi|ficou)(?=\\s+${AMOUNT})`, '$1'],
].map(([pattern, noun]) => ({ noun, pattern: new RegExp(`^${pattern}(?!\\p{L})\\s*`, 'iu') }));

// "Fui no mercado 120", "peguei um uber 20" e "usei 30 de uber". Só vale para o que se compra: em "pedi 50 pro meu
// pai", o dinheiro entrou.
const WENT_TO = new RegExp(`^${WENT}(?=\\p{L})`, 'iu');
const TOOK = new RegExp(`^(?:tomei|comi|bebi|peguei|pedi|chamei|usei|viajei\\s+de|fui\\s+de)\\s+(?=${AMOUNT}\\s+de\\s|\\d{1,2}\\s+\\p{L}+s\\s|\\p{L})(?!.*\\b(?:emprestad\\S+|reembolso|estorno|desconto|dinheiro)(?!\\p{L}))`, 'iu');

// Volta o que a pessoa fez (`verb`) e a frase com o nome do gasto (`said`). `isLoose` diz que, sem o valor, ela
// pode só estar contando do dia: "fui na escola" não é um gasto pela metade.
function readDeed(text) {
  const deed = DEEDS.find(({ pattern }) => pattern.test(text));

  if (deed) {
    return { said: text.replace(deed.pattern, `${deed.noun} `).trim(), verb: text.match(deed.pattern)[0] };
  }

  const [went] = text.match(WENT_TO) || [];
  const [verb] = went ? [went] : text.match(TOOK) || [];
  const said = verb ? text.slice(verb.length) : '';
  const category = detectarCategoria(said);

  return went || (verb && category !== 'Outros') ? { isLoose: !HABITS.has(category) && !(went && category === 'Saúde'), said, verb } : null;
}

module.exports = { readDeed };
