'use strict';

const { normalizeText } = require('./text-utils');

// Catálogo local de estabelecimentos e subcategorias. Serve para detalhar os
// gastos ("delivery entre iFood e 99Food, mercado...") sem enviar nada para IA.
// A categoria gravada no gasto continua sendo a fonte dos totais.

function merchant(nome, categoria, sub, termos, extra = {}) {
  return { categoria, nome, sub, termos, ...extra };
}

const MERCHANTS = [
  // ── Alimentação · Delivery ──
  merchant('iFood', 'Alimentação', 'Delivery', ['ifood', 'i food', 'ifd']),
  merchant('99Food', 'Alimentação', 'Delivery', ['99food', '99 food', '99foods', '99 foods']),
  merchant('Rappi', 'Alimentação', 'Delivery', ['rappi']),
  merchant('Uber Eats', 'Alimentação', 'Delivery', ['uber eats', 'ubereats']),
  merchant('aiqfome', 'Alimentação', 'Delivery', ['aiqfome', 'aiq fome']),
  merchant('Keeta', 'Alimentação', 'Delivery', ['keeta']),
  merchant('Zé Delivery', 'Alimentação', 'Delivery', ['ze delivery', 'zedelivery']),
  merchant('Delivery Much', 'Alimentação', 'Delivery', ['delivery much', 'deliverymuch']),
  // ── Alimentação · Mercado ──
  merchant('Assaí', 'Alimentação', 'Mercado', ['assai']),
  merchant('Atacadão', 'Alimentação', 'Mercado', ['atacadao']),
  merchant('Carrefour', 'Alimentação', 'Mercado', ['carrefour']),
  merchant('Pão de Açúcar', 'Alimentação', 'Mercado', ['pao de acucar', 'paodeacucar']),
  merchant('Extra', 'Alimentação', 'Mercado', ['mercado extra', 'extra supermercado', 'extra hiper', 'hiper extra']),
  merchant('Dia', 'Alimentação', 'Mercado', ['supermercado dia', 'dia supermercado', 'mercado dia']),
  merchant("Sam's Club", 'Alimentação', 'Mercado', ['sams club', 'sam s club', 'samsclub']),
  merchant('Makro', 'Alimentação', 'Mercado', ['makro']),
  merchant('Guanabara', 'Alimentação', 'Mercado', ['guanabara']),
  merchant('Prezunic', 'Alimentação', 'Mercado', ['prezunic']),
  merchant('Mundial', 'Alimentação', 'Mercado', ['supermercados mundial', 'supermercado mundial']),
  merchant('Savegnago', 'Alimentação', 'Mercado', ['savegnago']),
  merchant('Condor', 'Alimentação', 'Mercado', ['condor']),
  merchant('Muffato', 'Alimentação', 'Mercado', ['muffato']),
  merchant('Angeloni', 'Alimentação', 'Mercado', ['angeloni']),
  merchant('Zaffari', 'Alimentação', 'Mercado', ['zaffari']),
  merchant('Mateus', 'Alimentação', 'Mercado', ['grupo mateus', 'mateus supermercados', 'mix mateus']),
  merchant('Bompreço', 'Alimentação', 'Mercado', ['bompreco']),
  merchant('GBarbosa', 'Alimentação', 'Mercado', ['gbarbosa', 'g barbosa']),
  merchant('Sonda', 'Alimentação', 'Mercado', ['sonda supermercados', 'supermercado sonda']),
  merchant('Tenda Atacado', 'Alimentação', 'Mercado', ['tenda atacado']),
  merchant('Max Atacadista', 'Alimentação', 'Mercado', ['max atacadista']),
  merchant('Fort Atacadista', 'Alimentação', 'Mercado', ['fort atacadista']),
  merchant('Spani', 'Alimentação', 'Mercado', ['spani']),
  merchant('Roldão', 'Alimentação', 'Mercado', ['roldao']),
  merchant('St Marche', 'Alimentação', 'Mercado', ['st marche', 'saint marche']),
  merchant('Oba Hortifruti', 'Alimentação', 'Mercado', ['oba hortifruti']),
  merchant('Hortifruti', 'Alimentação', 'Mercado', ['hortifruti natural da terra', 'natural da terra']),
  merchant('Daki', 'Alimentação', 'Mercado', ['daki']),
  // ── Alimentação · Restaurantes ──
  merchant("McDonald's", 'Alimentação', 'Restaurante', ['mcdonalds', 'mc donalds', 'mcdonald', 'mc donald', 'mequi']),
  merchant('Burger King', 'Alimentação', 'Restaurante', ['burger king', 'burguer king', 'burgerking', 'bk']),
  merchant('Subway', 'Alimentação', 'Restaurante', ['subway']),
  merchant("Habib's", 'Alimentação', 'Restaurante', ['habibs', 'habib s']),
  merchant("Bob's", 'Alimentação', 'Restaurante', ['bobs', 'bob s']),
  merchant('KFC', 'Alimentação', 'Restaurante', ['kfc']),
  merchant('Popeyes', 'Alimentação', 'Restaurante', ['popeyes']),
  merchant('Giraffas', 'Alimentação', 'Restaurante', ['giraffas']),
  merchant('Madero', 'Alimentação', 'Restaurante', ['madero']),
  merchant('Outback', 'Alimentação', 'Restaurante', ['outback']),
  merchant('Coco Bambu', 'Alimentação', 'Restaurante', ['coco bambu']),
  merchant('Spoleto', 'Alimentação', 'Restaurante', ['spoleto']),
  merchant('China in Box', 'Alimentação', 'Restaurante', ['china in box']),
  merchant("Domino's", 'Alimentação', 'Restaurante', ['dominos', 'domino s']),
  merchant('Pizza Hut', 'Alimentação', 'Restaurante', ['pizza hut']),
  // ── Alimentação · Padaria, café e doces ──
  merchant('Starbucks', 'Alimentação', 'Padaria, café e doces', ['starbucks']),
  merchant('Cacau Show', 'Alimentação', 'Padaria, café e doces', ['cacau show']),
  merchant('Kopenhagen', 'Alimentação', 'Padaria, café e doces', ['kopenhagen']),
  merchant('Oakberry', 'Alimentação', 'Padaria, café e doces', ['oakberry']),
  merchant('The Coffee', 'Alimentação', 'Padaria, café e doces', ['the coffee']),

  // ── Transporte ──
  merchant('Uber', 'Transporte', 'Apps de transporte', ['uber', 'uber trip', 'uberx']),
  merchant('99', 'Transporte', 'Apps de transporte', ['99', '99app', '99 app', '99pop', '99 pop', '99taxi', '99 taxi', '99moto', '99 moto', '99 tecnologia']),
  merchant('inDrive', 'Transporte', 'Apps de transporte', ['indrive', 'indriver', 'in drive']),
  merchant('Cabify', 'Transporte', 'Apps de transporte', ['cabify']),
  merchant('BlaBlaCar', 'Transporte', 'Viagens', ['blablacar', 'bla bla car']),
  merchant('Buser', 'Transporte', 'Viagens', ['buser']),
  merchant('ClickBus', 'Transporte', 'Viagens', ['clickbus', 'click bus']),
  merchant('LATAM', 'Transporte', 'Viagens', ['latam']),
  merchant('GOL', 'Transporte', 'Viagens', ['gol linhas', 'voegol', 'passagem gol']),
  merchant('Azul', 'Transporte', 'Viagens', ['azul linhas', 'voeazul', 'passagem azul']),
  merchant('Localiza', 'Transporte', 'Viagens', ['localiza']),
  merchant('Movida', 'Transporte', 'Viagens', ['movida']),
  merchant('Shell', 'Transporte', 'Combustível', ['posto shell', 'shell']),
  merchant('Ipiranga', 'Transporte', 'Combustível', ['posto ipiranga', 'ipiranga posto', 'abastece ai']),
  merchant('Petrobras', 'Transporte', 'Combustível', ['posto br', 'petrobras', 'posto petrobras']),
  merchant('Sem Parar', 'Transporte', 'Estacionamento e pedágio', ['sem parar', 'semparar'], { assinatura: true }),
  merchant('Veloe', 'Transporte', 'Estacionamento e pedágio', ['veloe'], { assinatura: true }),
  merchant('ConectCar', 'Transporte', 'Estacionamento e pedágio', ['conectcar', 'conect car'], { assinatura: true }),
  merchant('Estapar', 'Transporte', 'Estacionamento e pedágio', ['estapar']),
  merchant('Bilhete Único', 'Transporte', 'Transporte público', ['bilhete unico']),
  merchant('RioCard', 'Transporte', 'Transporte público', ['riocard', 'rio card']),

  // ── Lazer · Streaming e assinaturas ──
  merchant('Netflix', 'Lazer', 'Streaming e assinaturas', ['netflix'], { assinatura: true }),
  merchant('Spotify', 'Lazer', 'Streaming e assinaturas', ['spotify'], { assinatura: true }),
  merchant('Disney+', 'Lazer', 'Streaming e assinaturas', ['disney', 'disney plus', 'disneyplus'], { assinatura: true }),
  merchant('Prime Video', 'Lazer', 'Streaming e assinaturas', ['prime video', 'primevideo', 'amazon prime', 'amazonprime'], { assinatura: true }),
  merchant('HBO Max', 'Lazer', 'Streaming e assinaturas', ['hbo', 'hbo max', 'hbomax'], { assinatura: true }),
  merchant('Globoplay', 'Lazer', 'Streaming e assinaturas', ['globoplay', 'globo play'], { assinatura: true }),
  merchant('YouTube Premium', 'Lazer', 'Streaming e assinaturas', ['youtube', 'youtube premium', 'youtubepremium'], { assinatura: true }),
  merchant('Deezer', 'Lazer', 'Streaming e assinaturas', ['deezer'], { assinatura: true }),
  merchant('Apple TV+', 'Lazer', 'Streaming e assinaturas', ['apple tv'], { assinatura: true }),
  merchant('Apple Music', 'Lazer', 'Streaming e assinaturas', ['apple music'], { assinatura: true }),
  merchant('Paramount+', 'Lazer', 'Streaming e assinaturas', ['paramount'], { assinatura: true }),
  merchant('Crunchyroll', 'Lazer', 'Streaming e assinaturas', ['crunchyroll'], { assinatura: true }),
  merchant('Telecine', 'Lazer', 'Streaming e assinaturas', ['telecine'], { assinatura: true }),
  merchant('Premiere', 'Lazer', 'Streaming e assinaturas', ['premiere'], { assinatura: true }),
  merchant('Twitch', 'Lazer', 'Streaming e assinaturas', ['twitch'], { assinatura: true }),
  merchant('Game Pass', 'Lazer', 'Jogos', ['game pass', 'gamepass', 'xbox game pass'], { assinatura: true }),
  merchant('PlayStation', 'Lazer', 'Jogos', ['playstation', 'psn', 'ps plus', 'playstation plus']),
  merchant('Xbox', 'Lazer', 'Jogos', ['xbox']),
  merchant('Steam', 'Lazer', 'Jogos', ['steam', 'steamgames']),
  merchant('Nintendo', 'Lazer', 'Jogos', ['nintendo']),
  merchant('Epic Games', 'Lazer', 'Jogos', ['epic games', 'epicgames']),
  merchant('Ingresso.com', 'Lazer', 'Cinema, shows e eventos', ['ingresso com', 'ingressocom']),
  merchant('Sympla', 'Lazer', 'Cinema, shows e eventos', ['sympla']),
  merchant('Eventim', 'Lazer', 'Cinema, shows e eventos', ['eventim']),
  merchant('Ticketmaster', 'Lazer', 'Cinema, shows e eventos', ['ticketmaster']),
  merchant('Cinemark', 'Lazer', 'Cinema, shows e eventos', ['cinemark']),
  merchant('Cinépolis', 'Lazer', 'Cinema, shows e eventos', ['cinepolis']),
  merchant('Kinoplex', 'Lazer', 'Cinema, shows e eventos', ['kinoplex']),
  merchant('Airbnb', 'Lazer', 'Viagens e passeios', ['airbnb']),
  merchant('Booking', 'Lazer', 'Viagens e passeios', ['booking', 'booking com']),
  merchant('Decolar', 'Lazer', 'Viagens e passeios', ['decolar']),
  merchant('CVC', 'Lazer', 'Viagens e passeios', ['cvc']),

  // ── Saúde ──
  merchant('Droga Raia', 'Saúde', 'Farmácia', ['droga raia', 'drogaraia', 'raia drogasil']),
  merchant('Drogasil', 'Saúde', 'Farmácia', ['drogasil']),
  merchant('Drogaria São Paulo', 'Saúde', 'Farmácia', ['drogaria sao paulo']),
  merchant('Drogarias Pacheco', 'Saúde', 'Farmácia', ['drogarias pacheco', 'drogaria pacheco']),
  merchant('Pague Menos', 'Saúde', 'Farmácia', ['pague menos', 'paguemenos']),
  merchant('Panvel', 'Saúde', 'Farmácia', ['panvel']),
  merchant('Ultrafarma', 'Saúde', 'Farmácia', ['ultrafarma']),
  merchant('Drogaria Venancio', 'Saúde', 'Farmácia', ['drogaria venancio', 'drogarias venancio']),
  merchant('Drogaria Araujo', 'Saúde', 'Farmácia', ['drogaria araujo']),
  merchant('Extrafarma', 'Saúde', 'Farmácia', ['extrafarma']),
  merchant('Unimed', 'Saúde', 'Plano de saúde', ['unimed'], { assinatura: true }),
  merchant('Amil', 'Saúde', 'Plano de saúde', ['amil'], { assinatura: true }),
  merchant('Hapvida', 'Saúde', 'Plano de saúde', ['hapvida'], { assinatura: true }),
  merchant('NotreDame', 'Saúde', 'Plano de saúde', ['notredame', 'notre dame', 'gndi'], { assinatura: true }),
  merchant('SulAmérica', 'Saúde', 'Plano de saúde', ['sulamerica', 'sul america'], { assinatura: true }),
  merchant('Bradesco Saúde', 'Saúde', 'Plano de saúde', ['bradesco saude'], { assinatura: true }),
  merchant('OdontoPrev', 'Saúde', 'Plano de saúde', ['odontoprev'], { assinatura: true }),
  merchant('Dr. Consulta', 'Saúde', 'Consultas e exames', ['dr consulta', 'drconsulta']),

  // ── Moradia ──
  merchant('QuintoAndar', 'Moradia', 'Aluguel e condomínio', ['quintoandar', 'quinto andar'], { assinatura: true }),
  merchant('Enel', 'Moradia', 'Contas da casa', ['enel'], { assinatura: true }),
  merchant('Light', 'Moradia', 'Contas da casa', ['light energia', 'light sa', 'conta light', 'conta da light'], { assinatura: true }),
  merchant('Cemig', 'Moradia', 'Contas da casa', ['cemig'], { assinatura: true }),
  merchant('Copel', 'Moradia', 'Contas da casa', ['copel'], { assinatura: true }),
  merchant('CPFL', 'Moradia', 'Contas da casa', ['cpfl'], { assinatura: true }),
  merchant('Equatorial', 'Moradia', 'Contas da casa', ['equatorial energia', 'equatorial'], { assinatura: true }),
  merchant('Neoenergia', 'Moradia', 'Contas da casa', ['neoenergia', 'coelba', 'celpe', 'cosern', 'elektro'], { assinatura: true }),
  merchant('Energisa', 'Moradia', 'Contas da casa', ['energisa'], { assinatura: true }),
  merchant('Celesc', 'Moradia', 'Contas da casa', ['celesc'], { assinatura: true }),
  merchant('Sabesp', 'Moradia', 'Contas da casa', ['sabesp'], { assinatura: true }),
  merchant('Cedae', 'Moradia', 'Contas da casa', ['cedae'], { assinatura: true }),
  merchant('Copasa', 'Moradia', 'Contas da casa', ['copasa'], { assinatura: true }),
  merchant('Sanepar', 'Moradia', 'Contas da casa', ['sanepar'], { assinatura: true }),
  merchant('Águas do Rio', 'Moradia', 'Contas da casa', ['aguas do rio'], { assinatura: true }),
  merchant('Comgás', 'Moradia', 'Contas da casa', ['comgas'], { assinatura: true }),
  merchant('Naturgy', 'Moradia', 'Contas da casa', ['naturgy'], { assinatura: true }),
  merchant('Ultragaz', 'Moradia', 'Contas da casa', ['ultragaz']),
  merchant('Vivo', 'Moradia', 'Internet e telefone', ['vivo', 'vivo fibra'], { assinatura: true }),
  merchant('Claro', 'Moradia', 'Internet e telefone', ['claro', 'claro net', 'net virtua'], { assinatura: true }),
  merchant('TIM', 'Moradia', 'Internet e telefone', ['tim', 'tim celular'], { assinatura: true }),
  merchant('Oi', 'Moradia', 'Internet e telefone', ['oi fibra', 'oi internet', 'conta oi', 'conta da oi'], { assinatura: true }),
  merchant('Sky', 'Moradia', 'Internet e telefone', ['sky'], { assinatura: true }),
  merchant('Leroy Merlin', 'Moradia', 'Casa e manutenção', ['leroy merlin', 'leroymerlin', 'leroy']),
  merchant('Telhanorte', 'Moradia', 'Casa e manutenção', ['telhanorte']),
  merchant('Tok&Stok', 'Moradia', 'Casa e manutenção', ['tok stok', 'tokstok', 'tok&stok']),
  merchant('MadeiraMadeira', 'Moradia', 'Casa e manutenção', ['madeiramadeira', 'madeira madeira']),
  merchant('Mobly', 'Moradia', 'Casa e manutenção', ['mobly']),

  // ── Educação ──
  merchant('Udemy', 'Educação', 'Cursos', ['udemy']),
  merchant('Alura', 'Educação', 'Cursos', ['alura'], { assinatura: true }),
  merchant('Coursera', 'Educação', 'Cursos', ['coursera'], { assinatura: true }),
  merchant('Hotmart', 'Educação', 'Cursos', ['hotmart']),
  merchant('Duolingo', 'Educação', 'Cursos', ['duolingo'], { assinatura: true }),
  merchant('Descomplica', 'Educação', 'Cursos', ['descomplica'], { assinatura: true }),
  merchant('Rocketseat', 'Educação', 'Cursos', ['rocketseat'], { assinatura: true }),
  merchant('Wizard', 'Educação', 'Cursos', ['wizard'], { assinatura: true }),
  merchant('Cultura Inglesa', 'Educação', 'Cursos', ['cultura inglesa'], { assinatura: true }),
  merchant('Kindle', 'Educação', 'Livros e material', ['kindle']),
  merchant('Kalunga', 'Educação', 'Livros e material', ['kalunga']),

  // ── Roupas ──
  merchant('Renner', 'Roupas', 'Lojas', ['renner', 'lojas renner']),
  merchant('C&A', 'Roupas', 'Lojas', ['c&a', 'cea']),
  merchant('Riachuelo', 'Roupas', 'Lojas', ['riachuelo']),
  merchant('Zara', 'Roupas', 'Lojas', ['zara']),
  merchant('Hering', 'Roupas', 'Lojas', ['hering']),
  merchant('Marisa', 'Roupas', 'Lojas', ['lojas marisa', 'marisa lojas']),
  merchant('Shein', 'Roupas', 'Lojas', ['shein']),
  merchant('Centauro', 'Roupas', 'Lojas', ['centauro']),
  merchant('Netshoes', 'Roupas', 'Calçados', ['netshoes']),
  merchant('Nike', 'Roupas', 'Calçados', ['nike']),
  merchant('Adidas', 'Roupas', 'Calçados', ['adidas']),
  merchant('Dafiti', 'Roupas', 'Lojas', ['dafiti']),
  merchant('Decathlon', 'Roupas', 'Lojas', ['decathlon']),
  merchant('Enjoei', 'Roupas', 'Lojas', ['enjoei']),

  // ── Academia ──
  merchant('Smart Fit', 'Academia', 'Mensalidade', ['smart fit', 'smartfit'], { assinatura: true }),
  merchant('Bluefit', 'Academia', 'Mensalidade', ['bluefit', 'blue fit'], { assinatura: true }),
  merchant('Bodytech', 'Academia', 'Mensalidade', ['bodytech'], { assinatura: true }),
  merchant('Selfit', 'Academia', 'Mensalidade', ['selfit'], { assinatura: true }),
  merchant('Wellhub (Gympass)', 'Academia', 'Mensalidade', ['wellhub', 'gympass'], { assinatura: true }),
  merchant('TotalPass', 'Academia', 'Mensalidade', ['totalpass', 'total pass'], { assinatura: true }),
  merchant('Growth', 'Academia', 'Suplementos', ['growth supplements', 'growth suplementos']),

  // ── Outros ──
  merchant('Amazon', 'Outros', 'Compras online', ['amazon', 'amzn', 'amazon br', 'amazon marketplace']),
  merchant('Mercado Livre', 'Outros', 'Compras online', ['mercado livre', 'mercadolivre', 'meli']),
  merchant('Shopee', 'Outros', 'Compras online', ['shopee']),
  merchant('AliExpress', 'Outros', 'Compras online', ['aliexpress', 'ali express']),
  merchant('Temu', 'Outros', 'Compras online', ['temu']),
  merchant('Magalu', 'Outros', 'Compras online', ['magalu', 'magazine luiza', 'magazineluiza']),
  merchant('Americanas', 'Outros', 'Compras online', ['americanas', 'lojas americanas']),
  merchant('Casas Bahia', 'Outros', 'Compras online', ['casas bahia', 'casasbahia']),
  merchant('KaBuM', 'Outros', 'Compras online', ['kabum']),
  merchant('Petz', 'Outros', 'Pets', ['petz']),
  merchant('Cobasi', 'Outros', 'Pets', ['cobasi']),
  merchant('Petlove', 'Outros', 'Pets', ['petlove'], { assinatura: true }),
  merchant('O Boticário', 'Outros', 'Beleza e cuidados', ['boticario', 'o boticario']),
  merchant('Natura', 'Outros', 'Beleza e cuidados', ['natura']),
  merchant('Sephora', 'Outros', 'Beleza e cuidados', ['sephora']),
  merchant('iCloud', 'Outros', 'Assinaturas digitais', ['icloud', 'apple com bill'], { assinatura: true }),
  merchant('Google One', 'Outros', 'Assinaturas digitais', ['google one', 'googleone'], { assinatura: true }),
  merchant('ChatGPT', 'Outros', 'Assinaturas digitais', ['chatgpt', 'openai'], { assinatura: true }),
  merchant('Microsoft 365', 'Outros', 'Assinaturas digitais', ['microsoft 365', 'office 365', 'microsoft365'], { assinatura: true }),
  merchant('Canva', 'Outros', 'Assinaturas digitais', ['canva'], { assinatura: true }),
  merchant('Adobe', 'Outros', 'Assinaturas digitais', ['adobe'], { assinatura: true }),
  merchant('Dropbox', 'Outros', 'Assinaturas digitais', ['dropbox'], { assinatura: true }),

  // Intermediadores de pagamento: só classificam quando nada mais específico aparece.
  merchant(null, 'Outros', 'Pagamentos e transferências', ['mercado pago', 'mercadopago', 'pagseguro', 'pagbank', 'picpay', 'paypal', 'pag'], { fraco: true }),
  // Expressões que corrigem palavras ambíguas das listas antigas.
  merchant(null, 'Moradia', 'Internet e telefone', ['plano de celular', 'plano celular', 'plano de internet', 'recarga de celular', 'recarga celular']),
  merchant(null, 'Saúde', 'Plano de saúde', ['plano de saude', 'plano odontologico', 'plano dental']),
  merchant(null, 'Lazer', 'Cinema, shows e eventos', ['jogo de futebol', 'ingresso do jogo']),
];

