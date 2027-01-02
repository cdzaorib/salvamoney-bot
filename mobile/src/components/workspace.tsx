import { useState, type ReactNode } from 'react';
import { useRouter } from 'expo-router';
import { useChat } from '@/lib/chat';
import { formatCents as money, formatDay, formatMonth } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useAppTheme } from '@/lib/theme';
import type { Panel } from '@/lib/types';
import { useResource } from '@/lib/use-resource';
import { BalanceSummary } from './balance-summary';
import { css } from './workspace-style';

const palette = ['#32e59d','#76b6ff','#b49afa','#ffc575','#ff939d','#75dbe5'];
const experts = ['Orçamento','Parcelas','Metas','Assinaturas','Conciliação'];
const prompts = [
  'Como estão meus gastos neste mês e o que mais pesa no meu orçamento?',
  'Quanto tenho em parcelas nos próximos meses?',
  'Como está o progresso das minhas metas?',
  'Quais são as minhas assinaturas e quanto custam?',
  'Quais lançamentos preciso revisar? Há possíveis duplicidades?',
];

export function Landscape() {
  return <svg className="sm-land" aria-hidden="true" viewBox="0 0 580 260" preserveAspectRatio="none">
    {Array.from({length: 36}, (_, i) => <path key={i} fill="none" stroke="#48ffaf" strokeOpacity={0.14 + i / 130}
      d={`M0 ${240+i*3} C190 ${250-i*6} 260 ${60+i*7} 395 ${120+i*3} S505 ${15+i*6} 610 ${15+i*3}`} />)}
  </svg>;
}

export function PrivacyButton({hidden, toggle}: {hidden: boolean; toggle(): void}) {
  const {colors} = useAppTheme();
  const label = hidden ? 'Mostrar valores' : 'Ocultar valores';
  return <button aria-label={label} title={label} onClick={toggle}
    style={{display:'grid', placeItems:'center', width:44, height:44, borderRadius:12, border:'1px solid '+colors.border, color:colors.accent, background:colors.card, cursor:'pointer'}}>
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/>
      <circle cx="12" cy="12" r="3"/>
      {hidden && <path d="M3 3L21 21"/>}
    </svg>
  </button>;
}

