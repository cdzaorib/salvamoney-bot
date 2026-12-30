import { useState } from 'react';
import { View } from 'react-native';

import { Button, Card, Rich, Row, Txt } from '@/components/ui';
import { formatCents, formatMonth } from '@/lib/format';
import { Space } from '@/lib/theme';
import type { InstallmentMonth, PanelAction, Recurring, ReviewIssue, UncategorizedPlace } from '@/lib/types';

// Cartões do Início que vêm prontos do servidor: o que revisar, o que ficou sem categoria, as
// parcelas que ainda vão vencer e os gastos que se repetem. Nenhum deles faz conta com dinheiro.

interface Actions {
  // Qual botão está trabalhando agora ('' = nenhum). Enquanto houver um, os outros esperam.
  acting: string;
  run(key: string, action: PanelAction): void;
}

const MAX_ISSUES = 3;
const MAX_PLACES = 5;

export function ReviewCard({ acting, issues, run }: Actions & { issues: ReviewIssue[] }) {
  if (issues.length === 0) {
    return null;
  }

  return (
    <Card testID="cartao-revisar">
      <Txt size="heading">Para você conferir</Txt>
      {issues.slice(0, MAX_ISSUES).map((issue) => (
        <View key={issue.id} style={{ gap: Space.sm }} testID="caso-revisar">
          <Rich text={issue.titulo} />
          {issue.linhas.map((line) => <Rich key={line} size="small" text={line} tone="muted" />)}
          {issue.opcoes.map((option) => {
            const key = `revisar:${issue.id}:${option.acao}:${option.alvo ?? ''}`;

            return (
              <Button
                busy={acting === key}
                disabled={Boolean(acting)}
                key={key}
                kind="secondary"
                label={option.texto}
                onPress={() => run(key, { acao: option.acao, alvo: option.alvo, id: issue.id, tipo: 'revisar' })}
              />
            );
          })}
        </View>
      ))}
      {issues.length > MAX_ISSUES ? <Txt size="small" tone="muted">E mais {issues.length - MAX_ISSUES} depois destes.</Txt> : null}
    </Card>
  );
}

export function UncategorizedCard({ acting, categories, places, run }: Actions & { places: UncategorizedPlace[]; categories: string[] }) {
  const [open, setOpen] = useState('');

  if (places.length === 0 || categories.length === 0) {
    return null;
  }

  return (
    <Card testID="cartao-sem-categoria">
      <Txt size="heading">Sem categoria</Txt>
      <Txt size="small" tone="muted">Escolha onde cada lugar entra. As próximas compras nele vão para a mesma categoria.</Txt>
      {places.slice(0, MAX_PLACES).map((place) => (
        <View key={place.chave} style={{ gap: Space.sm }} testID="lugar-sem-categoria">
          <Row>
            <View style={{ flex: 1 }}>
              <Txt>{place.nome}</Txt>
              <Txt size="small" tone="muted">{place.compras === 1 ? '1 compra' : `${place.compras} compras`}</Txt>
            </View>
            <Txt part="value">{formatCents(place.cents)}</Txt>
          </Row>
          {open === place.chave ? (
            <Row style={{ flexWrap: 'wrap', justifyContent: 'flex-start' }}>
              {categories.map((category) => {
                const key = `categoria:${place.chave}:${category}`;

                return (
                  <Button
                    busy={acting === key}
                    disabled={Boolean(acting)}
                    key={key}
                    kind="secondary"
                    label={category}
                    onPress={() => run(key, { categoria: category, chave: place.chave, tipo: 'categoria' })}
                  />
                );
              })}
            </Row>
          ) : (
            <Button disabled={Boolean(acting)} hint={`Escolher a categoria de ${place.nome}`} kind="secondary" label="Escolher categoria" onPress={() => setOpen(place.chave)} />
          )}
        </View>
      ))}
      {places.length > MAX_PLACES ? <Txt size="small" tone="muted">E mais {places.length - MAX_PLACES} depois destes.</Txt> : null}
      <Txt size="small" tone="muted">Para criar uma categoria nova, peça na conversa.</Txt>
    </Card>
  );
}

interface InstallmentsProps {
  totalCents: number;
  months: InstallmentMonth[];
  later: { ate: string; cents: number } | null | undefined;
}

export function InstallmentsCard({ later, months, totalCents }: InstallmentsProps) {
  const due = months.filter(({ cents }) => cents > 0);

  if (totalCents <= 0 || due.length === 0) {
    return null;
  }

  return (
    <Card testID="cartao-parcelas">
      <Row>
        <Txt part="label" size="heading">Parcelas a vencer</Txt>
        <Txt part="value" size="heading">{formatCents(totalCents)}</Txt>
      </Row>
      {due.map((month) => (
        <View key={month.mes} style={{ gap: 2 }}>
          <Row>
            <Txt part="label">{formatMonth(month.mes)}</Txt>
            <Txt part="value">{formatCents(month.cents)}</Txt>
          </Row>
          <Txt size="small" tone="muted">
            {month.itens.map((item) => (item.numero && item.total ? `${item.nome} ${item.numero}/${item.total}` : item.nome)).join(' · ')}
          </Txt>
        </View>
      ))}
      {later ? (
        <Row>
          <Txt part="label" tone="muted">Depois, até {formatMonth(later.ate)}</Txt>
          <Txt part="value" tone="muted">{formatCents(later.cents)}</Txt>
        </Row>
      ) : null}
    </Card>
  );
}

export function RecurringCard({ items }: { items: Recurring[] }) {
  if (items.length === 0) {
    return null;
  }

  return (
    <Card testID="cartao-recorrentes">
      <Txt size="heading">Gastos que se repetem</Txt>
      {items.map((item) => {
        const notes = [
          item.dia ? `todo dia ${item.dia}` : '',
          item.varia ? 'o valor varia' : '',
          item.antesCents && item.antesCents !== item.cents ? `antes era ${formatCents(item.antesCents)}` : '',
        ].filter(Boolean);

        return (
          <Row key={`${item.nome}-${item.dia ?? ''}`} style={{ alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}>
              <Txt>{item.nome}</Txt>
              {notes.length > 0 ? <Txt size="small" tone={item.antesCents && item.antesCents < item.cents ? 'danger' : 'muted'}>{notes.join(' · ')}</Txt> : null}
            </View>
            <Txt part="value">{formatCents(item.cents)}</Txt>
          </Row>
        );
      })}
    </Card>
  );
}