// Palavras genéricas por subcategoria, dentro de cada categoria. "fracos" só
// detalham um gasto que já está na categoria; não servem para escolher a categoria.
const SUBCATEGORIES = {
  Alimentação: [
    { sub: 'Delivery', termos: ['delivery', 'tele entrega'], fracos: ['entrega', 'pedido', 'motoboy'] },
    { sub: 'Mercado', termos: ['mercado', 'supermercado', 'mercadinho', 'minimercado', 'mercearia', 'atacado', 'atacarejo', 'atacadista', 'feira', 'hortifruti', 'sacolao', 'acougue', 'quitanda', 'emporio', 'peixaria', 'compras do mes', 'compra do mes'] },
    { sub: 'Restaurante', termos: ['restaurante', 'almoco', 'almocei', 'jantar', 'jantei', 'janta', 'churrascaria', 'churrasco', 'pizzaria', 'pizza', 'hamburguer', 'hamburgueria', 'lanchonete', 'lanche', 'sushi', 'japones', 'self service', 'rodizio', 'marmita', 'marmitex', 'quentinha', 'prato feito', 'espetinho', 'esfiha', 'pastelaria', 'pastel', 'cachorro quente', 'hot dog', 'tapioca', 'crepe', 'comida', 'salgado', 'coxinha'] },
    { sub: 'Padaria, café e doces', termos: ['padaria', 'cafe', 'cafeteria', 'cafezinho', 'pao', 'pao de queijo', 'confeitaria', 'doceria', 'doce', 'sorvete', 'sorveteria', 'acai', 'bolo', 'chocolate', 'brigadeiro'] },
    { sub: 'Bebidas', termos: ['bebida', 'cerveja', 'vinho', 'adega', 'refrigerante', 'suco', 'energetico', 'whisky', 'vodka', 'chopp'], fracos: ['gin'] },
  ],
  Transporte: [
    { sub: 'Apps de transporte', termos: ['taxi', 'mototaxi', 'moto taxi'], fracos: ['corrida', 'carona'] },
    { sub: 'Combustível', termos: ['gasolina', 'etanol', 'diesel', 'combustivel', 'posto', 'abasteci', 'gnv'], fracos: ['alcool', 'abastecimento'] },
    { sub: 'Transporte público', termos: ['onibus', 'metro', 'trem', 'passagem', 'vlt', 'brt'], fracos: ['bilhete', 'van', 'integracao', 'barca'] },
    { sub: 'Estacionamento e pedágio', termos: ['estacionamento', 'pedagio', 'zona azul', 'valet'] },
    { sub: 'Manutenção e documentos', termos: ['oficina', 'mecanico', 'troca de oleo', 'pneu', 'lava jato', 'lava rapido', 'ipva', 'licenciamento', 'seguro do carro', 'seguro auto', 'multa de transito', 'funilaria', 'borracharia'], fracos: ['lavagem', 'revisao', 'alinhamento', 'balanceamento'] },
    { sub: 'Viagens', termos: ['passagem aerea', 'aviao', 'voo', 'rodoviaria', 'aluguel de carro'] },
  ],
  Moradia: [
    { sub: 'Aluguel e condomínio', termos: ['aluguel', 'condominio', 'iptu', 'imobiliaria', 'prestacao da casa', 'parcela do apartamento', 'financiamento da casa'] },
    { sub: 'Contas da casa', termos: ['luz', 'energia', 'conta de luz', 'agua', 'conta de agua', 'gas', 'botijao', 'esgoto'] },
    { sub: 'Internet e telefone', termos: ['internet', 'wifi', 'wi-fi', 'banda larga', 'tv a cabo'], fracos: ['celular', 'telefone', 'fibra', 'recarga'] },
    { sub: 'Casa e manutenção', termos: ['movel', 'moveis', 'faxina', 'diarista', 'material de construcao', 'eletrodomestico', 'encanador', 'eletricista', 'chaveiro', 'casa', 'moradia'], fracos: ['reforma', 'conserto', 'limpeza', 'decoracao', 'pintor'] },
  ],
  Saúde: [
    { sub: 'Farmácia', termos: ['farmacia', 'drogaria', 'remedio', 'medicamento'] },
    { sub: 'Consultas e exames', termos: ['medico', 'medica', 'consulta', 'exame', 'dentista', 'hospital', 'clinica', 'psicologo', 'psicologa', 'terapia', 'fisioterapia', 'laboratorio', 'oftalmologista', 'nutricionista', 'dermatologista', 'vacina', 'cirurgia'] },
    { sub: 'Plano de saúde', termos: ['plano', 'convenio'] },
    { sub: 'Bem-estar', termos: ['massagem', 'acupuntura', 'otica', 'lente de contato'], fracos: ['oculos'] },
  ],
  Lazer: [
    { sub: 'Streaming e assinaturas', termos: ['streaming'], fracos: ['assinatura'] },
    { sub: 'Bares e festas', termos: ['bar', 'balada', 'festa', 'boteco', 'pub', 'happy hour', 'barzinho'] },
    { sub: 'Cinema, shows e eventos', termos: ['cinema', 'show', 'teatro', 'ingresso', 'festival', 'museu'], fracos: ['evento', 'estadio'] },
    { sub: 'Jogos', termos: ['jogo', 'game'], fracos: ['skin', 'gift card'] },
    { sub: 'Viagens e passeios', termos: ['viagem', 'hotel', 'pousada', 'hospedagem', 'passeio', 'parque', 'excursao', 'resort', 'camping'], fracos: ['praia'] },
  ],
  Educação: [
    { sub: 'Cursos', termos: ['curso', 'aula', 'ingles', 'certificacao', 'workshop', 'mentoria', 'bootcamp'], fracos: ['idioma', 'treinamento'] },
    { sub: 'Escola e faculdade', termos: ['faculdade', 'mensalidade escolar', 'escola', 'colegio', 'universidade', 'pos graduacao', 'mba', 'creche'], fracos: ['matricula'] },
    { sub: 'Livros e material', termos: ['livro', 'apostila', 'material escolar', 'papelaria', 'ebook', 'livraria'], fracos: ['caderno'] },
  ],
  Roupas: [
    { sub: 'Calçados', termos: ['sapato', 'tenis', 'sandalia', 'chinelo', 'sapatenis'], fracos: ['bota'] },
    { sub: 'Acessórios', termos: ['mochila', 'relogio', 'oculos de sol', 'bone', 'brinco', 'pulseira'], fracos: ['bolsa', 'cinto', 'colar'] },
    { sub: 'Roupas', termos: ['roupa', 'camisa', 'camiseta', 'calca', 'vestido', 'short', 'blusa', 'jaqueta', 'casaco', 'moletom', 'bermuda', 'pijama', 'biquini', 'lingerie'], fracos: ['saia', 'meia', 'terno'] },
    { sub: 'Lojas', termos: ['loja'] },
  ],
  Academia: [
    { sub: 'Suplementos', termos: ['whey', 'creatina', 'suplemento', 'pre treino', 'bcaa'] },
    { sub: 'Mensalidade', termos: ['academia', 'musculacao', 'pilates', 'crossfit', 'gym', 'natacao', 'yoga', 'jiu jitsu'], fracos: ['personal', 'funcional', 'danca'] },
  ],
  Outros: [
    { sub: 'Pets', termos: ['pet', 'petshop', 'pet shop', 'racao', 'veterinario', 'veterinaria', 'banho e tosa'] },
    { sub: 'Beleza e cuidados', termos: ['salao', 'cabeleireiro', 'cabeleireira', 'barbeiro', 'barbearia', 'cabelo', 'manicure', 'pedicure', 'unha', 'sobrancelha', 'depilacao', 'estetica', 'maquiagem', 'perfume', 'cosmetico', 'skincare'] },
    { sub: 'Presentes e doações', termos: ['presente', 'doacao', 'dizimo', 'oferta', 'vaquinha', 'lembrancinha'] },
    { sub: 'Taxas e impostos', termos: ['tarifa', 'anuidade', 'iof', 'juros', 'multa', 'encargos', 'imposto', 'darf', 'taxa', 'cartorio', 'despachante'] },
    { sub: 'Eletrônicos', termos: ['notebook', 'fone', 'carregador', 'televisao', 'tablet', 'computador', 'eletronico', 'videogame', 'celular'] },
    { sub: 'Família e filhos', termos: ['fralda', 'brinquedo', 'mesada', 'baba', 'pensao'] },
    { sub: 'Pagamentos e transferências', termos: ['saque', 'pix', 'transferencia', 'ted'] },
  ],
};

