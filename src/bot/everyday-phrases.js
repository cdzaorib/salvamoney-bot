'use strict';

const { findBrand } = require('../bank/brands');
const { MONEY_TEXT, normalizedCommand, parsePositiveMoney, plainValue } = require('./finance-utils');
const { topicOf } = require('./help');
const { readAnswer } = require('./open-question');
const voice = require('./voice');

const MAX_LENGTH = 140;

// ─── CUMPRIMENTOS ─────────────────────────────────────────
const GAP = '[\\s,.!?;:]+';
const HELLO = '(?:o+i+e?|ol[áa]|opa|hey|hello|bom dia|boa (?:tarde|noite))';
const SMALL_TALK = '(?:(?:tudo|td) (?:bem|bom|certo|joia|jóia|tranquilo)(?: (?:por )?a[íi]| com (?:voc[êe]|vc))?|beleza|blz|como vai|como (?:voc[êe]|vc) (?:est[áa]|t[áa]))';
const NAME = '(?:salva ?money|bot|rob[ôo])';
const PLEASE = '(?:por favor|por gentileza|pfv|pfvr)';
const ONLY_GREETING = new RegExp(`^${HELLO}(?:${GAP}(?:${HELLO}|${SMALL_TALK}|${NAME}))*[\\s,.!?;:]*$`, 'iu');
// "Eai mano, blz? gastei 30 no mercado": o jeito de chamar fica de fora e o pedido continua.
const BUDDY = '(?:mano|mana|cara|galera|pessoal|chefe|parceir[oa]|par[çc]a|brother|bro|v[eé]i|mn)';
const HEY = `(?:e a[íi]|eai|iai|salve|fala(?=${GAP}${BUDDY}))`;
// "Tudo bem?" sozinho é um cumprimento. Sem a interrogação é um "ok", e fica como está.
const HOW_ARE_YOU = new RegExp(`^${SMALL_TALK}(?:${GAP}(?:${SMALL_TALK}|${NAME}|${BUDDY}))*\\s*\\?[\\s,.!?;:]*$`, 'iu');
const OPENING = new RegExp(`^(?:${HELLO}|${HEY}|${NAME}|${PLEASE})(?:${GAP}(?:${HELLO}|${SMALL_TALK}|${NAME}|${PLEASE}|${BUDDY}))*${GAP}(?=\\S)`, 'iu');
// "e aí, beleza?" fica para a conversa com a IA, quando ela está ligada.
const CASUAL_HELLO = new RegExp(`^(?:e a[ií]|eai|fala|salve|iai)(?:${GAP}(?:${SMALL_TALK}|${NAME}|galera|mano|meu amigo))*[\\s,.!?]*$`, 'iu');
// A risada e o emoji no fim da frase são da conversa, não do nome do gasto. "rs" fica: também é como se escreve "reais".
const LAUGHING = '(?:k{2,}|(?:ha){2,}h?|(?:he){2,}h?|(?:hue){2,}|(?:\\p{Extended_Pictographic}[\\uFE0F\\u200D]*)+)';
const ENDING = new RegExp(`(?:[\\s,.!?]+(?:${PLEASE}|pf|obrigad[oa]|obg|valeu|vlw|${LAUGHING}))+[\\s.!]*$`, 'iu');
// "Oi" também é a operadora: "oi fibra 100" é uma conta.
const OI_COMPANY = /^oi\s+(?:fibra|celular|internet|m[óo]vel|controle|telefone|tv|r?\$?\s?\d)/i;

function isGreeting(text) {
  const typed = String(text || '').trim();

  return ONLY_GREETING.test(typed) || HOW_ARE_YOU.test(typed);
}

// Tira o cumprimento e o "por favor" em volta do pedido: "bom dia! gastei 30 no mercado".
function withoutCourtesy(text) {
  const typed = String(text || '').trim();

  if (isGreeting(typed) || CASUAL_HELLO.test(typed) || THANKS.test(normalizedCommand(typed))) {
    return typed;
  }

  const opened = OI_COMPANY.test(typed) ? typed : typed.replace(OPENING, '');

  return opened.replace(ENDING, '') || typed;
}

// ─── LINGUAGEM DO DIA A DIA ───────────────────────────────
const SLANG = {
  dnv: 'de novo', hj: 'hoje', msm: 'mesmo', mt: 'muito', mto: 'muito', nn: 'nao', oq: 'o que', oque: 'o que', pq: 'por que', pra: 'para',
  pras: 'para as', pro: 'para o', pros: 'para os', q: 'que', qnt: 'quanto', qnto: 'quanto', qt: 'quanto', qto: 'quanto', ta: 'esta', tamo: 'estamos',
  tao: 'estao', tb: 'tambem', tbm: 'tambem', td: 'tudo', to: 'estou', tou: 'estou', vc: 'voce', vcs: 'voces',
};
const FILLERS = new Set(['ai', 'ainda', 'cara', 'entao', 'eu', 'hein', 'ja', 'mano', 'mesmo', 'ne', 'realmente', 'tipo']);
const LEAD_IN = new RegExp(`^(?:${[
  'sera que',
  'me (?:diz|diga|fala|fale|mostra|mostre|conta|conte|informa|manda|mande|da|de|faz|faca|passa|passe)(?: (?:para mim|uma?|o|a|os|as))?',
  '(?:queria|quero|gostaria de|preciso) (?:saber|ver|entender|consultar)(?: (?:o|a|os|as|se))?',
  '(?:voce )?(?:sabe|pode|consegue)(?: me)? (?:dizer|falar|mostrar|informar|calcular)(?: (?:o|a|os|as|se))?',
  '(?:tem )?como (?:faco|fazer)? ?para (?:saber|ver)(?: (?:o|a|os|as|se))?',
  'mostrar?', 'ver',
].join('|')}) `);

