import { useState } from 'react';
import { Platform, View } from 'react-native';

import { Button, Card, ErrorBox, Loading, Row, Screen, Txt } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { canDownload, downloadText } from '@/lib/download';
import { addMonths, currentMonth, formatCents, formatDay, formatMonth, isMonth } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Space } from '@/lib/theme';
import type { Expense } from '@/lib/types';
import { useResource } from '@/lib/use-resource';

const SOURCES: Record<string, string> = { banco: 'veio do banco', fatura_csv: 'importado de arquivo' };
// Até quantos meses para trás a tela anda.
const MONTHS_BACK = 24;

// Gastos de um mês, do mais novo para o mais antigo. O total vem do servidor.
export default function ExpensesScreen() {
  const { api, dataVersion, status } = useSession();
  // Sem mês escolhido, quem diz qual é o mês atual é o servidor, não o relógio do aparelho.
  const [chosen, setChosen] = useState<string | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const list = useResource(async () => {
    const data = await api.expenses(chosen);

    if (chosen === null && data.month && isMonth(data.month)) {
      setToday(data.month);
    }

    return data;
  }, `gastos:${status}:${chosen ?? 'atual'}`, dataVersion);
  const last = today ?? currentMonth();
  const month = chosen ?? last;

  const go = (delta: number) => {
    const next = addMonths(month, delta);

    setNotice('');
    setChosen(next >= last ? null : next);
  };

  const exportCsv = async () => {
    setExporting(true);
    setNotice('');

    try {
      const csv = await api.exportCsv(month);

      setNotice(downloadText(`salvamoney-${month}.csv`, csv, 'text/csv;charset=utf-8') ? 'Arquivo baixado. A exportação fica registrada na atividade da sua conta.' : 'Não consegui salvar o arquivo neste navegador.');
    } catch (failure) {
      const limit = failure instanceof ApiError && failure.code === 'plan_limit';

      setNotice(limit ? 'Você já usou as exportações do seu plano neste mês. No WhatsApp, o pedido exportar meus dados continua disponível.' : errorMessage(failure));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Screen onRefresh={list.reload} refreshing={list.refreshing} testID="tela-gastos" title="Gastos">
      <Card>
        <Row>
          <Button disabled={month <= addMonths(last, -MONTHS_BACK)} hint="Mês anterior" kind="secondary" label="‹" onPress={() => go(-1)} testID="mes-anterior" />
          <View style={{ alignItems: 'center', flex: 1, gap: Space.xs }}>
            <Txt size={Platform.OS === "web" ? "body" : "heading"} tone="muted" testID="mes-atual">{formatMonth(month)}</Txt>
            <Txt size="title" tone="accent" testID="total-gastos">{list.data ? formatCents(list.data.totalCents) : '…'}</Txt>
          </View>
          <Button disabled={month >= last} hint="Próximo mês" kind="secondary" label="›" onPress={() => go(1)} testID="mes-seguinte" />
        </Row>
      </Card>

      {list.loading ? <Loading /> : null}
      {list.error ? <ErrorBox message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        <Card testID="lista-gastos">
          {list.data.items.length === 0 ? <Txt testID="sem-gastos" tone="muted">Nenhum gasto anotado em {formatMonth(month)}.</Txt> : null}
          {list.data.items.map((item) => <Item item={item} key={item.id} />)}
        </Card>
      ) : null}

      {canDownload && !api.isDemo && list.data && list.data.items.length > 0 ? (
        <Button busy={exporting} kind="secondary" label="Baixar planilha (CSV) deste mês" onPress={() => void exportCsv()} testID="exportar" />
      ) : null}
      {notice ? <Txt size="small" testID="aviso-exportar" tone="muted">{notice}</Txt> : null}
    </Screen>
  );
}

function Item({ item }: { item: Expense }) {
  const source = item.source ? SOURCES[item.source] : undefined;

  return (
    <Row style={{ alignItems: 'flex-start' }}>
      <View style={{ flex: 1, minWidth: 0, gap: Space.xs }}>
        <Txt>{item.description}</Txt>
        <Txt size="small" tone="muted">{[formatDay(item.date), item.category, source].filter(Boolean).join(' · ')}</Txt>
      </View>
      <Txt part="value" style={{fontWeight: "600"}}>{formatCents(item.cents)}</Txt>
    </Row>
  );
}
