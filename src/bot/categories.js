'use strict';

const { findMerchant } = require('./merchants');
const { normalizeText } = require('./text-utils');

const CATEGORIAS = {
  Alimentacao: [
    'acai',
    'açaí',
    'almoco',
    'almocei',
    'baccio',
    'cafe',
    'chocolate',
    'comida',
    'delivery',
    'doce',
    'hambúrguer',
    'hamburguer',
    'ifood',
    'jantar',
    'jantei',
    'lanche',
    'marmita',
    'mercado',
    'padaria',
    'pao de queijo',
    'pão de queijo',
    'pastel',
    'pizza',
    'restaurante',
    'salgado',
    'sorvete',
    'supermercado',
    'bebida',
    'bebidas',
    'churrasco',
    'feira',
    'hortifruti',
    'lanchonete',
    'rappi',
    'acougue',
    'agua de coco',
    'agua mineral',
    'bolo',
    'cachorro quente',
    'cerveja',
    'chope',
    'chopp',
    'coxinha',
    'esfiha',
    'esfirra',
    'frango',
    'fruta',
    'hot dog',
    'janta',
    'marmitex',
    'mercearia',
    'pao',
    'pipoca',
    'refrigerante',
    'sacolao',
    'salgadinho',
    'suco',
    'sushi',
    'tapioca',
    'verdura',
    'vinho',
    'vinhos',
    'arroz',
    'carne',
    'carnes',
    'conveniencia',
    'leite',
    'ovos',
    'queijo',
    'refeicao',
    'refri',
    'salada',
    'sobremesa',
  ],
  Transporte: [
    'combustivel',
    'estacionamento',
    'gasolina',
    'onibus',
    'ônibus',
    'metro',
    'taxi',
    'táxi',
    'passagem',
    'posto',
    'uber',
    '99',
    'pedagio',
    'pedágio',
    'transporte',
    'ipva',
    'licenciamento',
    'seguro do carro',
    'bilhete unico',
    'borracharia',
    'borracheiro',
    'cabify',
    'cnh',
    'conserto da moto',
    'conserto do carro',
    'detran',
    'diesel',
    'etanol',
    'lava jato',
    'lava rapido',
    'lavagem da moto',
    'lavagem do carro',
    'mecanico',
    'oficina',
    'pneu',
    'pneus',
    'revisao do carro',
    'seguro da moto',
    'troca do oleo',
    'troca de oleo',
    'zona azul',
  ],
  Saude: [
    'farmacia',
    'farmácia',
    'medico',
    'médico',
    'remedio',
    'remédio',
    'consulta',
    'exame',
    'hospital',
    'dentista',
    'plano',
    'unimed',
    'saude',
    'drogaria',
    'laboratorio',
    'nutricionista',
    'oculos',
    'pediatra',
    'psicologa',
    'psicologo',
    'psiquiatra',
    'terapia',
    'vacina',
  ],
  Lazer: [
    'cinema',
    'show',
    'teatro',
    'jogo',
    'netflix',
    'spotify',
    'disney',
    'prime',
    'youtube',
    'bar',
    'balada',
    'festa',
    'ingresso',
    'parque',
    'lazer',
    'airbnb',
    'aposta',
    'globoplay',
    'hbo',
    'hotel',
    'loteria',
    'mega sena',
    'museu',
    'passeio',
    'playstation',
    'pousada',
    'steam',
    'viagem',
    'viagens',
    'xbox',
  ],
  Moradia: [
    'condominio',
    'condominio',
    'aluguel',
    'internet',
    'energia',
    'luz',
    'agua',
    'agua',
    'gas',
    'gas',
    'iptu',
    'wifi',
    'moradia',
    'casa',
    'casas bahia',
    'botijao',
    'colchao',
    'credito no celular',
    'diarista',
    'eletricista',
    'encanador',
    'faxina',
    'fogao',
    'geladeira',
    'moveis',
    'pedreiro',
    'recarga',
    'sofa',
    'telefone',
  ],
  Educacao: [
    'faculdade',
    'apostila',
    'curso',
    'livro',
    'escola',
    'udemy',
    'aula',
    'aulas',
    'educacao',
    'educacao',
    'colegio',
    'creche',
    'matricula',
    'papelaria',
    'universidade',
  ],
  Roupas: [
    'camisa',
    'camiseta',
    'calca',
    'calça',
    'vestido',
    'roupa',
    'sapato',
    'tenis',
    'tênis',
    'loja',
    'short',
    'blusa',
    'bermuda',
    'casaco',
    'chinelo',
    'cueca',
    'jaqueta',
    'jeans',
    'moletom',
    'sandalia',
  ],
  Academia: [
    'musculacao',
    'musculacao',
    'academia',
    'pilates',
    'crossfit',
    'gym',
    'creatina',
    'whey',
    'smart fit',
    'smartfit',
  ],
};

// Só valem como palavra inteira: "casamento" não é casa, "símbolo" não é bolo, "Paula" não é aula e "imposto" não é posto.
const WHOLE_WORDS = new Set(['aula', 'aulas', 'bolo', 'carne', 'carnes', 'casa', 'ovos', 'pneu', 'pneus', 'posto', 'prime', 'vinho', 'vinhos']);
// "Sexta-feira" não é feira, o Mercado Livre não é mercado, "plano do celular" não é o de saúde, e o carnê não é a carne.
const LOOK_ALIKES = [/\b(?:segunda|terca|quarta|quinta|sexta)[- ]feira\b/g, /\bmercado ?(?:livre|pago)\b/g, /\bplanos? d[aeo] (?!saude|odonto|dent)/g];
const CARNE_BOOK = /(?<!\p{L})carnês?(?!\p{L})/giu;

