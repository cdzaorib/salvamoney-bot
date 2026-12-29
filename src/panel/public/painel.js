'use strict';

(() => {
  const TOKEN_KEY = 'salvamoney-painel';
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const TOAST_MS = 12000;
  const CATEGORIES_SHOWN = 7;
  const content = document.getElementById('conteudo');
  const toast = document.getElementById('toast');
  const exit = document.getElementById('sair');
  const state = { mes: null, painel: null, partes: {}, view: 'overview', agents: {}, epoch: 0, token: '', chatAvailable: false, chat: [], chatBusy: false, chatDraft: '', chatError: '' };
  const nav = document.getElementById('navigation');
  const sidebarBottom = document.getElementById('sidebar-bottom');
  const actions = document.getElementById('topo-actions');
  const refresh = document.getElementById('refresh');
  const chatNav = document.getElementById('chat-nav');
  const syncInfo = document.getElementById('sync-info');
  const reviewCount = document.getElementById('review-count');
  const userLabel = document.getElementById('user-label');
  const pageLabel = document.getElementById('page-label');
  const VIEWS = {
    overview: 'Visão geral', spending: 'Gastos', commitments: 'Compromissos', goals: 'Metas',
    agents: 'Agentes', chat: 'Assistente', review: 'Revisar',
  };
  const AGENTS = [
    { id: 'orcamento', symbol: '↗', name: 'Orçamento', desc: 'Entenda quanto sobra e o que já está comprometido.' },
    { id: 'parcelas', symbol: '▤', name: 'Parcelas', desc: 'Veja o peso das compras nos próximos meses.' },
    { id: 'metas', symbol: '◎', name: 'Metas', desc: 'Acompanhe o progresso e organize seus objetivos.' },
    { id: 'recorrencias', symbol: '↺', name: 'Assinaturas', desc: 'Confira despesas recorrentes e mudanças de preço.' },
    { id: 'revisao', symbol: '✓', name: 'Conciliação', desc: 'Encontre lançamentos que precisam da sua atenção.' },
  ];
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

  // Distribuição do dinheiro com segmentos proporcionais.
  function cedula(partes) {
    const node = el('div', { 'aria-hidden': 'true', className: 'cedula' });

    partes.forEach(({ cents, parte }) => {
      const piece = el('div', { className: 'cedula__parte', cor: parte });

      // Começa no tamanho anterior e cresce até o novo: dá para ver o que a revisão devolveu.
      piece.style.flexGrow = Math.max(0, state.partes[parte] ?? 0);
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

  function gastos({ categorias, mes, totalCents }, full = false) {
    const titulo = `Gastos de ${mesNome(mes)}`;

    if (!categorias.length) {
      return secao(titulo, {}, el('p', {}, 'Nada anotado ainda neste mês.'));
    }

    const cabe = full || categorias.length <= CATEGORIES_SHOWN + 1;
    const maiores = cabe ? categorias : categorias.slice(0, CATEGORIES_SHOWN);
    const resto = cabe ? [] : categorias.slice(CATEGORIES_SHOWN);
    const linhas = [...maiores, ...(resto.length
      ? [{ cents: resto.reduce((soma, { cents }) => soma + cents, 0), nome: `Mais ${resto.length} categorias` }] : [])];
    const maior = Math.max(...linhas.map(({ cents }) => cents));

    return secao(titulo, { total: reais(totalCents) }, el('ul', {}, linhas.map(({ cents, nome }) => el('li', { className: 'item item--junto' },
      el('div', { className: 'item__topo' }, nome, valor(reais(cents))), medidor('neutra', [cents], maior, 'medidor--fino')))));
  }

  // ─── Visões e agentes ───
  function metric(label, amount, subtitle, icon) {
    return el('article', { className: 'metric-card' },
      el('span', { className: 'metric-icon', 'aria-hidden': 'true' }, icon),
      el('p', { className: 'metric-label' }, label),
      el('p', { className: 'metric-value' }, amount),
      el('p', { className: 'metric-sub' }, subtitle));
  }

  function metrics(painel) {
    const { gastos: dados, parcelas: futuras } = painel;
    const pending = painel.revisar.length + painel.semCategoria.length;
    return el('div', { className: 'metrics' },
      metric('Gastos do mês', reais(dados.totalCents), 'Despesas pagas registradas', '↕'),
      metric('Parcelas futuras', reais(futuras.totalCents), 'Até 24 meses à frente', '▤'),
      metric('Para revisar', String(pending), pending ? 'Aguardando sua confirmação' : 'Nenhuma pendência', '✓'));
  }

  function pageHeading(title, subtitle, period) {
    return el('div', { className: 'page-heading' },
      el('div', {}, el('h1', {}, title), subtitle ? el('p', { className: 'menor' }, subtitle) : null),
      period ? el('span', { className: 'period' }, period) : null);
  }

  function go(view) {
    if (!state.painel || !Object.hasOwn(VIEWS, view) || (view === 'chat' && !state.chatAvailable)) return;
    state.view = view;
    render(state.painel, true);
  }

  function insightCard(painel) {
    const pending = painel.revisar.length + painel.semCategoria.length;
    return el('article', { className: 'insight-card' },
      el('div', { className: 'agent-card-head' },
        el('span', { className: 'agent-symbol', 'aria-hidden': 'true' }, '✳'),
        el('div', {}, el('h2', {}, 'Agentes financeiros'), el('p', { className: 'menor' }, 'Análises sob demanda'))),
      el('p', {}, pending
        ? el('span', {}, el('strong', {}, plural(pending, 'item', 'itens')), ' para revisar. A análise de conciliação ajuda a organizar os registros.')
        : 'Explore seu orçamento, metas, parcelas e assinaturas com os dados atuais.'),
      el('button', { type: 'button', className: 'principal', onclick: () => go('agents') }, 'Abrir agentes'));
  }

  function simulator(painel) {
    const amount = el('input', { type: 'number', min: '0.01', max: '100000000', step: '0.01', value: '1000', inputMode: 'decimal' });
    const count = el('input', { type: 'number', min: '1', max: '72', step: '1', value: '6', inputMode: 'numeric' });
    const total = el('input', { type: 'number', min: '0.01', max: '100000000', step: '0.01', placeholder: 'Mesmo valor, se sem juros', inputMode: 'decimal' });
    const results = el('div', { className: 'sim-results', 'aria-live': 'polite' });
    function compute() {
      const result = SalvaPainelMath.simulatePurchase(amount.value, count.value, total.value);
      if (!result) {
        results.replaceChildren(el('p', { className: 'alerta' }, 'Informe valores positivos, até duas casas decimais e um número inteiro de parcelas entre 1 e 72.'));
        return;
      }
      const { cash: price, total: installmentTotal, payments } = result;
      const first = payments[0];
      const available = painel.livre.faltaDado ? null : painel.livre.livreCents;
      const row = (label, value) => el('div', { className: 'item__topo' }, label, valor(value));
      const projection = painel.parcelas.meses.slice(0, Math.min(payments.length, 6)).map((month, i) =>
        row(maiuscula(mesNome(month.mes)), reais(month.cents + payments[i])));
      results.replaceChildren(
        row('Primeira parcela', reais(first)),
        row('Total parcelado', reais(installmentTotal)),
        row(installmentTotal >= price ? 'Custo extra vs. à vista' : 'Desconto vs. à vista', reais(Math.abs(installmentTotal - price))),
        available === null ? el('p', { className: 'menor' }, 'Sem saldo livre calculado, não é possível estimar o impacto à vista.')
          : el('div', { className: 'agent-result' }, el('span', { className: 'menor' }, 'Saldo livre após pagamento à vista, se feito agora'),
            el('p', { className: 'sim-result-total' + (available - price < 0 ? ' alerta' : '') }, reais(available - price))),
        el('h3', {}, 'Parcelas do cenário + parcelas já registradas'),
        ...projection,
        el('p', { className: 'menor' }, 'Simulação local, assumindo primeira cobrança no mês atual. Não considera novas receitas, outras despesas nem o fechamento real do cartão. Não registra compras. As parcelas existentes incluem apenas o que ainda está previsto no painel.'));
    }
    [amount, count, total].forEach((node) => node.addEventListener('input', compute));
    compute();
    return el('section', { className: 'simulator' },
      el('h2', {}, 'Simular uma compra'),
      el('p', { className: 'menor' }, 'Compare o valor à vista com o total parcelado informado por você.'),
      el('div', { className: 'sim-fields' },
        el('label', {}, 'À vista (R$)', amount),
        el('label', {}, 'Nº de parcelas', count),
        el('label', {}, 'Total parcelado (R$)', total)),
      results);
  }

  function transactionList(data) {
    const search = el('input', { type: 'search', placeholder: 'Buscar nome ou categoria', 'aria-label': 'Buscar transação' });
    const filter = el('select', { 'aria-label': 'Filtrar por situação' },
      el('option', { value: 'todas' }, 'Todas'), el('option', { value: 'pago' }, 'Pagas'), el('option', { value: 'pendente' }, 'Pendentes'));
    const output = el('div', { className: 'column-stack', 'aria-live': 'polite' });
    let page = 0;
    const PAGE_SIZE = 15;
    function draw() {
      const term = String(search.value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
      const normalize = (x) => String(x).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
      const matches = data.itens.filter((item) => (filter.value === 'todas' || item.status === filter.value)
        && normalize(item.nome + ' ' + item.categoria).includes(term));
      const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
      page = Math.min(page, pages - 1);
      const slice = matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      output.replaceChildren(
        slice.length ? el('ul', { className: 'linhas transactions' }, slice.map((item) =>
          el('li', {}, el('span', {},
            el('strong', {}, item.nome), menor(diaMes(item.data) + ' · ' + item.categoria, item.status === 'pendente' ? ' · Pendente' : ' · Pago')),
            valor(reais(item.cents))))) : el('p', { className: 'menor' }, 'Nenhuma transação corresponde ao filtro.'),
        el('div', { className: 'pager' }, el('p', { className: 'menor' }, plural(matches.length, 'registro', 'registros') + ' · Página ' + (page + 1) + ' de ' + pages),
          el('div', {},
            el('button', { type: 'button', disabled: page === 0, onclick: () => { page--; draw(); } }, 'Anterior'),
            el('button', { type: 'button', disabled: page + 1 >= pages, onclick: () => { page++; draw(); } }, 'Próxima'))));
    }
    [search, filter].forEach((node) => node.addEventListener('input', () => { page = 0; draw(); }));
    draw();
    return secao('Lançamentos do mês', { total: plural(data.total, 'registro', 'registros') },
      el('div', { className: 'transaction-filters' }, search, filter),
      data.itens.length < data.total ? el('p', { className: 'menor' }, 'Mostrando até os 500 lançamentos mais recentes deste mês.') : null,
      output);
  }

  function detailedSpending(painel) {
    const search = el('input', { type: 'search', placeholder: 'Buscar categoria', 'aria-label': 'Buscar categoria' });
    const list = el('div');
    function filter() {
      const normalize = (value) => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
      const term = normalize(search.value);
      const matches = painel.gastos.categorias.filter(({ nome }) => normalize(nome).includes(term));
      if (term && !matches.length) {
        list.replaceChildren(el('p', { className: 'menor' }, 'Nenhuma categoria encontrada.'));
      } else {
        const totalCents = matches.reduce((sum, item) => sum + item.cents, 0);
        list.replaceChildren(gastos({ ...painel.gastos, categorias: matches, totalCents }, true));
      }
    }
    search.addEventListener('input', filter);
    filter();
    return el('div', { className: 'column-stack' }, search, list,
      painel.transacoes ? transactionList(painel.transacoes) : el('p', { className: 'menor' }, 'Valores de despesas pagas no mês atual. O detalhamento individual ainda não foi disponibilizado pelo backend.'));
  }

  function agentResult(result) {
    return el('div', { className: 'agent-result', role: 'status' },
      el('h3', {}, result.titulo),
      el('ul', { className: 'agent-facts' }, (result.fatos || []).map(({ rotulo, valor: v, unidade }) =>
        el('li', {}, el('span', {}, rotulo), valor(unidade === 'centavos' ? reais(v) : String(v))))),
      el('p', {}, result.analise),
      el('p', { className: 'menor' }, (result.modo === 'ia' ? 'Análise por IA · números calculados pelo SalvaMoney' : 'Análise local · sem envio de dados à IA') + (result.atualizadoEm ? ' · ' + new Date(result.atualizadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '')));
  }

  function agentsView() {
    return el('div', { className: 'agent-grid' }, AGENTS.map((agent) => {
      const current = state.agents[agent.id];
      return el('article', { className: 'agent-card' },
        el('div', { className: 'agent-card-head' },
          el('span', { className: 'agent-symbol', 'aria-hidden': 'true' }, agent.symbol),
          el('div', { className: 'agent-head-info' }, el('h2', {}, agent.name), el('p', { className: 'agent-state' }, 'Sob demanda · somente leitura'))),
        el('p', { className: 'menor' }, agent.desc),
        el('button', { type: 'button', className: 'principal', disabled: current?.loading === true, onclick: () => runAgent(agent.id) },
          current?.loading ? 'Analisando…' : current?.resultado ? 'Analisar novamente' : 'Analisar agora'),
        current?.resultado ? agentResult(current.resultado) : null,
        current?.erro ? el('p', { className: 'alerta', role: 'status' }, current.erro) : null);
    }));
  }

  function chatView() {
    const input = el('textarea', { rows: 3, maxLength: 2000, placeholder: 'Ex.: quanto gastei este mês?', 'aria-label': 'Mensagem ao SalvaMoney',
      value: state.chatDraft, disabled: state.chatBusy, oninput: (event) => { state.chatDraft = event.target.value; } });
    const log = el('div', { role: 'log', className: 'chat-log', 'aria-live': 'polite' },
      ...state.chat.map(({ role, text }) => el('div', { className: 'chat-message chat-' + role },
        el('p', { className: 'chat-role' }, role === 'user' ? 'Você' : 'SalvaMoney'),
        el('p', {}, ...rich(text)))),
      state.chatBusy ? el('p', { role: 'status', className: 'menor' }, 'SalvaMoney está respondendo…') : null);
    if (!state.chat.length) {
      log.append(el('div', { className: 'chat-empty' }, el('span', { className: 'agent-symbol', 'aria-hidden': 'true' }, '✳'),
        el('h2', {}, 'Como posso ajudar?'),
        el('div', { className: 'chat-prompts' }, ...['Quanto posso gastar?', 'Qual é minha situação financeira?', 'Quanto tenho em parcelas?'].map(text =>
          el('button', { type: 'button', onclick: () => { input.value = state.chatDraft = text; input.focus(); } }, text)))));
    }
    return el('section', { className: 'chat-panel' }, log,
      state.chatError ? el('p', { className: 'alerta', role: 'status' }, state.chatError) : null,
      el('form', { className: 'chat-form', onsubmit: (event) => { event.preventDefault(); sendChat(input.value); } },
        input, el('button', { type: 'submit', className: 'principal', disabled: state.chatBusy }, 'Enviar')),
      el('p', { className: 'menor' }, 'Conversas exibidas nesta aba. Confirme ações financeiras antes de executá-las; o backend controla as permissões.'));
  }

  async function sendChat(value) {
    const mensagem = String(value || '').trim();
    if (!state.chatAvailable || state.chatBusy || !mensagem || mensagem.length > 2000 || !globalThis.crypto?.randomUUID) return;
    const epoch = state.epoch;
    state.chat.push({ role: 'user', text: mensagem });
    state.chatDraft = '';
    state.chatError = '';
    state.chatBusy = true;
    render(state.painel);
    let replied = false;
    try {
      const response = await pedir('POST', { mensagem, id: crypto.randomUUID() }, '/api/painel/chat');
      if (epoch !== state.epoch) return;
      if (!response) return fechado('Este link não vale mais.');
      state.chat.push({ role: 'assistant', text: response.resposta });
      replied = true;
    } catch {
      if (epoch !== state.epoch) return;
      state.chatError = 'Não foi possível confirmar a resposta. Se pediu um registro, atualize o painel e confira antes de reenviar.';
    } finally {
      if (epoch === state.epoch) {
        state.chatBusy = false;
        if (state.painel && state.view === 'chat') render(state.painel);
        if (replied) await carregar();
      }
    }
  }

  function render(painel, navigate = false) {
    const abertos = new Set([...content.querySelectorAll('details[open] summary')].map(({ textContent }) => textContent.replace(/ \(.*/, '')));
    const hora = new Date(painel.atualizadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const pending = painel.revisar.length + painel.semCategoria.length;
    const period = maiuscula(mesAno(painel.gastos.mes));
    state.painel = painel;
    nav.hidden = sidebarBottom.hidden = actions.hidden = exit.hidden = false;
    userLabel.textContent = painel.nome ? painel.nome + ' · Minha conta' : 'Minha conta';
    pageLabel.textContent = VIEWS[state.view];
    syncInfo.textContent = 'Atualizado às ' + hora;
    chatNav.hidden = !state.chatAvailable;
    reviewCount.hidden = pending === 0;
    reviewCount.textContent = String(pending);
    nav.querySelectorAll('[data-view]').forEach((button) => {
      if (button.dataset.view === state.view) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    let view;
    switch (state.view) {
      case 'spending':
        view = [pageHeading('Seus gastos', 'Acompanhe a distribuição das despesas pagas.', period), detailedSpending(painel), assinaturas(painel.assinaturas)];
        break;
      case 'commitments':
        view = [pageHeading('Compromissos', 'Planeje os próximos pagamentos.'), el('div', { className: 'dashboard-grid' },
          el('div', { className: 'column-stack' }, parcelas(painel.parcelas), simulator(painel)),
          el('div', { className: 'column-stack' }, sobra(painel.livre), assinaturas(painel.assinaturas)))];
        break;
      case 'goals':
        view = [pageHeading('Suas metas', 'Acompanhe o que já reservou e o que falta.'), metas(painel.metas)];
        break;
      case 'chat':
        view = [pageHeading('Assistente', 'Converse com a mesma conta do SalvaMoney.'), chatView()];
        break;
      case 'agents':
        view = [pageHeading('Agentes financeiros', 'Análises dos dados atuais. A IA é usada apenas quando autorizada e disponível. Nenhum agente altera suas finanças.'), agentsView()];
        break;
      case 'review':
        view = [pageHeading('Revisar lançamentos', 'Corrija duplicatas e ensine suas categorias ao SalvaMoney.'), revisar(painel)];
        break;
      default:
        view = [pageHeading(painel.nome ? 'Olá, ' + painel.nome + '.' : 'Sua visão financeira', 'Entenda seu dinheiro e planeje o próximo passo.', period),
          metrics(painel),
          el('div', { className: 'dashboard-grid' },
            el('div', { className: 'column-stack' }, sobra(painel.livre), gastos(painel.gastos), parcelas(painel.parcelas)),
            el('div', { className: 'column-stack' }, insightCard(painel), metas(painel.metas), revisar(painel), assinaturas(painel.assinaturas)))];
    }
    content.replaceChildren(el('div', { className: 'page-view' }, ...view),
      el('footer', { className: 'rodape' }, el('p', { className: 'menor' }, 'Atualizado às ' + hora + ' · Link pessoal válido por 2 horas. Não compartilhe.')));
    content.querySelectorAll('details').forEach((node) => {
      node.open = abertos.has(node.querySelector('summary').textContent.replace(/ \(.*/, ''));
    });
    if (navigate) {
      content.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  async function runAgent(id) {
    if (busy || !state.painel || state.agents[id]?.loading) return;
    const epoch = state.epoch;
    state.agents[id] = { loading: true };
    render(state.painel);
    try {
      const data = await pedir('POST', { agente: id }, '/api/painel/agentes');
      if (epoch !== state.epoch) return;
      if (!data) return fechado('Este link não vale mais.');
      state.agents[id] = { resultado: data };
    } catch {
      if (epoch !== state.epoch) return;
      state.agents[id] = { erro: 'Não consegui executar a análise. Tente novamente.' };
    }
    if (epoch === state.epoch && state.view === 'agents' && state.painel) render(state.painel);
  }

  function aviso(titulo, texto, botao = null) {
    nav.hidden = sidebarBottom.hidden = actions.hidden = exit.hidden = true;
    state.painel = null;
    userLabel.textContent = '';
    pageLabel.textContent = 'Meu espaço financeiro';
    content.replaceChildren(el('div', { className: 'recado', role: 'status' }, el('h1', {}, titulo), el('p', {}, ...rich(texto)), botao));
  }

  function fechado(titulo) {
    state.epoch++;
    busy = false;
    refresh.disabled = false;
    content.removeAttribute('aria-busy');
    state.agents = {};
    state.chatAvailable = false;
    state.chat = [];
    state.chatBusy = false;
    state.chatDraft = '';
    state.chatError = '';
    state.painel = null;
    state.partes = {};
    state.mes = null;
    state.view = 'overview';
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

  async function pedir(method, body, path = '/api/painel') {
    const response = await fetch(path, {
      cache: 'no-store',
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

  let busy = false;
  async function ocupado(work) {
    if (busy) return;
    const epoch = state.epoch;
    busy = true;
    refresh.disabled = true;
    content.setAttribute('aria-busy', 'true');
    const disabledBefore = new Map([...content.querySelectorAll('button, select, input')].map((node) => [node, node.disabled]));
    disabledBefore.forEach((_, node) => { node.disabled = true; });

    try {
      return await work();
    } finally {
      if (epoch === state.epoch) {
        busy = false;
        refresh.disabled = false;
        content.removeAttribute('aria-busy');
        disabledBefore.forEach((wasDisabled, node) => { if (node.isConnected) node.disabled = wasDisabled; });
      }
    }
  }

  async function carregar() {
    const epoch = state.epoch;
    await ocupado(async () => {
      try {
        const data = await pedir('GET');
        if (epoch !== state.epoch) return;

        if (data) {
          state.chatAvailable = data.capacidades?.chat === true;
          if (!state.chatAvailable && state.view === 'chat') state.view = 'overview';
          render(data.painel);
        } else {
          fechado('Este link não vale mais.');
        }
      } catch {
        if (epoch !== state.epoch) return;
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
    const epoch = state.epoch;
    await ocupado(async () => {
      try {
        const data = await pedir('POST', body);
        if (epoch !== state.epoch) return;

        if (!data) {
          fechado('Este link não vale mais.');

          return;
        }

        render(data.painel);
        avisar(data.mensagem, data.desfazer);
        content.focus({ preventScroll: true });
      } catch {
        if (epoch === state.epoch) avisar('Não consegui confirmar a alteração. Atualize antes de tentar novamente.');
      }
    });
  }

  refresh.addEventListener('click', carregar);
  nav.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-view]');
    if (button && !busy) go(button.dataset.view);
  });
  exit.addEventListener('click', async () => {
    const epoch = state.epoch;
    try {
      await pedir('DELETE');
      if (epoch === state.epoch) fechado('Painel fechado.');
    } catch {
      if (epoch === state.epoch) avisar('Não consegui fechar o painel. Tente de novo.');
    }
  });
  // Tocar em um link novo com a aba já aberta só troca o que vem depois do "#".
  window.addEventListener('hashchange', () => { if (/^[\w-]{43}$/.test(location.hash.slice(1))) iniciar(); });

  function iniciar() {
    const next = lerSegredo();
    state.epoch++;
    busy = false;
    refresh.disabled = false;
    content.removeAttribute('aria-busy');
    state.agents = {};
    state.chatAvailable = false;
    state.chat = [];
    state.chatBusy = false;
    state.chatDraft = '';
    state.chatError = '';
    state.partes = {};
    state.mes = null;
    state.view = 'overview';
    toast.hidden = true;
    aviso('Abrindo seu painel', 'Validando seu acesso…');
    guardar(next);
    if (state.token) {
      carregar();
    } else {
      fechado('Peça o link do painel.');
    }
  }

  iniciar();
})();
