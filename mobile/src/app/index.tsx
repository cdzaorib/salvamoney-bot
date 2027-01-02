import { useState } from 'react';
import { PrivacyButton, Workspace } from '@/components/workspace';
import { Platform, View } from 'react-native';

import { InstallmentsCard, RecurringCard, ReviewCard, UncategorizedCard } from '@/components/home-cards';
import { Bar, Button, Card, ErrorBox, Loading, NatureTag, Rich, Row, Screen, Txt, natureHelp } from '@/components/ui';
import { formatCents, formatDate, formatDay, formatMonth } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Space } from '@/lib/theme';
import type { FreeBalance, Panel, PanelAction } from '@/lib/types';
import { usePanelActions } from '@/lib/use-panel-actions';
import { useResource } from '@/lib/use-resource';

// Início: quanto ainda está livre até o próximo pagamento, a previsão e o mês em categorias.
// Todos os números vêm prontos do servidor; a tela não faz conta com dinheiro.
export default function HomeScreen() {
  const [hidden, hide] = useState(false);
  const { api, dataVersion, status } = useSession();
  const panel = useResource(() => api.dashboard(), `painel:${status}`, dataVersion);
  const { acting, done, failed, run } = usePanelActions(panel.set);

  return (
    <Screen
      headerAction={Platform.OS === 'web' && panel.data ? <PrivacyButton hidden={hidden} toggle={() => hide(!hidden)} /> : null}
      onRefresh={panel.reload} refreshing={panel.refreshing} testID="tela-inicio" title={panel.data?.nome ? `Olá, ${panel.data.nome}` : 'Início'}>
      {panel.loading ? <Loading /> : null}
      {panel.error ? <ErrorBox message={panel.error} onRetry={panel.reload} /> : null}
      {failed ? <ErrorBox message={failed} /> : null}
      {done && !hidden ? (
        <Card testID="aviso-acao">
          <Rich text={done.text} />
          {done.undo ? (
            <Button busy={acting === 'desfazer'} disabled={Boolean(acting)} kind="secondary" label="Desfazer" onPress={() => void run('desfazer', { de: done.undo as string, tipo: 'desfazer' })} testID="desfazer" />
          ) : null}
        </Card>
      ) : null}
      {panel.data ? <Content hidden={hidden} acting={acting} panel={panel.data} run={(key, action) => void run(key, action)} /> : null}
    </Screen>
  );
}

function Content({ acting, hidden, panel, run }: { hidden: boolean; panel: Panel; acting: string; run(key: string, action: PanelAction): void }) {
  const { gastos, livre, metas } = panel;
  const top = Math.max(1, ...(gastos?.categorias ?? []).map(({ cents }) => cents));

  const details = (
    <>
      <ReviewCard acting={acting} issues={panel.revisar ?? []} run={run} />
      {Platform.OS !== 'web' && <Free livre={livre} />}

      <Card testID="cartao-mes">
        <Row>
          <Txt part="label" size="heading">Gastos de {formatMonth(gastos?.mes)}</Txt>
          <Txt part="value" size="heading" testID="total-mes">{formatCents(gastos?.totalCents)}</Txt>
        </Row>
        {(gastos?.categorias ?? []).length === 0 ? <Txt tone="muted">Nenhum gasto anotado neste mês.</Txt> : null}
        {(gastos?.categorias ?? []).map(({ cents, nome }) => (
          <View key={nome} style={{ gap: Space.xs }}>
            <Row>
              <Txt part="label">{nome}</Txt>
              <Txt part="value">{formatCents(cents)}</Txt>
            </Row>
            <Bar ratio={cents / top} />
          </View>
        ))}
      </Card>

      <UncategorizedCard acting={acting} categories={panel.categorias ?? []} places={panel.semCategoria ?? []} run={run} />
      <InstallmentsCard later={panel.parcelas?.depois} months={panel.parcelas?.meses ?? []} totalCents={panel.parcelas?.totalCents ?? 0} />
      <RecurringCard items={panel.assinaturas ?? []} />

      {(metas?.comNome ?? []).length > 0 ? (
        <Card testID="cartao-metas">
          <Txt size="heading">Metas</Txt>
          {(metas?.comNome ?? []).map((goal) => (
            <View key={goal.id} style={{ gap: Space.xs }}>
              <Row>
                <Txt part="label">{goal.nome}</Txt>
                <Txt part="value" tone="muted">{formatCents(goal.totalCents)} de {formatCents(goal.alvoCents)}</Txt>
              </Row>
              <Bar ratio={goal.alvoCents > 0 ? goal.totalCents / goal.alvoCents : 0} />
            </View>
          ))}
        </Card>
      ) : null}

    </>
  );
  return Platform.OS === 'web' ? <Workspace hidden={hidden} panel={panel}>{details}</Workspace> : details;
}