const DEFAULT_SUBCATEGORY = 'Outros';

function escapeRE(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Termo vira regex com limites de palavra; espaços aceitam qualquer separador
// (ex.: "ingresso com" casa com "INGRESSO.COM"). Termos longos aceitam plural.
function termRegex(term) {
  const normalized = normalizeText(term).trim();
  const body = normalized.split(/\s+/).map(escapeRE).join('[^a-z0-9]+');
  const plural = normalized.length >= 4 && /[a-z]$/.test(normalized) ? '(?:s|es)?' : '';

  return new RegExp(`(?:^|[^a-z0-9])${body}${plural}(?:[^a-z0-9]|$)`);
}

function compile(entry) {
  const matcher = (weak) => (term) => ({ length: normalizeText(term).length, regex: termRegex(term), weak });

  return {
    ...entry,
    matchers: [
      ...entry.termos.map(matcher(false)),
      ...(entry.fracos || []).map(matcher(true)),
    ],
  };
}

const COMPILED_MERCHANTS = MERCHANTS.map(compile);
const COMPILED_SUBCATEGORIES = Object.fromEntries(
  Object.entries(SUBCATEGORIES).map(([category, subs]) => [normalizeText(category), subs.map(compile)])
);

function longestMatch(entry, normalizedText, { strongOnly = false } = {}) {
  let best = 0;

  for (const matcher of entry.matchers) {
    if (strongOnly && matcher.weak) {
      continue;
    }

    if (matcher.length > best && matcher.regex.test(normalizedText)) {
      best = matcher.length;
    }
  }

  return best;
}

// Estabelecimento com o termo mais longo encontrado (ex.: "uber eats" vence "uber").
function findMerchant(text, { includeWeak = true } = {}) {
  const normalized = normalizeText(text);
  let best = null;
  let weak = null;

  for (const entry of COMPILED_MERCHANTS) {
    const length = longestMatch(entry, normalized);

    if (!length) {
      continue;
    }

    if (entry.fraco) {
      weak = weak && weak.length >= length ? weak : { entry, length };
    } else if (!best || length > best.length) {
      best = { entry, length };
    }
  }

  const found = best || (includeWeak ? weak : null);

  if (!found) {
    return null;
  }

  return {
    assinatura: found.entry.assinatura === true,
    categoria: found.entry.categoria,
    fraco: found.entry.fraco === true,
    nome: found.entry.nome,
    sub: found.entry.sub,
    tamanho: found.length,
  };
}

function findSubcategoryMatch(normalizedText, category, options = {}) {
  const subs = COMPILED_SUBCATEGORIES[normalizeText(category)] || [];
  let best = null;

  for (const entry of subs) {
    const length = longestMatch(entry, normalizedText, options);

    if (length && (!best || length > best.length)) {
      best = { length, sub: entry.sub };
    }
  }

  return best;
}

function findSubcategory(text, category) {
  return findSubcategoryMatch(normalizeText(text), category)?.sub || null;
}

// Categoria sugerida só pelo catálogo (estabelecimento conhecido ou palavra de subcategoria).
function categoryFromCatalog(text, { keywords = true } = {}) {
  const normalized = normalizeText(text);
  const found = findMerchant(normalized, { includeWeak: false });

  if (found) {
    return found.categoria;
  }

  if (!keywords) {
    return null;
  }

  let best = null;

  for (const category of Object.keys(SUBCATEGORIES)) {
    if (category === 'Outros') {
      continue;
    }

    const match = findSubcategoryMatch(normalized, category, { strongOnly: true });

    if (match && (!best || match.length > best.length)) {
      best = { category, length: match.length };
    }
  }

  return best?.category || null;
}

function sameCategory(a, b) {
  return normalizeText(a) === normalizeText(b);
}

// Classifica um gasto já gravado: mantém a categoria e descobre subcategoria e estabelecimento.
function classifyExpense(expense) {
  const category = expense?.cat || 'Outros';
  const normalized = normalizeText(expense?.desc || '');
  const found = findMerchant(normalized);
  const merchantMatchesCategory = Boolean(found && sameCategory(found.categoria, category));
  const keyword = findSubcategoryMatch(normalized, category);
  let sub = null;

  if (merchantMatchesCategory && (!found.fraco || !keyword)) {
    sub = found.sub;
  } else if (keyword) {
    sub = keyword.sub;
  }

  return {
    assinatura: Boolean(found?.assinatura),
    categoria: category,
    estabelecimento: found?.nome || null,
    sub: sub || DEFAULT_SUBCATEGORY,
  };
}

function subcategoriesOf(category) {
  return (SUBCATEGORIES[Object.keys(SUBCATEGORIES).find((key) => sameCategory(key, category))] || [])
    .map((entry) => entry.sub);
}

// Localiza uma subcategoria pelo nome ou por uma palavra dela (ex.: "delivery", "mercado").
function resolveSubcategory(query) {
  const normalized = normalizeText(query).trim();

  if (!normalized) {
    return null;
  }

  for (const [category, subs] of Object.entries(SUBCATEGORIES)) {
    for (const entry of subs) {
      if (normalizeText(entry.sub) === normalized) {
        return { categoria: category, sub: entry.sub };
      }
    }
  }

  let best = null;

  for (const [category, subs] of Object.entries(COMPILED_SUBCATEGORIES)) {
    for (const entry of subs) {
      const length = longestMatch(entry, normalized);

      if (length && (!best || length > best.length)) {
        best = {
          categoria: Object.keys(SUBCATEGORIES).find((key) => normalizeText(key) === category),
          length,
          sub: entry.sub,
        };
      }
    }
  }

  return best ? { categoria: best.categoria, sub: best.sub } : null;
}

module.exports = {
  DEFAULT_SUBCATEGORY,
  MERCHANTS,
  SUBCATEGORIES,
  categoryFromCatalog,
  classifyExpense,
  findMerchant,
  findSubcategory,
  resolveSubcategory,
  subcategoriesOf,
};
