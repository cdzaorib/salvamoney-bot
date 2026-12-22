'use strict';

// Marcas que aparecem com muitos nomes diferentes no extrato. A chave única evita
// que "NETFLIX.COM" e "NETFLIX ENTRETENIMENTO" virem dois estabelecimentos.
// `assinatura` marca serviços que costumam cobrar todo mês.
const BRANDS = [
  { key: 'uber eats', label: 'Uber Eats', category: 'Alimentação', pattern: /\buber\b.*\beats\b/ },
  { key: 'uber one', label: 'Uber One', assinatura: true, pattern: /\buber\b.*\bone\b/ },
  { key: 'uber', label: 'Uber', category: 'Transporte', pattern: /\buber\b/ },
  { key: 'ifood', label: 'iFood', category: 'Alimentação', pattern: /^(?:ifood|ifd)(?:\s(?:ifood|com|br|brasil|agencia|osasco|clube?)\b.*)?$/ },
  { key: '99', label: '99', category: 'Transporte', pattern: /^99(?:\s?(?:app|pop|taxi|tecnologia|ride))?\b/ },
  { key: 'netflix', label: 'Netflix', assinatura: true, category: 'Lazer', pattern: /\bnetflix\b/ },
  { key: 'spotify', label: 'Spotify', assinatura: true, category: 'Lazer', pattern: /\bspotify\b/ },
  { key: 'amazon prime', label: 'Amazon Prime', assinatura: true, category: 'Lazer', pattern: /\b(?:amazon|amzn)\s?prime|\bprime\s?video\b/ },
  { key: 'amazon', label: 'Amazon', pattern: /\b(?:amazon|amzn)\b/ },
  { key: 'disney plus', label: 'Disney+', assinatura: true, category: 'Lazer', pattern: /\bdisney\b/ },
  { key: 'hbo max', label: 'HBO Max', assinatura: true, category: 'Lazer', pattern: /\bhbo\b/ },
  { key: 'globoplay', label: 'Globoplay', assinatura: true, category: 'Lazer', pattern: /\bglobo\s?play\b/ },
  { key: 'paramount', label: 'Paramount+', assinatura: true, category: 'Lazer', pattern: /\bparamount\b/ },
  { key: 'crunchyroll', label: 'Crunchyroll', assinatura: true, category: 'Lazer', pattern: /\bcrunchyroll\b/ },
  { key: 'youtube', label: 'YouTube', assinatura: true, category: 'Lazer', pattern: /\byoutube\b/ },
  { key: 'deezer', label: 'Deezer', assinatura: true, category: 'Lazer', pattern: /\bdeezer\b/ },
  { key: 'google one', label: 'Google One', assinatura: true, pattern: /\bgoogle\s+(?:one|storage)\b/ },
  { key: 'apple', label: 'Apple', assinatura: true, pattern: /\bapple(?:\s?com)?(?:\s?bill)?\b/ },
  { key: 'chatgpt', label: 'ChatGPT', assinatura: true, pattern: /\b(?:openai|chatgpt)\b/ },
  { key: 'claude', label: 'Claude', assinatura: true, pattern: /\banthropic\b|\bclaude\s?ai\b/ },
  { key: 'canva', label: 'Canva', assinatura: true, pattern: /\bcanva\b/ },
  { key: 'adobe', label: 'Adobe', assinatura: true, pattern: /\badobe\b/ },
  { key: 'microsoft', label: 'Microsoft', assinatura: true, pattern: /\bmicrosoft\b/ },
  { key: 'xbox', label: 'Xbox', assinatura: true, category: 'Lazer', pattern: /\bxbox\b/ },
  { key: 'playstation', label: 'PlayStation', assinatura: true, category: 'Lazer', pattern: /\bplaystation\b/ },
  { key: 'smart fit', label: 'Smart Fit', assinatura: true, category: 'Academia', pattern: /\bsmart\s?fit\b/ },
  { key: 'wellhub', label: 'Wellhub', assinatura: true, category: 'Academia', pattern: /\b(?:wellhub|gympass)\b/ },
  { key: 'totalpass', label: 'TotalPass', assinatura: true, category: 'Academia', pattern: /\btotal\s?pass\b/ },
  { key: 'mercado livre', label: 'Mercado Livre', pattern: /\bmercado\s?livre\b|\bmeli\b/ },
  { key: 'shopee', label: 'Shopee', pattern: /\bshopee\b/ },
  { key: 'shein', label: 'Shein', category: 'Roupas', pattern: /\bshein\b/ },
  { key: 'aliexpress', label: 'AliExpress', pattern: /\baliexpress\b/ },
  { key: 'magalu', label: 'Magalu', pattern: /\bmagalu\b|\bmagazine\s?luiza\b/ },
];

function findBrand(text) {
  return BRANDS.find(({ pattern }) => pattern.test(text)) || null;
}

module.exports = {
  BRANDS,
  findBrand,
};