function Free({ livre }: { livre: FreeBalance | undefined }) {
  if (!livre || livre.faltaDado) {
    return (
      <Card testID="cartao-livre">
        <Txt size="heading">Quanto você tem livre</Txt>
        <Txt tone="muted">
          {livre?.bancoFalhou
            ? 'Não consegui ler o banco agora. Tente de novo em alguns minutos.'
            : 'Ainda não dá para calcular. Na conversa, conte quanto você recebe e em que dia: por exemplo, recebo 3000 dia 5.'}
        </Txt>
      </Card>
    );
  }

  const forecast = livre.previsao;
  const committed = (forecast?.compromissos?.contasCents ?? 0) + (forecast?.compromissos?.metaCents ?? 0);

  return (
    <>
      <Card testID="cartao-livre">
        <Txt tone="muted">Livre até {forecast ? `o dia ${formatDay(forecast.ate)}` : 'o próximo pagamento'}</Txt>
        <Txt size="big" testID="valor-livre">{formatCents(livre.livreCents)}</Txt>
        {(livre.partes ?? []).map(({ cents, nome }) => (
          <Row key={nome}>
            <Txt part="label" tone="muted">Já separado: {nome}</Txt>
            <Txt part="value" tone="muted">{formatCents(cents)}</Txt>
          </Row>
        ))}
        {(livre.contas ?? []).slice(0, 4).map((bill) => (
          <Row key={`${bill.nome}-${bill.data}`}>
            <Txt part="label" size="small" tone={bill.atrasada ? 'danger' : 'muted'}>{bill.nome} · {bill.atrasada ? 'atrasada' : `vence ${formatDay(bill.data)}`}</Txt>
            <Txt part="value" size="small" tone="muted">{formatCents(bill.cents)}</Txt>
          </Row>
        ))}
        {(livre.dicas ?? []).filter(Boolean).map((tip) => <Rich key={tip} size="small" text={tip} tone="muted" />)}
      </Card>

      {forecast ? (
        <Card testID="cartao-previsao">
          <Txt size="heading">Até {formatDate(forecast.ate)}</Txt>
          <Line help={natureHelp(forecast.saldoDeHoje?.natureza)} label="Saldo de hoje" nature={forecast.saldoDeHoje?.natureza} value={formatCents(forecast.saldoDeHoje?.cents)} />
          {committed > 0 ? (
            <Line help={natureHelp(forecast.compromissos?.natureza)} label="Contas e meta até lá" nature={forecast.compromissos?.natureza} value={formatCents(committed)} />
          ) : (
            <Txt size="small" testID="sem-compromissos" tone="muted">Nenhuma conta ou meta cadastrada até lá.</Txt>
          )}
          {forecast.gastoAtePagamento && forecast.sobraNoPagamento ? (
            <>
              <Line
                help={`Pelo seu ritmo dos últimos ${forecast.gastoAtePagamento.diasDeHistorico} dias: ${formatCents(forecast.gastoAtePagamento.ritmoPorDiaCents)} por dia.`}
                label={`Gasto provável em ${forecast.dias} dias`}
                nature={forecast.gastoAtePagamento.natureza}
                value={formatCents(forecast.gastoAtePagamento.cents)}
              />
              <Line
                help="É uma estimativa, não um saldo. Muda conforme você gasta."
                label="Sobra provável no dia do pagamento"
                nature={forecast.sobraNoPagamento.natureza}
                testID="sobra-prevista"
                value={formatCents(forecast.sobraNoPagamento.cents)}
              />
            </>
          ) : (
            <Txt size="small" testID="sem-previsao" tone="muted">Ainda não há gastos suficientes para estimar quanto sobra. Não vou inventar um número.</Txt>
          )}
        </Card>
      ) : null}
    </>
  );
}

function Line({ help, label, nature, testID, value }: { label: string; value: string; nature: Parameters<typeof NatureTag>[0]['nature']; help: string; testID?: string }) {
  return (
    <View style={{ gap: Space.xs }}>
      <Row>
        <Txt part="label">{label}</Txt>
        <Txt part="value" size="heading" testID={testID}>{value}</Txt>
      </Row>
      <NatureTag nature={nature} />
      {help ? <Txt size="small" tone="muted">{help}</Txt> : null}
    </View>
  );
}
