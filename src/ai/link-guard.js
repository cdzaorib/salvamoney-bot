'use strict';

// Endereço de internet escrito pela IA. O modelo sabe como um site costuma se chamar e completa de cabeça: o nome do
// bot com ".com.br" parece certo e leva a pessoa para o site de um estranho. Por isso a regra é a mesma dos números:
// o modelo não escreve endereço. Link de verdade é o servidor que monta, e ele vai em um texto separado.

const ENDINGS = 'com|net|org|app|br|io|dev|info|site|online|store|shop|link|page|web|xyz|club|bank|money|cloud|digital';
const LABEL = '[\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,62}';
const ADDRESS = new RegExp([
  'https?:\\/\\/\\S+',
  'www\\.\\S+',
  // Só tenta no começo da palavra: sem isto, um texto enorme sem espaço levaria segundos.
  `(?<![\\w.+-])[\\w.+-]+@(?:${LABEL}\\.)+\\p{L}{2,}`,
  // "loja.com" e "loja.qualquer/pagina". Uma frase sem espaço depois do ponto ("mercado.Depois") não é endereço.
  `(?<![\\p{L}\\p{N}@_.-])(?:${LABEL}\\.)+(?:(?:${ENDINGS})(?![\\p{L}\\p{N}-])(?:[/?#]\\S*)?|\\p{L}{2,24}\\/\\S+)`,
].join('|'), 'giu');
const AROUND = /^[([<"'*_~]+|[)\]>"'*_~.,;:!?…]+$/gu;
// O CVV está nas instruções para quem corre perigo. Endereço do governo não é vendido a ninguém.
const OFFICIAL = /^(?:cvv\.org\.br|(?:[a-z0-9-]+\.)*gov\.br)$/;
const OWN_NAME = /salva[-_.]?money/;

function addressesIn(text) {
  return (String(text || '').match(ADDRESS) || []).map((raw) => raw.replace(AROUND, '')).filter(Boolean);
}

// O navegador vai para o que vem depois do "@": "https://gov.br@outro.com" é o site outro.com.
function hostOf(address) {
  try {
    const { hostname, password, username } = new URL(/^https?:/i.test(address) ? address : `https://${address}`);

    return username || password ? '' : hostname.replace(/\.$/, '').replace(/^www\./, '');
  } catch {
    return '';
  }
}

const isName = (address) => !/^(?:https?:|www\.)|[/?#@:]/i.test(address);

// Os nomes de loja que a resposta pode repetir: "Booking.com" veio de um gasto ou da própria pessoa.
function namesIn(text) {
  return addressesIn(text).map(hostOf).filter(Boolean);
}

function isAllowed(address, known) {
  const host = hostOf(address);

  return OFFICIAL.test(host) || (isName(address) && known.has(host) && !OWN_NAME.test(host));
}

// Os endereços que não podem ir para a pessoa. `known` são os nomes que vieram dos dados ou do que ela escreveu.
function madeUpLinks(text, known = []) {
  const names = new Set(known);

  return [...new Set(addressesIn(text))].filter((address) => !isAllowed(address, names));
}

// O que o modelo relê da conversa não traz link: nem o de verdade, que é só da pessoa, nem um inventado antes.
function hideLinks(text) {
  return String(text || '').replace(ADDRESS, (raw) => {
    const address = raw.replace(AROUND, '');

    return OFFICIAL.test(hostOf(address)) || (isName(address) && !OWN_NAME.test(address.toLowerCase())) ? raw : raw.replace(address, () => '[link]');
  });
}

module.exports = { hideLinks, madeUpLinks, namesIn };