// A mesma frase sem gíria nem palavras que não mudam o pedido. Serve só para reconhecer
// a pergunta: valores e nomes continuam vindo do texto original.
function plainWords(text) {
  let plain = normalizedCommand(text).replace(/[;:"]+|,(?!\d)/g, ' ').split(/\s+/)
    .map((word) => SLANG[word] || word).filter((word) => !FILLERS.has(word)).join(' ');

  while (LEAD_IN.test(plain)) {
    plain = plain.replace(LEAD_IN, '');
  }

  return plain;
}

// ─── PERGUNTAS E O COMANDO QUE RESPONDE CADA UMA ──────────
const SAVE = '(?:guardar|guardando|economizar|economizando|poupar|poupando|juntar|juntando)';
const KEEP = '(?:guardar|poupar|juntar)';
const SPENDING = '(?:gastos?|despesas?|custos?)';
const MONTH = '(?: (?:(?:n?ess|n?est)e mes|(?:do|por|no|todo|cada) mes|ate agora|hoje|agora|(?:n?ess|n?est)a semana))?';
const TAIL = '(?: .{1,35})?';
// "O Carlos me deve", "a Bia e o Carlos ainda me devem".
const OWES_ME = '(?:(?:o|a) )?[a-z]{2,20}(?: e (?:(?:o|a) )?[a-z]{2,20}){0,3}(?: ainda)? (?:me deve|me devem|esta me devendo|estao me devendo)(?: ainda)?';
const OWES_ME_ALONE = new RegExp(`^${OWES_ME}$`);
const REPEATED = '(?:repetid[ao]s?|duplicad[ao]s?|em dobro|em duplicidade|duplicidade|duas vezes|2 ?x|2 vezes|de novo)';
const BILL_VERB = '(?:vence|vencem|vencer|vencendo|vencid[ao]s?|vai vencer|vao vencer|falta pagar|faltam pagar|tenho (?:para|que|de) pagar|preciso pagar|devo pagar|para pagar|a pagar|em aberto|pendentes?|atrasad[ao]s?)';

const WHEN = '(?: (?:hoje|amanha|agora|(?:n?ess|n?est)[ea] (?:fim de semana|fds|semana|mes)|n?o (?:fim de semana|fds|sabado|domingo)|(?:n?ess|n?est)e (?:sabado|domingo)|por (?:dia|semana)|ate (?:sexta|sabado|domingo)))?';
const UNTIL_PAYDAY = '(?:(?:fim|final) d[eo] mes|(?:proximo )?(?:salario|pagamento)|dia \\d{1,2})';

const PHRASES = [
  ['minha média de gastos', [
    `quanto (?:gasto|costumo gastar|estou gastando)(?: em media)? (?:por|ao|todo|cada) mes(?: em media)?|quanto gasto em media`,
    '(?:qual(?: e)?(?: a)? )?(?:minha )?media (?:de gastos?|dos (?:meus )?gastos|mensal|por mes)(?: por mes| mensal)?',
    'quanto (?:me )?(?:sobra|resta|costuma sobrar)(?: em media)? (?:por|todo|ao|cada) mes(?: em media)?',
    '(?:qual(?: e)?(?: o)? )?(?:meu )?(?:custo de vida|custo mensal|gasto (?:medio|mensal))(?: por mes| mensal)?',
  ]],
  ['montar orçamento', [
    '(?:(?:me )?(?:ajuda|ajude|ajudar)(?: a)? |(?:quero|queria|preciso|vamos|como) (?:de )?|(?:voce )?(?:pode|consegue) )?(?:montar?|monta|fazer?|faz|faca|criar?|cria|planejar|planeja|organizar|definir)(?: para mim)? (?:um |o |meu |o meu )?(?:orcamento|planejamento)(?: mensal| do mes| pessoal| financeiro| familiar| para mim| de casa)*',
    '(?:qual(?: e| seria)?(?: o)? |quero (?:o |um )?)?(?:meu |um )?orcamento(?: (?:ideal|recomendado|sugerido|para mim|para o meu salario))?',
  ]],
  ['maior gasto do mês', [`(?:qual|quais|onde)(?: foi| foram| e| sao| esta| estao)?(?: o| os)?(?: meus?)? maior(?:es)? (?:gastos?|compras?|despesas?)${MONTH}(?: do mes)?`]],
  ['minha reserva de emergência', [
    '(?:minha )?reserva',
    `(?:quanto|que valor|qual valor)(?: dinheiro)?(?: (?:devo|deveria|preciso|tenho que|e bom|e ideal|seria bom))?(?: ter| guardar| juntar| deixar)?(?: guardad[oa])? (?:para|na|de|em|como)(?: uma?| a| minha)? (?:emergencias?|imprevistos?|reserva(?: de emergencia)?|fundo de emergencia)`,
    '(?:quero|queria|preciso|vou|como)(?: posso| faco para)? (?:guardar|juntar|poupar|montar|criar|fazer|comecar|ter)(?: dinheiro)?(?: para)?(?: uma?| a| minha)? (?:emergencias?|imprevistos?|reserva(?: de emergencia)?|fundo de emergencia)',
    '(?:de )?quanto (?:e|deve ser|tem que ser|precisa ser|falta para)(?: a)? (?:minha )?reserva(?: de emergencia)?(?: ideal)?',
    '(?:qual(?: e)?(?: o)? )?(?:tamanho|valor)(?: ideal)? da (?:minha )?reserva(?: de emergencia)?',
  ]],
  ['taxa selic hoje', [
    '(?:(?:qual|quanto|como)(?: e| esta| ficou)?(?: a| o)? ?)?(?:valor d[ao] |taxa d[ao] )?(?:taxa )?(?:selic|cdi)(?: (?:hoje|agora|atual|atualmente|do dia|de hoje|esta em quanto))',
    '(?:qual|quanto|como)(?: e| esta| ficou)(?: a| o)? ?(?:valor d[ao] )?(?:taxa )?(?:selic|cdi|taxa (?:basica )?de juros|taxa de juros do brasil)(?: (?:hoje|agora|atual|atualmente))?',
    '(?:qual|quanto)(?: a| o)? (?:valor d[ao] )(?:taxa )?(?:selic|cdi)',
  ]],
  ['minha fatura', [
    '(?:quando|que dia|qual dia)(?: e que)? (?:vence|fecha|e o vencimento d[ae]|tenho que pagar|cai)(?: a| o)?(?: minha| meu)? (?:fatura|cartao)(?: d[eo] .{2,20})?',
    `(?:quanto|qual|como)(?: e| esta| ficou| deu| vai dar| vai ficar| veio| vem| falta| tenho que| preciso| vou| devo)?(?: para)?(?: pagar)?(?: o valor)?(?: d?[aeo]| na)?(?: minha)? fatura${TAIL}`,
    `(?:o )?(?:valor|total) da (?:minha )?fatura${TAIL}`,
    `(?:quanto|o que) (?:gastei|tem|estou gastando|esta)(?: d?[ao])? ?n?o cartao(?: de credito)?${MONTH}`,
    '(?:a |minha )?fatura (?:do |da |de )?(?!.*(?:fech|venc|pag|zer))[a-z ]{2,20}',
    '(?:quero|posso|consigo|vou|preciso|da para) (?:ver e )?pagar (?:a |minha )*fatura(?: toda| do cartao)?',
  ]],
  ['contas a pagar', [
    '(?:contas|(?:meus )?boletos)',
    `(?:quais|que|quantas|tem|tenho|existe|ha)(?: sao)?(?: as| minhas| alguma| algum)? (?:contas?|boletos?)(?: que)? ?(?:estao |esta |vao |vai )?${BILL_VERB}${TAIL}`,
    `(?:quais|que) (?:contas|boletos) (?:tenho|faltam?)${TAIL}`,
    `(?:o que|quanto)(?: e que)?(?: esta| de conta)? ?${BILL_VERB}(?! .*fatura)${TAIL}`,
    '(?:quanto|o que) tenho de (?:contas?|boletos?) (?:para|a) pagar',
    `(?:ainda )?(?:tenho que|preciso|falta|tem) pagar (?:o que|que contas?|quais contas|alguma (?:coisa|conta)|mais alguma (?:coisa|conta)|algum boleto)(?: (?:ate|antes) .{2,20})?${TAIL}`,
    `minhas contas(?: ${BILL_VERB}| do mes| deste mes| desse mes)?`,
    'contas do mes',
    '(?:quando|que dia|qual dia)(?: e que)? (?:vence|vencem|tenho que pagar)(?: a| o| as| os)?(?: minhas?| meus?)? (?!.*(?:fatura|cartao)).{2,25}',
    '(?:paguei|esta|estao)(?: ja)? (?:tudo|todas as contas|todos os boletos|as contas|tudo pago|as contas pagas)(?: d[eo]s?t?e? mes| em dia)?',
    '(?:falta|faltou|esqueci)(?: de)? (?:pagar )?(?:alguma conta|algum boleto|alguma coisa para pagar)(?: d[eo]s?t?e? mes)?',
  ]],
  ['listar fixos', ['(?:quais|que|quanto)(?: sao| dao| somam| e)?(?: os| as)?(?: meus| minhas)? (?:gastos?|contas?|despesas?|custos?) fix[oa]s?(?: tenho| cadastrad[oa]s?)?(?: por mes)?|(?:ver |mostrar )?(?:os )?meus fixos|(?:meus|minhas) (?:gastos|contas|despesas|custos) fix[oa]s']],
  ['revisar duplicadas', [
    `(?:acho que )?(?:estou|fui|foi|me|cobraram|paguei|pagaram|pagando)\\b(?!.*\\d{2}).{0,35}\\b${REPEATED}${TAIL}`,
    `(?:tem|ha|existe|verifi\\w+|confer\\w+|chec\\w+|procur\\w+|ve|veja|olh\\w+|busc\\w+|ach\\w+|encontr\\w+)(?: se)?\\b.{0,40}\\b(?:errad[ao]s?|estranh[ao]s?|${REPEATED}|duplicatas?)${TAIL}`,
    `(?:duplicatas?|duplicidades?|duplicad[oa]s?|${SPENDING} ${REPEATED})`,
    '(?:quais|que|quantos|tem|tenho|ha)(?: sao)?(?: os| algum| alguns)? (?:lancamentos?|gastos?|transac(?:ao|oes)|movimentac(?:ao|oes)|itens)(?: que)? (?:preciso|devo|tenho que|falta|faltam|para|a)(?: de)? (?:revisar|conferir|checar)(?:\\?? .{1,60})?',
  ]],
  ['raio-x', [
    `como (?:esta|estao|anda|andam|vao|foram|ficaram)(?: indo)? (?:os )?(?:meus )?gastos${MONTH}(?: e (?:o que|onde|com o que|qual) .{1,60})?`,
    '(?:o que|qual gasto|qual categoria|onde)(?: e que)? mais (?:pesa|pesou|esta pesando)(?: n?o)?(?: meu)?(?: orcamento| bolso| mes)?',
  ]],
  ['minhas assinaturas', [
    `(?:quais|que|quantas)(?: sao)?(?: as)?(?: minhas)? (?:assinaturas|mensalidades)${TAIL}`,
    '(?:o que|quais contas|que contas) (?:pago|vem|se repetem?|repetem?|e cobrado|cobram) (?:de mim )?todo mes',
    `(?:alguma|qual|que|quais) (?:assinaturas?|mensalidades?|contas?) (?:aumentou|aumentaram|subiu|subiram|ficou mais cara)${TAIL}`,
    `(?:estou pagando|tem|tenho) (?:alguma )?(?:assinatura|mensalidade) (?:que nao uso|esquecida|sem usar)${TAIL}`,
    'quanto (?:da|dao|gasto|pago|custam|somam|vai|e|sao)(?: com| de| em| nas)?(?: as)?(?: minhas)? (?:assinaturas|mensalidades|streamings?)(?: (?:por|no|ao|em um|todo) (?:ano|mes))?',
  ]],
  ['quanto já guardei?', [
    'economias|(?:minha )?poupanca',
    `(?:estou|estamos)(?: indo bem| conseguindo)? ${SAVE} (?:bem|pouco|muito|direito|certo|o suficiente|o bastante|o ideal|dinheiro)${MONTH}`,
    `quanto (?:(?:estou|consegui|tenho) (?:${SAVE}|guardad[oa]|juntad[oa]|poupad[oa])|(?:guardo|junto|poupo|economizo))(?: de dinheiro| ao todo| no total)?${MONTH}`,
    'como (?:esta|estao|anda|andam|vai|vao) (?:a |as )?(?:minhas? )?(?:economias?|poupanca|reserva)',
  ]],
  ['minha meta', ['quanto (?:falta|resta)(?: para)?(?: bater| chegar(?: n?a)?| completar| fechar| atingir)?(?: a)? (?:minha )?meta(?: d[eo]ste mes| do mes| d[eo]sse mes)?', '(?:bati|estou batendo|vou bater|consegui bater|falta muito para(?: bater)?)(?: a)? (?:minha )?meta(?: d[eo]ste mes| do mes| d[eo]sse mes)?',
    '(?:ja )?(?:atingi|cumpri|alcancei|estou (?:perto|longe) da)(?: a)? (?:minha )?meta(?: do mes)?|(?:a )?minha meta (?:esta |foi |vai )?(?:boa|bem|batida|atingida|cumprida|alcancada|no caminho)',
    '(?:qual (?:e )?)?(?:a )?(?:minha )?meta(?: do mes| d[eo]ste mes| atual| mensal)?']],
  ['quanto devo guardar?', [
    'guardar|economizar|poupar|economia',
    `(?:quanto|que valor|qual valor)(?: dinheiro)? (?:devo|deveria|devia|preciso|tenho que|posso|consigo|poderia|da para|seria bom|e bom|e ideal|e o ideal|e legal|e recomendado)(?: esta| estar)? ${SAVE}(?: (?:por|todo|ao|cada|nesse|neste|esse|este|no|do|desse|deste|com|de)\\b.{0,30})?`,
    `quanto d[eo](?: meu)? (?:salario|dinheiro|que ganho) (?:devo|deveria|posso|preciso|e bom) ${SAVE}${TAIL}`,
    `como (?:faco para |fazer para |consigo |posso |comeco a |comecar a )?${KEEP}(?: (?:dinheiro|grana|mais|mais dinheiro|algum dinheiro))?${MONTH}`,
    `(?:me )?(?:ajuda|ajude|ajudar|ensina|ensine) a (?:comecar a )?${KEEP}(?: mais)?(?: dinheiro| grana)?${MONTH}`,
    `(?:quero|queria|preciso|vou) (?:aprender a |conseguir |comecar a |tentar )?${KEEP}(?: mais)?(?: dinheiro| grana)?(?: para (?:o )?(?:futuro|meu futuro|amanha|depois|velhice|aposentadoria))?${MONTH}`,
    `(?:preciso|queria|vou|tenho que) (?:aprender a |conseguir |comecar a |tentar )?economizar(?: mais)?(?: dinheiro| grana)?${MONTH}`,
    '(?:o que|como)(?: devo| posso)? (?:faco|fazer|uso|usar|gasto|gastar|gerencio|administro|administrar)(?: melhor)?(?: com)?(?: o)? meu (?:salario|dinheiro)(?: todo mes| melhor)?',
    '(?:(?:me )?(?:ajuda|ajude)(?: a)? |como (?:devo |posso )?|quero |pode )?(?:divid\\w+|separ\\w+|organiz\\w+|distribu\\w+|reparti\\w*)(?: o)? meu (?:salario|dinheiro|pagamento)(?: para mim| do mes| direito| melhor)?',
  ]],
  ['onde posso economizar?', [
    `(?:nao|nunca) (?:consigo|estou conseguindo|sei|da para) ${SAVE}(?: (?:dinheiro|nada|grana|direito))?${MONTH}`,
    `(?:nao|nunca) (?:me )?(?:sobra|esta sobrando) (?:nada|dinheiro|grana|um real)${TAIL}`,
    `(?:o )?(?:meu )?(?:dinheiro|salario) (?:acaba|some|voa|nao (?:da|dura|rende|esta dando|sobra)|nunca (?:da|dura|sobra))${TAIL}`,
    `(?:como|onde|em que|no que)(?: que)?(?: posso| consigo| devo| faco para| fazer para| da para)? (?:gastar menos|economizar(?: mais)?|cortar(?: (?:os |meus )?${SPENDING})?|(?:reduzir|diminuir|controlar) (?:os |meus )?${SPENDING}|parar de gastar(?: tanto)?)${MONTH}`,
    `(?:me )?(?:ajuda|ajudar)(?: a)? (?:economizar(?: mais| dinheiro)?|gastar menos|(?:cortar|controlar|reduzir|diminuir) (?:os |meus )?${SPENDING}|sair do vermelho)${MONTH}`,
    '(?:estou|fiquei|entrei|vivo) no vermelho|(?:como|quero|preciso)(?: posso| faco para)? sair do vermelho',
    `(?:preciso|quero|queria|tenho que|vou|devo) (?:aprender a |conseguir |comecar a |tentar )?(?:gastar menos|parar de gastar(?: tanto| dinheiro)?|(?:cortar|controlar|reduzir|diminuir)(?: melhor)? (?:os |meus )?${SPENDING}|me controlar(?: mais)?)${MONTH}`,
    `(?:estou gastando|gastei|gasto|ando gastando) (?:muito|demais|mais do que devia)${MONTH}`,
    '(?:alguma |uma )?dica(?:s)?(?: (?:de|para) (?:economia|economizar|guardar dinheiro))?',
  ]],
  ['resumo do mês', [
    'como (?:estou|esta|foi|vai|anda|fui)(?: indo)?(?: o| meu| o meu)?(?: (?:n?ess|n?est)e| no)? mes',
    `(?:como (?:estou|vou|ando)(?: indo| me saindo)?|(?:estou|fui|vou|ando) indo (?:bem|mal))${MONTH}`,
    '(?:estou|fui|vou|ando) (?:bem|mal) (?:(?:n?ess|n?est)e mes|(?:do|por|no|todo|cada) mes|ate agora|(?:n?ess|n?est)a semana)',
    '(?:gastei|estou gastando|gasto) (?:mais|menos)(?: d?o? ?que)?(?: n?o)? (?:mes passado|ultimo mes|mes anterior)(?: ou menos)?',
    'qual(?: e| foi)?(?: a)? categoria (?:que )?(?:mais )?(?:gasto|gastei|pesa|pesou)(?: mais)?',
    `(?:um )?resumo(?: d[eo]s[st]e| do| meu)? mes`,
    'o que (?:voce )?(?:acha|achou|esta achando|me diz) d[eo] meu mes|(?:como|o que)(?: voce)? (?:avalia|ve)(?: o)? meu mes',
    `(?:onde|no que|em que|com o que|para onde)(?: que)? (?:(?:foi|foi parar|vai|esta indo|esta)(?: todo)?(?: o)?(?: meu)? (?:dinheiro|salario)|(?:estou |ando )?(?:gastando|gasto|gastei)(?: mais| tanto| meu dinheiro)?|mais (?:gasto|gastei))${MONTH}`,
  ]],
  ['resumo da semana', ['(?:um )?resumo(?: d[ea]s[st]a| da| da minha) semana|(?:(?:meu |ver o )?(?:relatorio|resumo)) semanal']],
  ['plano da semana', ['(?:(?:me )?(?:faz|faca|monta|monte|cria|crie|quero|ver|fazer|montar) )?(?:um |o |meu |o meu )?(?:plano|planejamento) (?:da semana|d[ea]sta semana|d[ea]ssa semana|semanal|para (?:a |esta |essa )?semana)']],
  ['fechamento semanal', [
    '(?:(?:qual|como)(?: e| esta| anda| vai)? )?(?:a )?(?:minha )?(?:situacao|vida|saude) financeira',
    'como (?:esta|estao|vao|vai|anda|andam|estou)(?: de)?(?: as?| o)?(?: minhas?| meu)? (?:financas|contas|dinheiro|grana|bolso)',
    '(?:estou|ando|vou) (?:bem|ok|tranquil[oa]|folgad[oa])(?: de| com| n[ao]s?)(?: as?| os?)?(?: minhas?| meus?)? (?:financas|contas|dinheiro|grana|bolso)',
    'o que (?:e que )?(?:preciso|tenho que|tenho para|devo|precisa)(?: d[ae] minha)? (?:ver|olhar|fazer|resolver|revisar|atencao)(?: (?:n?ess|n?est)a semana| hoje| agora)?',
  ]],
  ['quanto posso gastar?', [
    '(?:como (?:esta|anda|vai|ficou) )?(?:o )?(?:meu )?orcamento(?: (?:ate|para)(?: o)? (?:(?:proximo )?(?:pagamento|salario)|dia \\d{1,2}|(?:fim|final) d[eo] mes)| (?:agora|hoje))|como (?:esta|anda|vai|ficou) (?:o )?(?:meu )?orcamento',
    '(?:(?:qual|quanto|como)(?: e| esta)?(?: o)? |ver (?:o )?|mostrar (?:o )?)?(?:meu )?saldo(?: (?:atual|hoje|de hoje|agora|disponivel|livre|(?:do|d?este|d?esse|no|neste|nesse) mes|(?:na|da)(?: minha)? conta|(?:no|do)(?: meu)? banco))*',
    'quanto(?: dinheiro)?(?: eu)? (?:tenho|tem|sobrou|resta)(?: de saldo| de dinheiro)? (?:na|em)(?: minha)? conta(?: (?:hoje|agora))?|quanto(?: dinheiro)?(?: eu)? (?:tenho|tem)(?: de saldo)? no (?:meu )?banco(?: (?:hoje|agora))?',
    `(?:o )?(?:meu )?(?:dinheiro|salario|grana|saldo) (?:vai|da|aguenta|dura)(?: dar| durar| aguentar| sobrar| chegar)?(?: (?:ate|para)(?: o)? ${UNTIL_PAYDAY})?`,
    `(?:vai|vou) (?:dar|conseguir|chegar)(?: para)?(?: chegar)? (?:(?:ate|para)(?: o)? ${UNTIL_PAYDAY}|(?:no|ao) (?:fim|final) d[eo] mes)`,
    '(?:(?:vou|vai dar para|vou conseguir) )?(?:fechar|terminar)(?: (?:o|esse|este) mes)? no (?:azul|vermelho)|(?:vou|vai dar para|vou conseguir) (?:fechar|terminar) (?:o|esse|este) mes(?: bem| mal)?|estou no azul|como vou (?:fechar|terminar) (?:o|esse|este) mes',
    '(?:quanto|quantos dias)(?: tempo)? faltam?(?: ate| para)(?: o)? (?:meu |proximo )*(?:salario|pagamento)|quantos dias faltam(?: ate| para)(?: eu)? receber',
    '(?:qual(?: e)?(?: a)? )?(?:minha )?(?:projecao|previsao)(?: (?:do|d[eo]ste|d[eo]sse|para (?:o|este|esse)) mes| de (?:gastos?|saldo)| do saldo)*|quanto vou gastar(?: ate o fim)?(?: d?[eo]?(?:ste|sse)?) mes',
    `(?:vai|esta) sobra(?:r|ndo)(?: (?:quanto|dinheiro|algum dinheiro|alguma coisa|algo|grana))?${TAIL}`,
    `quanto(?: dinheiro)? (?:vai |deve )?(?:me )?(?:sobra|sobrar|sobrando|resta|tenho(?: sobrando| disponivel| livre| para gastar| de sobra)?)${MONTH}`,
    `posso gastar (?:quanto|mais|hoje)${MONTH}`,
    `(?:eu )?(?:posso|da para|daria para|consigo) gastar(?: (?:dinheiro|alguma coisa|um pouco|mais um pouco))?${MONTH}`,
    `(?:quanto|o que) (?:posso|da para|consigo) gastar(?: com .{1,30}?)?(?:${MONTH}|${WHEN})`,
    `(?:posso|da para|consigo) (?:sair|viajar|comer fora|jantar fora|almocar fora|beber|curtir|ir (?:a|ao|no|na|para) .{2,20}?|pedir (?:um |uma )?(?:ifood|pizza|lanche|delivery|comida|hamburguer|acai))${WHEN}`,
  ]],
  ['quanto eu devo?', [
    '(?:quanto|o que)(?: e)?(?: que)?(?: eu)? (?:estou devendo|devo)(?: ao todo| no total| de divida| (?:para o|ao|no) (?:banco|cartao(?: de credito)?)| (?:do|de) (?:cartao|emprestimo|financiamento))?',
    'dividas?|(?:quais (?:sao )?)?(?:as )?minhas dividas|estou devendo(?: quanto| muito)?|tenho (?:alguma )?divida|ver dividas',
    'quanto (?:falta|preciso|resta)(?: para)? (?:quitar|pagar|acabar com|terminar de pagar)(?: o| as?)?(?: minhas?| meu| todas as)? ?(?:cartao|dividas?|emprestimo|financiamento|tudo)',
  ]],
  ['cobranças', [
    'quem (?:me deve|esta me devendo)|quanto (?:me devem|tenho (?:para|a) receber)|(?:para )?quem (?:estou devendo|devo)',
    // "O Carlos me deve algo?": a lista de cobranças responde, com o nome de cada pessoa.
    `(?:sera que )?${OWES_ME}(?: algo| alguma coisa| algum dinheiro| alguma grana| quanto)`,
    `(?:sera que|quanto(?: e que)?) ${OWES_ME}`,
  ]],
  ['como investir', [
    'investir',
    '(?:onde|aonde)(?: e que)? (?:guardo|deixo|coloco|invisto|aplico|devo deixar|devo guardar|posso deixar|posso guardar|e melhor deixar|e melhor guardar|guardar|deixar|colocar)(?: o| a)?(?: meu| minha)? (?:reserva|dinheiro|grana|economias?)(?: de emergencia)?(?: para render(?: mais)?)?',
    '(?:qual|onde)(?: e)?(?: o)? melhor (?:lugar|investimento|aplicacao)(?: para (?:guardar|deixar|investir|colocar|render)(?: meu| o)?(?: dinheiro)?)?',
    '(?:onde|o que)(?: e que)? (?:(?:o|meu) dinheiro )?rende mais(?: (?:do )?que (?:a )?poupanca)?',
    '(?:quero|queria|sonho em|como)(?: posso| faco para)? (?:ficar ric[oa]|(?:me )?aposentar(?: (?:cedo|bem|mais cedo))?|viver de renda|ter independencia financeira|enriquecer)',
    '(?:quero|como|queria)(?: posso| faco para)? (?:fazer (?:o )?(?:meu )?dinheiro (?:trabalhar|crescer|render)(?: para mim| mais)?)',
    '(?:me )?(?:ajuda|ajude|ensina|ensine) (?:a )?(?:investir|fazer meu dinheiro render)',
    'como (?:faco|fazer) (?:para )?(?:meu dinheiro render|render meu dinheiro|(?:meu )?dinheiro render)',
  ]],
  ['minhas parcelas', [
    `(?:quais|que|quantas|quanto)(?: sao)?(?: as)?(?: minhas)?(?: tenho)?(?: em| d?[eo]?)? ?parcelas?${TAIL}`,
    `quanto (?:falta|devo) (?:de |em |das )parcelas${TAIL}`,
  ]],
  ['minhas metas', ['como (?:esta|estao|vai|vao|anda|andam) (?:as )?(?:minhas?|nossas?) metas?(?: d[eo] casal)?|quais (?:sao )?(?:as )?(?:minhas|nossas) metas',
    '(?:como (?:esta|anda|vai) |qual (?:e )?)?(?:o )?(?:progresso|andamento) d(?:a|as|e) (?:(?:minhas?|nossas?) )?metas?']],
  ['minhas categorias', ['(?:quais|que) (?:sao )?(?:as )?(?:minhas )?categorias(?: (?:existem|tem|tenho|posso usar))?']],
  ['meus alertas', ['quanto (?:gastei|usei|falta|resta|tenho)(?: d?[eo]?)?(?: para)?(?: o)?(?: meu)? limites?(?: d[ae] .{2,20})?', '(?:quais (?:sao )?)?(?:os )?meus (?:limites|avisos)', '(?:passei|estourei|estou perto)(?: d?o)?(?: meu)? limite']],
  ['meu perfil financeiro', ['(?:ver )?(?:a |o )?(?:minha renda|meu salario)', '(?:quando|que dia|qual dia) (?:cai|entra|chega|recebo|vem|sai)(?: o)?(?: meu)?(?: proximo)? ?(?:salario|pagamento)?(?: d[eo]s?t?e? mes)?', '(?:qual|quanto)(?: e)?(?: o)?(?: meu| minha)? (?:salario|renda|ganho|recebo)(?: por mes)?|(?:que|qual) dia (?:recebo|cai meu salario)']],
  // Quem apaga precisa confirmar com uma frase exata: pedir não apaga nada.
  ['apagar meus dados', ['(?:(?:quero|queria|como|posso|pode) )?(?:apag|exclu|delet|encerr|cancel|remov)\\w+ (?:a |o )?(?:minha conta|meu cadastro)(?: (?:do|no|da|na) .{2,20})?']],
  ['minha tag', ['(?:esqueci|perdi|nao lembro)(?: d?a)?(?: minha)? (?:tag|senha|codigo)|qual(?: e)?(?: o)? meu codigo']],
  ['site', [
    '(?:tem|qual|existe|manda|onde (?:fica|esta|vejo))(?: e)?(?: o| um| algum)?(?: seu)? (?:site|app|aplicativo|link)(?: do site)?(?: para .{1,30}| do salvamoney| disso)?',
    '(?:ver|vejo|abrir|acessar)(?: (?:isso|tudo|meus gastos|meu painel|o painel|pelo site))?(?: n?o)? (?:computador|site|navegador|pc|notebook)',
    '(?:quero |posso |da para )?(?:ver |abrir |acessar )(?:isso |tudo |meus gastos |meu painel |o painel )?(?:n?o|em um|pelo) (?:computador|site|navegador|pc|notebook)',
    '(?:meu|o) painel (?:no|pelo) (?:computador|site|navegador|pc|notebook)',
  ]],
].map(([command, patterns]) => [command, patterns.map((pattern) => new RegExp(`^(?:${pattern})$`))]);

const LUMP = new RegExp(`^(?:tenho|sobrou|sobraram|recebi|ganhei|estou com|juntei|guardei)? ?(?:o que (?:faco|fazer) com )?(?:uns )?(${MONEY_TEXT})(?: reais)?(?: guardad[oa]s?| parad[oa]s?| aqui| sobrando)?(?: (?:e )?(?:onde|o que|como)(?: e que)?(?: (?:e melhor|devo|posso))? (?:coloc\\w+|invest\\w+|invisto|aplic\\w+|deix\\w+|guard\\w+|faco|fazer|faz)(?: com (?:isso|ele|esse dinheiro))?)?$`, 'i');
const LEFT_OVER = new RegExp(`^(?:me )?sobr(?:ou|aram)(?: para mim)? (?:uns )?(${MONEY_TEXT})(?: reais)?(?: (?:esse|este|nesse|neste|desse|do|da|no|na) .{1,20})?$`, 'i');
const ASKS_WHERE = /\b(?:onde|o que (?:faco|fazer)|como (?:invisto|aplico|investir))\b/;
const SPENT_ON = new RegExp(`^quanto (?:gasto|estou gastando|ando gastando|costumo gastar) (?:com|em|de|no|na) (.{2,30}?)${MONTH}$`);
const TOO_MUCH_ON = /^(?:estou |ando )?(?:gastando|gasto|gastei) (?:muito|demais|bastante) (?:com|em|no|na|de) (\D{2,30})$/;
const ALREADY_SPENT = /^quanto gastei(?: .{1,60})?$/;
const SUBSCRIPTIONS = /^(?:assinaturas?|mensalidades?|streamings?)$/;
// Já é o comando completo, às vezes com mais dados: "posso comprar 600 em 2x guardando 500?".
const PURCHASE_COMMAND = /^(?:simular compra|posso comprar) (?:r\$ ?)?\d/;
const PAID_FOR = /^quanto (?:pago|custa|e|esta|gasto|vem)(?: d?[ea]| no| na| o| com| em| por)?(?: minha| meu)? (.{2,25}?)(?: por mes| todo mes)?$/;
const PRICE_UP = /^(?:minha |meu |o |a )?(.{2,25}?) (?:aumentou|subiu|ficou mais car[ao])(?: de preco)?$/;
const WANTS = '(?:posso|consigo|devo|vou|vamos|da para|daria para|vale(?: mais)? a pena|compensa|(?:e )?melhor|cabe|quero|queria|gostaria de|pretendo|penso em|pensando em|estou pensando em|estou querendo|se)';
const INSTALLMENTS = new RegExp(`^(?:e )?(?:${WANTS}\\b.*\\b(?:comprar|parcelar|pagar|financiar|pegar|fazer)\\b|cabe\\b)`);
// Em "iphone 15 de 5000 em 10x", o preço é o número que vem logo antes das vezes.
const TOTALS_FIRST = ['', '\\b.*?'].map((between) => new RegExp(`(?<![\\d.,])(${MONEY_TEXT})(?: reais)?${between} (?:em|de|por) (\\d{1,2}) ?(?:x|vezes|parcelas)\\b`, 'i'));
const EACH_FIRST = new RegExp(`(?<![\\d.,])(\\d{1,2}) ?(?:x|vezes|parcelas) de (${MONEY_TEXT})`, 'i');
// "Simular 1200 em 6x" e "simular tv de 1200 em 6x".
const SIMULATES = /^(?:simul(?:ar?|e)|faz(?:er)? (?:um|uma) simulacao de) (?!compra (?:r\$ ?)?\d)/;
const AT_ONCE = new RegExp(`,? ?(?:\\b(?:ou|e) )?(?:(${MONEY_TEXT})(?: reais)? (?:a vista|de uma vez)|(?:a vista|de uma vez)(?: (?:por|sai|fica|e|custa|de|sao))*(?: r\\$)? ?(${MONEY_TEXT}))(?: reais)?(?: (?:ou|e)\\b)?`, 'i');

// "Quem ganha 3000 deve guardar quanto?" e "quanto é bom guardar ganhando 3000?".
const EARNS = `(?:(?:ganh(?:o|a|am|ando|ar|asse)|receb(?:o|e|em|endo|er|esse))(?: (?:um )?(?:salario|renda) de)?|(?:com|tenho|tem) (?:um |uma )?(?:salario|renda) de)(?: uns| umas)? (${MONEY_TEXT})(?: reais)?(?: (?:por|ao|todo) mes)?`;
const SAVE_EARNING = [
  new RegExp(`^quanto .{0,40}?\\b${SAVE}(?: .{0,12}?)? (?:se |quando |para quem |quem )?(?:${EARNS}|com (${MONEY_TEXT})(?: reais)?)$`, 'i'),
  new RegExp(`^(?:se |quem |para quem |uma pessoa que |alguem que )?${EARNS},? .{0,20}?\\bquanto\\b.{0,30}?\\b${SAVE}.{0,12}$`, 'i'),
  new RegExp(`^(?:se |quem |para quem |uma pessoa que |alguem que )?${EARNS},? .{0,20}?\\b${SAVE} quanto(?: por mes)?$`, 'i'),
];
// "Quero um limite de 500 para mercado", "me avisa se eu gastar mais de 200 em ifood" e "teto de 300 com
// lazer" criam o mesmo aviso.
const PER_MONTH = '(?: (?:por|no|ao) mes)?';
const LIMIT_ORDER = [
  '(?:quero|coloc\\w+|bot\\w+|cri\\w+|defin\\w+|poe|faz\\w*|ter|estabelec\\w+) (?:um )?(?:limite|teto)(?: maximo)?(?: de)?',
  'me avis\\w+ (?:se|quando|caso|assim que)(?: passar| gastar| ultrapassar| passar de)?(?: mais)?(?: d[eo]| que| dos| do)?(?: que)?',
  'nao (?:quero|posso) gastar mais (?:de|que)', '(?:(?:no )?maximo|teto(?: maximo)?)(?: de)?',
].join('|');
const LIMIT = new RegExp(`^(?:${LIMIT_ORDER}) (${MONEY_TEXT})(?: reais)?${PER_MONTH}(?: (?:para|com|em|n[oa]|de) (?:o |a )?(.{2,30}?))?${PER_MONTH}$`, 'i');
// Aqui o limite vem com o lugar: "quero gastar no máximo 400 com lazer", "teto para o uber 100", "lazer no máximo 300".
const LIMIT_ON = new RegExp(`^(?:(?:quero|pretendo|vou|so quero|so vou) )?gastar (?:so )?(?:no maximo|ate) (?<limit>${MONEY_TEXT})(?: reais)?${PER_MONTH} (?:com|em|n[oa]) (?:o |a )?(?<on>.{2,30}?)${PER_MONTH}$`, 'i');
const LIMIT_AFTER = [
  new RegExp(`^teto(?: maximo)?(?: (?:para|com|em|n[oa]|d[eoa]))?(?: [oa]s?)? (?<on>\\D{2,30}?)(?: de)? (?<limit>${MONEY_TEXT})(?: reais)?${PER_MONTH}$`, 'i'),
  new RegExp(`^(?:me segur\\w+ )?(?:(?:com|em|n[oa]s?|para) )?(?:[oa]s? )?(?<on>\\D{2,30}?) (?:no )?maximo(?: de)? (?<limit>${MONEY_TEXT})(?: reais)?${PER_MONTH}$`, 'i'),
];
// "Paguei no máximo 50" e "posso gastar no máximo 300?" não criam limite.
const NOT_A_LIMIT = /\b(?:gast\w+|pag\w+|compr\w+|cust\w+|posso|quanto|guard\w+|junt\w+|ganh\w+|receb\w+|tenho|invest\w+)\b/;
const SPEND_UP_TO = new RegExp(`^(?:posso|da para|consigo) gastar (?:so |no maximo |ate |uns |mais )+(${MONEY_TEXT})(?: reais)?${WHEN}$`, 'i');
const WHOLE_MONTH = /^(?:mes|total|tudo|geral|(?:todos os )?(?:meus )?gastos)$/;

// "dá pra comprar um celular de 1500 em 10x?" pergunta se cabe; ainda não é uma compra.
function installmentQuestion(plain) {
  if (!(INSTALLMENTS.test(plain) || SIMULATES.test(plain)) || PURCHASE_COMMAND.test(plain) || /\b(?:faturas?|dividas?|emprestimos?)\b/.test(plain)) {
    return null;
  }

  const atOnce = plain.match(AT_ONCE);
  const cash = atOnce && parsePositiveMoney(atOnce[1] || atOnce[2]);
  const text = atOnce ? plain.replace(atOnce[0], ' ') : plain;
  const each = text.match(EACH_FIRST);
  const total = !each && TOTALS_FIRST.map((pattern) => text.match(pattern)).find(Boolean);
  const count = Number(each ? each[1] : total?.[2]);
  const value = each ? parsePositiveMoney(each[2]) * count : total && parsePositiveMoney(total[1]);
  const later = /\b(?:mes que vem|proximo mes)\b/.test(text) ? ' mês que vem' : '';

  return value && count >= 1 && count <= 99
    ? `simular compra ${plainValue(value)} em ${count}x${later}${cash ? ` ou à vista ${plainValue(cash)}` : ''}`
    : null;
}

function limitIn(plain) {
  const [, spoken, spokenOn] = plain.match(LIMIT) || [];
  const named = spoken ? null : plain.match(LIMIT_ON) || (NOT_A_LIMIT.test(plain) ? null : LIMIT_AFTER.map((pattern) => plain.match(pattern)).find(Boolean));
  const limit = spoken || named?.groups.limit;
  const on = spokenOn || named?.groups.on;

  return limit ? `me avise quando eu gastar mais de ${limit} ${!on || WHOLE_MONTH.test(on) ? 'no mês' : `com ${on}`}` : null;
}

function questionWithData(plain) {
  const lump = ASKS_WHERE.test(plain) && plain.match(LUMP);

  const [, amount] = lump || plain.match(LEFT_OVER) || [];

  if (amount) {
    return `tenho ${amount} para investir`;
  }

  const limit = limitIn(plain);

  if (limit) {
    return limit;
  }

  const [, upTo] = plain.match(SPEND_UP_TO) || [];

  if (upTo) {
    return `posso gastar ${upTo}?`;
  }

  const [, tooMuchOn] = plain.match(TOO_MUCH_ON) || [];

  if (tooMuchOn) {
    return `estou gastando muito com ${tooMuchOn}?`;
  }

  const [, paidFor] = plain.match(PAID_FOR) || plain.match(PRICE_UP) || [];
  const [, spentOn] = plain.match(SPENT_ON) || [];
  const isSubscription = (name) => Boolean(name) && (SUBSCRIPTIONS.test(name) || Boolean(findBrand(name)?.assinatura));

  if (isSubscription(paidFor) || isSubscription(spentOn)) {
    return 'minhas assinaturas';
  }

  return spentOn ? `quanto gastei com ${spentOn} esse mês?` : installmentQuestion(plain);
}

// "Fiz um pix de 50 pro João" conta o mesmo que "transferi 50 pro João", que os outros serviços entendem.
const BY_TRANSFER = new RegExp(`^((?:(?:eu|hoje|ontem|j[aá]) )*)(?:fiz|mandei|enviei) (?:uma? )?(?:pix|ted|doc|transfer[eê]ncia|dep[oó]sito) (?:de |no valor de )?(${MONEY_TEXT})(?: reais)? (?=(?:para|pr[ao]|n[oa]) )`, 'iu');
const SET_ASIDE = new RegExp(`^(?:coloquei|botei|deixei) (?:uns )?(${MONEY_TEXT})(?: reais)? de lado$`, 'i');

// O comando que responde uma pergunta feita do jeito que a pessoa fala, ou null.
function everydayCommand(text) {
  const typed = String(text || '').trim();

  if (!typed || typed.length > MAX_LENGTH || typed.includes('\n')) {
    return null;
  }

  if (isGreeting(typed)) {
    return 'oi';
  }

  if (BY_TRANSFER.test(typed)) {
    return typed.replace(BY_TRANSFER, '$1transferi $2 ');
  }

  const plain = plainWords(typed);
  const topic = topicOf(plain);

  if (topic) {
    return topic;
  }

  // Com a interrogação, "a Bia me deve?" é pergunta. Sem ela, é o começo de uma cobrança.
  if (/\?\s*$/.test(typed) && OWES_ME_ALONE.test(plain)) {
    return 'cobranças';
  }

  const [, aside] = plain.match(SET_ASIDE) || [];

  if (aside) {
    return `guardei ${aside}`;
  }

  const earning = SAVE_EARNING.map((pattern) => plain.match(pattern)).find(Boolean);

  if (earning) {
    return `quanto devo guardar ganhando ${earning[1] || earning[2]}?`;
  }

  const [command] = PHRASES.find(([, patterns]) => patterns.some((pattern) => pattern.test(plain))) || [];

  if (command) {
    return command;
  }

  // "quanto já gastei com mercado?": sem o "já", o comando que existe entende.
  return ALREADY_SPENT.test(plain) && plain !== normalizedCommand(typed) ? plain : questionWithData(plain);
}

// ─── CONVERSA SEM PEDIDO ──────────────────────────────────
const THANKS = /^(?:(?:muito |mt |mto )?(?:obrigad[oa]|obg|brigad[oa]|agradecid[oa]|valeu|vlw|tmj|gratidao)|(?:show|top|perfeito|otimo|excelente|legal|massa|maravilha|sensacional|amei|adorei|incrivel)(?: demais)?)(?: .{1,20})?$/;
const LAUGH = /^(?:(?:k{2,}|(?:ha|he|rs|hue){2,}h?|rs)[ !]*)+$/;
const FINE = /^(?:ok|okay|blz|beleza|certo|entendi|combinado|ta bom|ta certo|esta bem|tudo bem|tudo certo|pode ser|fechou|joia|tranquilo|bom|bem)$/;

const LEAVE = /^(?:(?:ah |entao )?(?:deix[ae]|esque(?:ce|ca|cer))(?: (?:isso|tudo|quieto|(?:pra|para) la))?)$/;
// "Você é um robô?", "qual é o seu nome?": a resposta diz o que o bot é, sem se passar por gente.
const WHO_ARE_YOU = new RegExp(`^(?:${[
  '(?:voce|isso|aqui|tu) (?:e|eh|seria)(?: (?:um|uma|o|a))? (?:robo|bot|maquina|pessoa|humano|humana|gente|ia|inteligencia artificial|atendente|programa|chatbot)(?: de verdade| real| mesmo)?',
  '(?:estou|eu estou) (?:falando|conversando) com(?: (?:um|uma))? (?:robo|bot|maquina|pessoa|humano|humana|gente|ia|inteligencia artificial|atendente)(?: de verdade| real| mesmo)?',
  'e(?: (?:um|uma))? (?:robo|bot|maquina|pessoa|humano|ia|inteligencia artificial)(?: de verdade| mesmo)?',
  '(?:tem|existe) (?:alguem|uma pessoa|gente|um humano|um atendente)(?: de verdade| real)?(?: ai| aqui| respondendo| do outro lado)*',
  '(?:qual|como)(?: e)?(?: o)? (?:seu|teu) nome|como (?:voce|tu) (?:se chama|chama)|como (?:eu )?(?:te|lhe) chamo|como (?:devo|posso) te chamar',
].join('|')})$`);
const IM_FINE = /^(?:(?:estou|por aqui|aqui|comigo) )?(?:tudo |esta tudo )?(?:bem|bom|otimo|certo|tranquilo|joia|de boa|na paz|beleza|em paz)(?: (?:tambem|sim|gracas a deus|por aqui|demais))*(?: e (?:voce|tu|ai|contigo|com voce|por ai))?$/;
const ASKS_BACK = / e (?:voce|tu|ai|contigo|com voce|por ai)$/;
const MOOD_VERB = '(?:estou|ando|acordei|fiquei)';
const MOOD_MUCH = '(?:(?:muito|bem|super|meio|bastante|tao|mega) )?';
const MOOD_WHEN = '(?: (?:hoje|agora|demais|ultimamente|(?:n?ess|n?est)a semana|(?:n?ess|n?est)es dias))?';
const GOOD_MOOD = new RegExp(`^${MOOD_VERB} ${MOOD_MUCH}(?:feliz|animad[oa]|content[ea]|bem|otim[oa]|de boa|tranquil[oa]|empolgad[oa]|orgulhos[oa]|aliviad[oa])${MOOD_WHEN}$`);
const BAD_MOOD = new RegExp(`^${MOOD_VERB} ${MOOD_MUCH}(?:triste|cansad[oa]|mal|chatead[oa]|estressad[oa]|ansios[oa]|preocupad[oa]|desanimad[oa]|para baixo|exaust[oa]|frustrad[oa]|sem animo)${MOOD_WHEN}$`);

// Não pede nada, então não precisa de conta nem de IA.
function thanksReply(text) {
  const command = normalizedCommand(text);

  if (THANKS.test(command)) {
    return voice.thanks();
  }

  return LAUGH.test(command) ? voice.laugh() : null;
}

// "Você é um robô?", "qual é o seu nome?"
function asksWhoIAm(text) {
  return WHO_ARE_YOU.test(plainWords(text));
}

// Última tentativa antes do "não entendi". Um "sim" pode ser resposta à IA, então ela vem antes.
function smallTalkReply(text, { name = '' } = {}) {
  const command = normalizedCommand(text);

  if (LEAVE.test(command)) {
    return 'Tudo bem! 👍 Para voltar atrás no que você acabou de anotar, envie *desfazer*.';
  }

  const plain = plainWords(text);

  if (asksWhoIAm(text)) {
    return voice.whoAmI();
  }

  if (GOOD_MOOD.test(plain) || BAD_MOOD.test(plain)) {
    return voice.mood({ good: GOOD_MOOD.test(plain) });
  }

  // Um "tudo bem" seco é um ok. Com "também", "estou" ou "e você?", a pessoa está respondendo ao cumprimento.
  if (IM_FINE.test(plain) && !FINE.test(command)) {
    return voice.mood({ back: ASKS_BACK.test(plain), good: true });
  }

  if (FINE.test(command)) {
    return voice.fine();
  }

  const { no, sure } = readAnswer(text);

  if (no || sure || /^\d$/.test(command)) {
    return 'Não tenho nenhuma pergunta em aberto agora. Perguntas antigas perdem a validade depois de um tempo. Pode mandar o pedido de novo.';
  }

  return CASUAL_HELLO.test(String(text || '').trim()) ? voice.greeting({ name, text }) : null;
}

module.exports = { asksWhoIAm, everydayCommand, isGreeting, plainWords, smallTalkReply, thanksReply, withoutCourtesy };