const CATEGORIAS_VALIDAS = [
  'Alimentacao',
  'Moradia',
  'Transporte',
  'Saude',
  'Lazer',
  'Educacao',
  'Roupas',
  'Academia',
  'Outros',
];

const CATEGORIA_LABELS = {
  Alimentacao: 'Alimentação',
  Educacao: 'Educação',
  Saude: 'Saúde',
};

function uniqueWords(words = []) {
  return Array.from(new Set(
    words
      .map((word) => normalizeText(word).trim())
      .filter((word) => word.length >= 2)
  ));
}

function escapeRE(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getCategoryLabel(category) {
  return CATEGORIA_LABELS[category] || category;
}

function getCategoryKey(category) {
  return Object.entries(CATEGORIA_LABELS)
    .find(([, label]) => label === category)?.[0] || category;
}

function normalizeCategoryName(value) {
  const text = String(value || '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) {
    return '';
  }

  return text
    .split(/\s+/)
    .map((word) => `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`)
    .join(' ')
    .slice(0, 40);
}

function customCategoryId(name) {
  return normalizeText(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
}

function normalizeCustomCategories(value) {
  const entries = Array.isArray(value)
    ? value
    : Object.entries(value || {}).map(([id, category]) => ({
      id,
      ...(category && typeof category === 'object' ? category : { nome: category }),
    }));

  return entries
    .map((category) => {
      const name = normalizeCategoryName(category.nome || category.name || category.label || category.id);
      const words = Array.isArray(category.palavras || category.keywords)
        ? category.palavras || category.keywords
        : String(category.palavras || category.keywords || '')
          .split(/[,;]/);

      return {
        id: category.id || normalizeText(name).replace(/\W+/g, '-'),
        nome: name,
        palavras: uniqueWords([
          name,
          ...(words || []),
        ]),
      };
    })
    .filter((category) => category.nome && !CATEGORIAS_VALIDAS.includes(getCategoryKey(category.nome)));
}

function validCategories(customCategories = []) {
  return [
    ...CATEGORIAS_VALIDAS.map(getCategoryLabel),
    ...normalizeCustomCategories(customCategories).map((category) => category.nome),
  ];
}

// Comida e transporte também acontecem todo mês, mas não têm dia para vencer.
const HABITS = new Set(['Alimentação', 'Lazer', 'Roupas', 'Transporte']);
// Estes têm: o mecânico e o hotel são combinados para um dia.
const SCHEDULED = /\b(?:cnh|conserto|hotel|mecanico|oficina|passeio|pneus?|pousada|revisao|viage(?:m|ns))\b/;

function matchWords(normalizedText, words = []) {
  for (const word of words) {
    const normalizedWord = normalizeText(word);

    if (normalizedWord.length <= 3 || WHOLE_WORDS.has(normalizedWord)) {
      if (new RegExp(`(^|\\W)${escapeRE(normalizedWord)}(\\W|$)`, 'i').test(normalizedText)) {
        return true;
      }
    } else if (normalizedText.includes(normalizedWord)) {
      return true;
    }
  }

  return false;
}

function detectarCategoria(texto, customCategories = []) {
  const normalizedText = LOOK_ALIKES.reduce((text, pattern) => text.replace(pattern, ' '), normalizeText(String(texto || '').normalize('NFC').replace(CARNE_BOOK, ' ')));

  for (const category of normalizeCustomCategories(customCategories)) {
    if (matchWords(normalizedText, category.palavras)) {
      return category.nome;
    }
  }

  // Loja conhecida vence palavra solta: "99 food" é comida, não corrida.
  const merchant = findMerchant(normalizedText, { includeWeak: false });

  if (merchant) {
    return merchant.categoria;
  }

  for (const [category, words] of Object.entries(CATEGORIAS)) {
    if (matchWords(normalizedText, words)) {
      return getCategoryLabel(category);
    }
  }

  return 'Outros';
}

// "Mercado" e "uber" são gastos do dia a dia. "Mecânico 800 dia 28" é um compromisso.
function isHabitName(name) {
  return HABITS.has(detectarCategoria(name)) && !SCHEDULED.test(normalizeText(name));
}

function categoriaFinal(desc, categoriaSugerida, customCategories = []) {
  const suggestedCategory = getCategoryKey(categoriaSugerida);
  const categories = validCategories(customCategories);
  const customCategory = normalizeCustomCategories(customCategories)
    .find((category) => normalizeText(category.nome) === normalizeText(categoriaSugerida));
  const suggestedLabel = CATEGORIAS_VALIDAS.includes(suggestedCategory)
    ? getCategoryLabel(suggestedCategory)
    : customCategory?.nome;
  const detectedCategory = detectarCategoria(desc, customCategories);

  if (detectedCategory !== 'Outros') {
    return detectedCategory;
  }

  if (!suggestedLabel || !categories.some((category) => normalizeText(category) === normalizeText(suggestedLabel))) {
    return detectedCategory;
  }

  return suggestedLabel;
}

module.exports = {
  HABITS,
  categoriaFinal,
  customCategoryId,
  detectarCategoria,
  isHabitName,
  normalizeCategoryName,
  normalizeCustomCategories,
  validCategories,
};
