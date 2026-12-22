'use strict';

(() => {
  const TOKEN_KEY = 'salvamoney-painel';
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const TOAST_MS = 12000;
  const CATEGORIES_SHOWN = 7;
  const SVG = 'http://www.w3.org/2000/svg';
  const content = document.getElementById('conteudo');
  const toast = document.getElementById('toast');
  const exit = document.getElementById('sair');
  const state = { mes: null, painel: null, partes: {} };
  const money = new Intl.NumberFormat('pt-BR', { currency: 'BRL', style: 'currency' });
  let toastTimer = null;

  // ─── Texto ───
  const reais = (cents) => money.format(cents / 100).replace(/,00$/, '');
  const semCifrao = (cents) => reais(cents).replace(/^R\$\s*/, '');
  const mesNome = (mes) => MESES[Number(mes.slice(5, 7)) - 1];
  const mesAno = (mes) => `${mesNome(mes)} de ${mes.slice(0, 4)}`;
  const diaMes = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const diaMesAno = (iso) => `${diaMes(iso)}/${iso.slice(0, 4)}`;
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const maiuscula = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  const lista = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}` : items[0] || '');

  // Tudo entra na página como texto, nunca como HTML: nomes de compras vêm de fora.
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);

    Object.entries(props).forEach(([name, value]) => {
      if (name === 'cor') {
        node.dataset.cor = value;
      } else if (name.startsWith('on')) {
        node.addEventListener(name.slice(2), value);
      } else if (name in node) {
        node[name] = value;
      } else {
        node.setAttribute(name, value);
      }
    });
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== ''));

    return node;
  }

  // O bot escreve *assim* o que é negrito no WhatsApp.
  function rich(text) {
    return String(text).split('*').map((piece, index) => (index % 2 ? el('strong', {}, piece) : piece));
  }

  const valor = (text) => el('span', { className: 'valor' }, text);
  const menor = (...text) => el('span', { className: 'menor' }, ...text);
  const marca = (cor) => el('span', { 'aria-hidden': 'true', className: 'marca-cor', cor });

  function secao(titulo, { cor = '', total = '' } = {}, ...children) {
    return el('section', { className: 'secao' },
      el('div', { className: 'secao__titulo' },
        cor ? marca(cor) : null, el('h2', { tabIndex: -1 }, titulo), total ? valor(total) : null),
      ...children);
  }

  function medidor(cor, partes, alvoCents, classe = '') {
    const node = el('div', { 'aria-hidden': 'true', className: `medidor ${classe}`.trim(), cor });

    partes.forEach((cents) => {
      const bar = el('i');

      bar.style.width = `${Math.min(Math.max(cents / Math.max(alvoCents, 1), 0), 1) * 100}%`;
      node.append(bar);
    });

    return node;
  }

  // ─── A cédula ───
  // Linhas de segurança como as do papel-moeda: ondas que se cruzam e, na parte livre, uma rosácea.
  function gravura(comRosacea) {
    const svg = document.createElementNS(SVG, 'svg');
    const draw = (tag, attributes) => {
      const node = document.createElementNS(SVG, tag);

      Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
      svg.append(node);
    };
    const wave = (y, height, half, start) =>
      draw('path', { d: `M${start} ${y}q${half / 2} ${height} ${half} 0${`t${half} 0`.repeat(Math.ceil(1400 / half))}`, 'vector-effect': 'non-scaling-stroke' });

    svg.setAttribute('viewBox', '0 0 1200 100');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    svg.setAttribute('class', 'cedula__gravura');

    for (let height = -84; height <= 84; height += 14) {
      wave(50, height, 60, -40);
      wave(50, height, 60, -10);
    }

    if (comRosacea) {
      for (let angle = 0; angle < 180; angle += 10) {
        draw('ellipse', { cx: 600, cy: 50, rx: 42, ry: 17, transform: `rotate(${angle} 600 50)`, 'vector-effect': 'non-scaling-stroke' });
      }
    }

    return svg;
  }

  function cedula(partes) {
    const node = el('div', { 'aria-hidden': 'true', className: 'cedula' });

    partes.forEach(({ cents, parte }) => {
      const piece = el('div', { className: 'cedula__parte', cor: parte });

      piece.append(gravura(parte === 'livre'));
      // Começa no tamanho anterior e cresce até o novo: dá para ver o que a revisão devolveu.
      piece.style.flexGrow = state.partes[parte] || cents;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        piece.style.flexGrow = cents;
      }));
      node.append(piece);
    });
    state.partes = Object.fromEntries(partes.map(({ cents, parte }) => [parte, cents]));

    return node;
  }

  function semSaldo({ bancoFalhou }) {
    return el('section', { className: 'sobra' },
      el('h1', { className: 'sobra__frase' }, 'Quanto sobra até o próximo salário?'),
      cedula([{ cents: 1, parte: 'neutra' }]),
      el('div', {},
        bancoFalhou ? el('p', {}, 'Não consegui falar com o banco agora.') : null,
        el('p', {}, 'Para calcular, mande um destes dados ao SalvaMoney no WhatsApp e atualize esta página:'),
        el('ul', { className: 'exemplos' },
          el('li', {}, el('strong', {}, 'recebo 3000 todo dia 5'), menor('quanto e quando você recebe')),
          el('li', {}, el('strong', {}, 'meu saldo é 1000'), menor('quanto tem na conta hoje')))));
  }

  function sobra(livre) {
    if (livre.faltaDado) {
      return semSaldo(livre);
    }

    const partes = [...(livre.livreCents > 0 ? [{ cents: livre.livreCents, nome: 'Livre', parte: 'livre' }] : []), ...livre.partes];

    return el('section', { className: `sobra${livre.livreCents < 0 ? ' sobra--falta' : ''}` },
      el('h1', { className: 'sobra__frase' }, ...rich(livre.titulo)),
      partes.length ? cedula(partes) : null,
      el('ul', { className: 'legenda' }, partes.map(({ cents, nome, parte }) => el('li', {}, marca(parte), nome, valor(reais(cents))))),
      livre.ritmo ? el('p', {}, ...rich(livre.ritmo)) : null,
      el('div', {},
        livre.contas.length ? el('details', {},
          el('summary', {}, `O que já tem destino (${livre.contas.length})`),
          el('ul', { className: 'linhas' }, livre.contas.map(conta))) : null,
        livre.dicas.map((dica) => el('p', { className: 'menor' }, ...rich(dica))),
        livre.dicas.some((dica) => dica.includes('*')) ? el('p', { className: 'menor' }, 'O que está em negrito você manda no WhatsApp.') : null));
  }

  function conta({ atrasada, cents, data, guardar, nome, parte }) {
    return el('li', {},
      el('span', {}, marca(parte), ' ', nome,
        menor(guardar ? 'para guardar' : `vence em ${diaMes(data)}`, atrasada ? el('strong', { className: 'alerta' }, ' ⚠ venceu e não achei o pagamento') : '')),
      valor(reais(cents)));
  }

  // ─── Revisar ───
  function caso({ id, linhas, opcoes, titulo }) {
    return el('li', { className: 'caso' },
      el('h3', {}, titulo),
      el('ul', {}, linhas.map((linha) => el('li', {}, ...rich(linha)))),
      el('div', { className: 'caso__acoes' }, opcoes.map(({ acao, alvo, texto }) =>
        el('button', { onclick: () => agir({ acao, alvo, id, tipo: 'revisar' }), type: 'button' }, texto))));
  }

  function lugar({ cents, chave, compras, nome }, categorias) {
    const nova = el('input', {
      'aria-label': `Nome da categoria nova para ${nome}`, autocomplete: 'off', hidden: true, maxLength: 30, placeholder: 'Nome da categoria', required: false,
    });
    const escolha = el('select', {
      'aria-label': `Categoria de ${nome}`,
      onchange: () => {
        nova.hidden = escolha.value !== '+';
        nova.required = !nova.hidden;

        if (!nova.hidden) {
          nova.focus();
        }
      },
      required: true,
    },
    el('option', { disabled: true, selected: true, value: '' }, 'Escolher categoria'),
    categorias.map((categoria) => el('option', { value: categoria }, categoria === 'Outros' ? 'Deixar em Outros' : categoria)),
    el('option', { value: '+' }, 'Criar outra…'));

    return el('form', {
      className: 'lugar',
      onsubmit: (event) => {
        event.preventDefault();
        agir({ categoria: nova.hidden ? escolha.value : nova.value, chave, nova: !nova.hidden, tipo: 'categoria' });
      },
    },
    el('p', { className: 'lugar__nome' }, el('span', {}, el('strong', {}, nome), ' ', menor(plural(compras, 'compra', 'compras'))), valor(reais(cents))),
    escolha, el('button', { className: 'principal', type: 'submit' }, 'Salvar'), nova);
  }

  function revisar({ categorias, revisar: casos, semCategoria }) {
    if (!casos.length && !semCategoria.length) {
      return secao('Para revisar', {}, el('p', {}, 'Nada pendente. Compra repetida ou sem categoria aparece aqui.'));
    }

    return secao('Para revisar', { total: plural(casos.length + semCategoria.length, 'item', 'itens') },
      casos.length ? el('ul', {}, casos.map(caso)) : null,
      semCategoria.length ? el('div', {},
        el('h3', {}, 'Compras sem categoria'),
        el('p', { className: 'menor' }, 'Escolha uma vez. As próximas compras no mesmo lugar já entram certas.'),
        semCategoria.map((item) => lugar(item, categorias))) : null);
  }

  // ─── Parcelas ───
  function parcelas({ depois, meses, totalCents }) {
    if (!totalCents) {
      return secao('Próximas parcelas', { cor: 'cartao' }, el('p', {}, 'Nenhuma parcela pela frente.'));
    }

    const maior = Math.max(...meses.map(({ cents }) => cents), 1);
    const itens = el('ul', { className: 'linhas' });
    const titulo = el('h3', { 'aria-live': 'polite' });
    const botoes = meses.map(({ cents, mes }) => {
      const barra = el('i', { cor: 'cartao' });

      barra.style.height = `${(cents / maior) * 82}%`;

      return el('button', {
        'aria-label': `${mesAno(mes)}: ${reais(cents)}`, className: 'mes', onclick: () => abrir(mes), type: 'button',
      },
      el('span', { className: 'mes__barra' }, semCifrao(cents), barra),
      el('span', { className: 'mes__nome' }, mesNome(mes).slice(0, 3)));
    });

    function abrir(mes) {
      const escolhido = meses.find((item) => item.mes === mes) || meses.find(({ cents }) => cents > 0) || meses[0];

      state.mes = escolhido.mes;
      botoes.forEach((botao, index) => botao.setAttribute('aria-pressed', String(meses[index] === escolhido)));
      titulo.textContent = `${maiuscula(mesAno(escolhido.mes))}: ${reais(escolhido.cents)}`;
      itens.replaceChildren(...(escolhido.itens.length
        ? escolhido.itens.map(({ cents, fim, nome, numero, total }) => el('li', {},
          el('span', {}, nome, menor(numero && total ? `${numero} de ${total}, ` : '', fim === escolhido.mes ? 'última parcela' : `termina em ${mesAno(fim)}`)),
          valor(reais(cents))))
        : [el('li', {}, 'Nenhuma parcela a pagar neste mês.')]));
    }

    abrir(state.mes);

    return secao('Próximas parcelas', { cor: 'cartao', total: reais(totalCents) },
      el('div', { 'aria-label': 'Parcelas por mês, em reais', className: 'meses', role: 'group' }, botoes),
      el('div', {}, titulo, itens),
      depois ? el('p', { className: 'menor' }, `Depois disso ainda faltam ${reais(depois.cents)}, até ${mesAno(depois.ate)}.`) : null);
  }

  // ─── Metas ───
  function meta({ alvoCents, detalhe = [], nome, partes, pessoas = [], totalCents }, cor) {
    return el('li', { className: 'item' },
      el('div', { className: 'item__topo' }, marca(cor), el('h3', {}, nome), valor(`${reais(totalCents)} de ${reais(alvoCents)}`)),
      medidor(cor, partes || [totalCents], alvoCents),
      pessoas.length > 1 ? el('ul', { className: 'pessoas', cor: 'meta' }, pessoas.map(({ cents, eu, nome: pessoa }, index) =>
        el('li', {}, el('i', { 'aria-hidden': 'true', className: index ? 'pessoa--outra' : '' }), `${eu ? 'Você' : pessoa} ${reais(cents)}`))) : null,
      detalhe.filter(Boolean).length ? el('p', { className: 'menor' }, detalhe.filter(Boolean).join(' ')) : null);
  }

  function metaComNome({ alvoCents, esperando, faltaCents, nome, pessoas, porMesCents, prazo, totalCents }) {
    const ordem = [...pessoas].sort((a, b) => Number(b.eu) - Number(a.eu));

    return meta({
      alvoCents,
      detalhe: [
        faltaCents > 0 ? `Faltam ${reais(faltaCents)}${prazo && porMesCents ? `: ${reais(porMesCents)} por mês até ${diaMesAno(prazo)}` : ''}.` : 'Meta alcançada! 🎉',
        esperando.length ? `Esperando ${lista(esperando)} aceitar o convite.` : '',
      ],
      nome,
      partes: ordem.map(({ cents }) => cents),
      pessoas: ordem,
      totalCents,
    }, 'meta');
  }

  function metaAnual({ alvoCents, atrasada, faltaNoMesCents, nome, totalCents, vence }) {
    return meta({
      alvoCents,
      detalhe: [
        atrasada ? `⚠ Venceu em ${diaMesAno(vence)}.` : `Vence em ${diaMesAno(vence)}.`,
        faltaNoMesCents > 0 ? `Guarde ${reais(faltaNoMesCents)} neste mês.` : totalCents < alvoCents ? 'A parte deste mês já está guardada.' : 'Valor completo guardado.',
      ],
      nome,
      totalCents,
    }, 'anuais');
  }

  function metas({ anuais, comNome, mes }) {
    if (!anuais.length && !comNome.length && !mes) {
      return secao('Metas', {},
        el('p', {}, 'Nenhuma meta ainda. Para criar, mande no WhatsApp:'),
        el('ul', { className: 'exemplos' },
          el('li', {}, el('strong', {}, 'criar meta viagem 5000 até dezembro'), menor('sozinho ou com mais alguém')),
          el('li', {}, el('strong', {}, 'quanto devo guardar?'), menor('uma sugestão pelo seu salário'))));
    }

    return secao('Metas', {}, el('ul', {},
      mes ? meta({ ...mes, detalhe: [mes.totalCents >= mes.alvoCents ? 'Meta do mês batida! 🎉' : `Faltam ${reais(mes.alvoCents - mes.totalCents)}.`], nome: 'Guardar neste mês' }, 'meta') : null,
      comNome.map(metaComNome),
      anuais.map(metaAnual)));
  }

  // ─── Assinaturas e gastos ───
  function recorrente({ antesCents, cents, dia, nome, varia }) {
    const mudou = antesCents ? `${cents > antesCents ? '▲ subiu' : '▼ caiu'} de ${reais(antesCents)}` : '';

    return el('li', {},
      el('span', {}, nome, menor(dia ? `todo dia ${dia}` : 'todo mês', varia ? ', valor varia' : '',
        mudou ? el('strong', { className: cents > antesCents ? 'alerta' : '' }, ` ${mudou}`) : '')),
      valor(reais(cents)));
  }

  function assinaturas(itens) {
    const fixas = itens.filter(({ grupo }) => grupo === 'assinatura');
    const contas = itens.filter(({ grupo }) => grupo !== 'assinatura');
    const total = fixas.reduce((soma, { cents }) => soma + cents, 0);

    if (!itens.length) {
      return secao('Assinaturas', {}, el('p', {}, 'Nenhuma encontrada. O bot reconhece uma assinatura quando a cobrança se repete por alguns meses.'));
    }

    return secao('Assinaturas', { total: total ? `${reais(total)} por mês` : '' },
      fixas.length
        ? el('div', {}, el('p', { className: 'menor' }, `São ${reais(total * 12)} por ano.`), el('ul', { className: 'linhas' }, fixas.map(recorrente)))
        : el('p', {}, 'Nenhuma assinatura encontrada.'),
      contas.length ? el('details', {},
        el('summary', {}, `Outros gastos que se repetem (${contas.length})`), el('ul', { className: 'linhas' }, contas.map(recorrente))) : null);
  }

  function gastos({ categorias, mes, totalCents }) {
    const titulo = `Gastos de ${mesNome(mes)}`;

    if (!categorias.length) {
      return secao(titulo, {}, el('p', {}, 'Nada anotado ainda neste mês.'));
    }

    const cabe = categorias.length <= CATEGORIES_SHOWN + 1;
    const maiores = cabe ? categorias : categorias.slice(0, CATEGORIES_SHOWN);
    const resto = cabe ? [] : categorias.slice(CATEGORIES_SHOWN);
    const linhas = [...maiores, ...(resto.length
      ? [{ cents: resto.reduce((soma, { cents }) => soma + cents, 0), nome: `Mais ${resto.length} categorias` }] : [])];
    const maior = Math.max(...linhas.map(({ cents }) => cents));

    return secao(titulo, { total: reais(totalCents) }, el('ul', {}, linhas.map(({ cents, nome }) => el('li', { className: 'item item--junto' },
      el('div', { className: 'item__topo' }, nome, valor(reais(cents))), medidor('neutra', [cents], maior, 'medidor--fino')))));
  }

  // ─── Página ───
  function render(painel) {
    const abertos = new Set([...content.querySelectorAll('details[open] summary')].map(({ textContent }) => textContent.replace(/ \(.*/, '')));
    const hora = new Date(painel.atualizadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

    state.painel = painel;
    exit.hidden = false;
    document.querySelector('.marca').textContent = painel.nome ? `SalvaMoney de ${painel.nome}` : 'SalvaMoney';
    content.replaceChildren(
      sobra(painel.livre),
      el('div', { className: 'secoes' },
        el('div', { className: 'coluna' }, revisar(painel), parcelas(painel.parcelas)),
        el('div', { className: 'coluna' }, metas(painel.metas), assinaturas(painel.assinaturas), gastos(painel.gastos))),
      el('footer', { className: 'rodape' },
        el('p', { className: 'menor' }, `Atualizado às ${hora}. O link vale por 2 horas.`),
        el('button', { onclick: () => carregar(), type: 'button' }, 'Atualizar')),
    );
    content.querySelectorAll('details').forEach((node) => {
      node.open = abertos.has(node.querySelector('summary').textContent.replace(/ \(.*/, ''));
    });
  }

  function aviso(titulo, texto, botao = null) {
    exit.hidden = true;
    content.replaceChildren(el('div', { className: 'recado', role: 'status' }, el('h1', {}, titulo), el('p', {}, ...rich(texto)), botao));
  }

  function fechado(titulo) {
    guardar('');
    toast.hidden = true;
    aviso(titulo, 'Mande *painel* ao SalvaMoney no WhatsApp e toque no link que ele enviar.');
  }

  function avisar(mensagem, desfazer = null) {
    clearTimeout(toastTimer);
    toast.replaceChildren(el('p', {}, ...rich(mensagem)),
      desfazer ? el('button', { onclick: () => agir({ de: desfazer, tipo: 'desfazer' }), type: 'button' }, 'Desfazer') : '');
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, TOAST_MS);
  }

  // ─── Dados ───
  // O segredo do link sai da barra de endereço e fica só nesta aba.
  function guardar(token) {
    state.token = token;

    try {
      if (token) {
        sessionStorage.setItem(TOKEN_KEY, token);
      } else {
        sessionStorage.removeItem(TOKEN_KEY);
      }
    } catch {
      // Sem armazenamento, o painel funciona até a aba ser recarregada.
    }
  }

  function lerSegredo() {
    const token = location.hash.slice(1);

    if (/^[\w-]{43}$/.test(token)) {
      history.replaceState(null, '', location.pathname);

      return token;
    }

    try {
      return sessionStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  async function pedir(method, body) {
    const response = await fetch('/api/painel', {
      body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: `Bearer ${state.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      method,
    });

    if (response.status === 401) {
      return null;
    }

    if (!response.ok) {
      throw new Error(String(response.status));
    }

    return await response.json();
  }

  async function ocupado(work) {
    content.setAttribute('aria-busy', 'true');
    content.querySelectorAll('button, select, input').forEach((node) => {
      node.disabled = true;
    });

    try {
      return await work();
    } finally {
      content.removeAttribute('aria-busy');
      content.querySelectorAll('button, select, input').forEach((node) => {
        node.disabled = false;
      });
    }
  }

  async function carregar() {
    await ocupado(async () => {
      try {
        const data = await pedir('GET');

        if (data) {
          render(data.painel);
        } else {
          fechado('Este link não vale mais.');
        }
      } catch {
        if (state.painel) {
          avisar('Não consegui atualizar. Confira sua internet e tente de novo.');
        } else {
          aviso('Não consegui abrir o painel.', 'Confira sua internet e tente de novo.',
            el('button', { className: 'principal', onclick: () => carregar(), type: 'button' }, 'Tentar de novo'));
        }
      }
    });
  }

  async function agir(body) {
    await ocupado(async () => {
      try {
        const data = await pedir('POST', body);

        if (!data) {
          fechado('Este link não vale mais.');

          return;
        }

        render(data.painel);
        avisar(data.mensagem, data.desfazer);
        content.querySelector('.secoes h2').focus({ preventScroll: true });
      } catch {
        avisar('Não consegui salvar. Nada mudou. Tente de novo.');
      }
    });
  }

  exit.addEventListener('click', async () => {
    try {
      await pedir('DELETE');
      fechado('Painel fechado.');
    } catch {
      avisar('Não consegui fechar o painel. Tente de novo.');
    }
  });
  // Tocar em um link novo com a aba já aberta só troca o que vem depois do "#".
  window.addEventListener('hashchange', iniciar);

  function iniciar() {
    guardar(lerSegredo());

    if (state.token) {
      carregar();
    } else {
      fechado('Peça o link do painel.');
    }
  }

  iniciar();
})();
