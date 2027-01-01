import { formatCents as money, formatDate, formatDay } from '@/lib/format';
import type { FreeBalance, Nature } from '@/lib/types';
import { NatureTag, Rich } from './ui';

function Amount({label, cents, nature}: {label: string; cents: number; nature?: Nature}) {
  return <div className="entry">
    <span className="source">{label}<NatureTag nature={nature}/></span>
    <b className={cents < 0 ? 'negative' : undefined}>{money(cents)}</b>
  </div>;
}

export function BalanceSummary({free}: {free?: FreeBalance}) {
  const forecast = free?.previsao;
  const available = free?.faltaDado ? undefined : free?.livreCents;
  const deadline = forecast ? formatDay(forecast.ate) : 'o próximo pagamento';
  const bills = free?.contas ?? [];
  const overdue = bills.filter(bill => bill.atrasada);
  const upcoming = bills.filter(bill => !bill.atrasada);
  const parts = free?.partes ?? [];
  const commitments = forecast?.compromissos;
  const hasGoal = !!commitments?.metaCents || parts.some(p => p.parte === 'meta' && p.cents > 0);
  const hasBills = !!commitments?.contasCents || parts.some(p => p.parte === 'contas' && p.cents > 0);
  const target = hasBills && hasGoal ? 'contas e meta' : hasGoal ? 'a meta' : hasBills ? 'as contas' : 'o saldo negativo';
  const estimate = forecast?.gastoAtePagamento;
  const remainder = forecast?.sobraNoPagamento;

  return <>
    <article className="balance">
      <h2>Livre até {deadline}</h2>
      {available == null ? <>
        <strong>A calcular</strong>
        <p>{free?.bancoFalhou ? 'Não foi possível consultar o banco. Tente atualizar em alguns minutos.' : 'Informe sua renda e o dia do pagamento na Conversa.'}</p>
      </> : <>
        <strong className={available < 0 ? 'negative' : undefined}>{money(available)}</strong>
        {available < 0 && <p>Faltam {money(Math.abs(available))} para cobrir {target} até {deadline}.</p>}
        <details>
          <summary><span className="closed">Ver conta</span><span className="opened">Ocultar detalhes</span></summary>
          {forecast?.saldoDeHoje && <Amount label="Saldo de hoje" cents={forecast.saldoDeHoje.cents} nature={forecast.saldoDeHoje.natureza}/>}
          {parts.length ? parts.map(part =>
            <Amount key={part.parte} label={part.parte === 'meta' || part.nome === 'Sua meta' ? 'A separar · '+part.nome : part.nome}
              cents={part.cents} nature={commitments?.natureza}/>) : commitments && <>
            <Amount label="Contas" cents={commitments.contasCents} nature={commitments.natureza}/>
            <Amount label="A separar · Sua meta" cents={commitments.metaCents} nature={commitments.natureza}/>
          </>}
          {upcoming.map((bill,i) => <div className="entry" key={i}>
            <span>{bill.nome}<small>Vence em {formatDate(bill.data)}</small></span><b>{money(bill.cents)}</b>
          </div>)}
          {forecast && <h3>Previsão até {formatDate(forecast.ate)}</h3>}
          {estimate && remainder ? <>
            <Amount label={'Gasto em '+forecast.dias+' dias'} cents={estimate.cents} nature={estimate.natureza}/>
            <Amount label="Sobra provável" cents={remainder.cents} nature={remainder.natureza}/>
            <small>Ritmo dos últimos {estimate.diasDeHistorico} dias · {money(estimate.ritmoPorDiaCents)} por dia</small>
          </> : forecast && <small>Histórico insuficiente para estimar a sobra.</small>}
          {free?.dicas?.filter(Boolean).map(tip => <Rich key={tip} size="small" text={tip} tone="muted"/>)}
        </details>
      </>}
    </article>
    {overdue.length > 0 && <article className="overdue">
      <h2><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path d="M12 3L22 21H2Z M12 9V14 M12 16V18"/>
      </svg>Contas atrasadas</h2>
      {overdue.map((bill,i) => <div className="entry" key={i}>
        <span>{bill.nome}<small>Venceu em {formatDate(bill.data)}</small></span><b className="negative">{money(bill.cents)}</b>
      </div>)}
    </article>}
  </>;
}