export function Workspace({panel:p, hidden, children}: {hidden: boolean; panel: Panel; children: ReactNode}) {
  const {api,status,dataVersion} = useSession();
  const {dark} = useAppTheme();
  const chat = useChat();
  const router = useRouter();
  const [section, select] = useState('Visão geral');
  const [category, filter] = useState('');
  const [expert, choose] = useState(0);
  const [price, setPrice] = useState('');
  const [months, setMonths] = useState(1);
  const [variation, setVariation] = useState(10);
  const g = p.gastos;
  const free = p.livre;
  const forecast = free?.previsao;
  const available = free?.faltaDado ? undefined : free?.livreCents;
  const total = g?.totalCents ?? 0;
  const groups = [...(g?.categorias ?? [])].filter(c => c.cents > 0).sort((a,b)=>b.cents-a.cents);
  const sum = groups.reduce((n,c)=>n+c.cents,0);
  let end = 0;
  const stops = groups.map((c,i)=>{
    const begin = end;
    end += 100*c.cents/sum;
    return palette[i%palette.length]+' '+begin+'% '+end+'%';
  });
  const month = g?.mes ?? null;
  const list = useResource(()=>api.expenses(month), 'itens:'+status+':'+month+':'+p.atualizadoEm, dataVersion);
  const items = (list.data?.items ?? []).filter(t=>!category || t.category===category).sort((a,b)=>b.date.localeCompare(a.date));
  const selected = groups.find(c=>c.nome===category);
  const costs = (p.assinaturas ?? []).reduce((n,c)=>n+c.cents,0);
  const goals = p.metas?.comNome ?? [];
  const info = [
    groups.length ? groups[0].nome+' lidera os gastos do mês com '+money(groups[0].cents)+'.' : 'Ainda não há gastos para comparar.',
    p.parcelas ? money(p.parcelas.totalCents)+' em parcelas no horizonte do painel.' : 'Sem dados de parcelas.',
    goals.length ? goals.map(x=>x.nome+' · faltam '+money(x.faltaCents)).join(' / ') : 'Nenhuma meta cadastrada.',
    p.assinaturas?.length ? p.assinaturas.length+' recorrências somam '+money(costs)+' por ciclo, sem considerar reajustes.' : 'Nenhuma recorrência identificada.',
    p.revisar?.length ? p.revisar.length+' itens para conferir em Detalhes.' : 'Nenhuma revisão sugerida pelo painel.',
  ];
  function ask(text:string) {
    if (chat.busy || status==='demo') return;
    chat.send(text);
    router.navigate('/conversa');
  }
  const disabled = chat.busy || status==='demo';
  const cents = /^\d{1,9}([,.]\d{1,2})?$/.test(price) ? Math.round(Number(price.replace(',','.'))*100) : 0;
  const first = Math.ceil(cents/months);
  const daily = forecast?.gastoAtePagamento?.cents;
  return <div className={'sm '+(dark?'':'light')}>
    <style>{css}</style>
    <div className="sm-nav sections" role="group" aria-label="Seções do início">
      {['Visão geral','Assistentes','Simular','Amigos','Detalhes'].map(name=>
        <button key={name} aria-pressed={section===name} onClick={event=>{select(name); event.currentTarget.scrollIntoView({block:"nearest",inline:"nearest"});}}>{name}</button>)}
    </div>
    {hidden ? <article>Valores ocultos. Toque no olho, no alto da tela, para mostrar.</article> :
    <div className="sm-body" key={section}>
      {section==='Visão geral' && <>
        <BalanceSummary bank={p.banco} free={free}/>
        <div className="sm-grid">
          <article>
            <h2>Gastos por categoria</h2><p>{formatMonth(month ?? undefined)}</p>
            <div className="breakdown">
              <div className="ring" style={{background:stops.length?'conic-gradient('+stops.join(',')+')':'var(--edge)'}}>
                <div><small>{selected?'DO TOTAL':'TOTAL'}</small><b>{selected && total>0 ? Math.round(100*selected.cents/total)+'%' : money(g?.totalCents)}</b></div>
              </div>
              <div className="legend">{groups.map((c,i)=>
                <button key={c.nome} aria-pressed={category===c.nome} onClick={()=>filter(category===c.nome?'':c.nome)}>
                  <i style={{background:palette[i%palette.length]}}/>{c.nome}<b>{money(c.cents)}</b>
                </button>)}
                {!groups.length && <p>Nenhuma despesa por categoria.</p>}
              </div>
            </div>
          </article>
          <article><h2>{category || 'Últimos gastos'}</h2>
            {category && <button onClick={()=>filter('')}>Limpar filtro</button>}
            {list.error ? <button onClick={list.reload}>Tentar novamente</button> : list.loading ? <p>Carregando…</p> :
              !items.length ? <p>Nenhum lançamento encontrado.</p> :
              items.slice(0,5).map(t=><div className="entry" key={t.id}><span>{t.description}<small>{formatDay(t.date)} · {t.category}</small></span><b>{money(t.cents)}</b></div>)}
            <button onClick={()=>router.navigate('/gastos')}>Abrir extrato →</button>
          </article>
        </div>
      </>}
      {section==='Assistentes' && <article>
        <h2>Assistentes financeiros</h2>
        <p>Escolha um foco para consultar os dados do painel e aprofundar na conversa.</p>
        <div className="sm-nav">{experts.map((name,i)=><button key={name} aria-pressed={expert===i} onClick={()=>choose(i)}>{name}</button>)}</div>
        <h3>{info[expert]}</h3>
        <p>{prompts[expert]}</p>
        <button disabled={disabled} onClick={()=>ask(prompts[expert])}>Enviar pergunta ao SalvaMoney ↗</button>
        <button onClick={()=>select('Detalhes')}>Ver detalhes</button>
      </article>}
      {section==='Amigos' && <article>
        <h2>Amigos e pendências</h2>
        <p>Abra uma consulta na conversa para ver convites, conferir cobranças e responder ao bot.</p>
        <div className="sm-nav">{['Meus amigos','Convites de amizade','Minhas pendências','A pagar','A receber'].map(q=>
          <button key={q} disabled={disabled} onClick={()=>ask(q)}>{q} ↗</button>)}</div>
        <p>Para convidar alguém, envie “adicionar amigo” e o WhatsApp com DDD na conversa. Nunca compartilhe o PIN de acesso.</p>
      </article>}
      {disabled && (section==='Amigos'||section==='Assistentes') && <p>{chat.busy?'Aguarde a resposta em andamento.':'Entre na sua conta para enviar mensagens.'}</p>}
      {section==='Simular' && <div className="sm-grid">
        <article><h2>Essa compra cabe no mês?</h2><p>Simulação local, sem juros e sem registrar a compra.</p>
          <label>Preço total em reais<input inputMode="decimal" placeholder="0,00" value={price} onChange={e=>setPrice(e.target.value.trim())}/></label>
          <label>Parcelas<select value={months} onChange={e=>setMonths(Number(e.target.value))}>
            {Array.from({length:36},(_,i)=><option key={i} value={i+1}>{i+1}×</option>)}</select></label>
          <label>Variação nos gastos previstos · {variation}%<input type="range" min="0" max="40" value={variation} onChange={e=>setVariation(Number(e.target.value))}/></label>
        </article>
        <article aria-live="polite"><h2>Até o próximo pagamento</h2>
          {cents<months ? <p>Informe um preço com pelo menos um centavo por parcela. Use vírgula para os centavos, sem separador de milhar.</p> : <>
            <h3>Primeira parcela de {money(first)}</h3>
            <p>Restam {money(cents-first)} para os próximos meses. A primeira parcela vence neste período.</p>
            {available == null ? <p>Sem valor livre calculado.</p> : <p>Livre após a parcela · {money(available-first)}</p>}
            {forecast?.sobraNoPagamento && daily != null ?
              <>{['Conservador','Base','Otimista'].map((name,i)=><div className="entry" key={name}>{name}<b>{money(forecast.sobraNoPagamento!.cents-first+(i-1)*Math.round(daily*variation/100))}</b></div>)}
              <p>Sobra prevista com gastos {variation}% maiores, no ritmo atual ou {variation}% menores.</p></> :
              <p>Histórico insuficiente para projetar os três cenários.</p>}
          </>}
        </article>
      </div>}
      {section==='Detalhes' && <div className="full">{children}</div>}
    </div>}
  </div>;
}
