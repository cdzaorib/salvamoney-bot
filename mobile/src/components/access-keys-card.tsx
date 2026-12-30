import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { Button, Card, Row, Txt } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Space, useAppTheme } from '@/lib/theme';
import type { AccessKey, AccessKeyList } from '@/lib/types';
import { useResource } from '@/lib/use-resource';

const MAX_NAME = 40;
// As validades oferecidas. O servidor é quem diz qual é o máximo; aqui só não se oferece mais que ele.
const PERIODS: [number, string][] = [[30, '30 dias'], [90, '90 dias'], [365, '1 ano']];

// Chaves que deixam outro programa (um assistente de IA, uma planilha) LER parte dos dados da conta.
// O segredo aparece uma vez, nesta tela, e não é guardado no aparelho.
export function AccessKeysCard({ onChange = () => {} }: { onChange?(): void }) {
  const { api, status } = useSession();
  const { colors } = useAppTheme();
  const list = useResource<AccessKeyList>(() => api.accessKeys(), `chaves:${status}`);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [days, setDays] = useState<number | null>(null);
  const [secret, setSecret] = useState<{ name: string; token: string } | null>(null);
  const [asking, setAsking] = useState('');
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');

  if (list.loading) {
    return null;
  }

  // Não deu para buscar: o cartão diz isso, sem derrubar o resto da tela da conta.
  if (!list.data) {
    return (
      <Card testID="cartao-chaves">
        <Txt size="heading">Acesso de outros programas</Txt>
        <Txt tone="danger">{list.error || 'Não consegui buscar as chaves de acesso.'}</Txt>
        <Button kind="secondary" label="Tentar de novo" onPress={list.reload} />
      </Card>
    );
  }

  const { defaultDays, keys, max, maxDays, scopes } = list.data;
  const active = keys.filter(({ expired }) => !expired);
  const periods = PERIODS.filter(([value]) => value <= maxDays);
  const validity = days ?? (periods.some(([value]) => value === defaultDays) ? defaultDays : periods[0]?.[0] ?? defaultDays);
  const describe = (id: string) => scopes.find((scope) => scope.id === id)?.description || id;
  const busy = working !== '';

  const create = async () => {
    setWorking('criar');
    setError('');

    try {
      const created = await api.createAccessKey({ days: validity, name: name.trim(), scopes: chosen });

      setSecret({ name: created.key.name, token: created.token });
      setCreating(false);
      setName('');
      setChosen([]);
      setDays(null);
      list.reload();
      // A atividade da conta ganhou um registro novo.
      onChange();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setWorking('');
    }
  };

  const revoke = async (key: AccessKey) => {
    setWorking(key.id);
    setError('');

    try {
      await api.revokeAccessKey(key.id);
      list.reload();
      onChange();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setWorking('');
      setAsking('');
    }
  };

  return (
    <Card testID="cartao-chaves">
      <Txt size="heading">Acesso de outros programas</Txt>
      <Txt size="small" tone="muted">
        Uma chave de acesso deixa outro programa, como um assistente de IA, ler parte dos seus dados. Com ela ninguém consegue anotar, mudar ou apagar nada, nem ver dados de outras pessoas.
      </Txt>
      {error ? <Txt testID="erro-chaves" tone="danger">{error}</Txt> : null}

      {secret ? (
        <View style={[styles.secret, { backgroundColor: colors.accentSoft, borderColor: colors.accent }]} testID="chave-nova">
          <Txt>Chave “{secret.name}” criada. Copie agora: ela não aparece de novo.</Txt>
          <Txt selectable testID="segredo-chave">{secret.token}</Txt>
          <Txt size="small" tone="muted">
            Quem tiver esta chave lê os seus dados até você revogá-la. Cole só no programa que vai usá-la, nunca em conversas, e-mails ou imagens da tela.
          </Txt>
          <Button kind="secondary" label="Já guardei" onPress={() => setSecret(null)} testID="guardei-chave" />
        </View>
      ) : null}

      {keys.length === 0 ? <Txt tone="muted">Nenhuma chave existe. Nenhum outro programa lê os seus dados.</Txt> : null}
      {keys.map((key) => (
        <View key={key.id} style={{ gap: Space.xs }} testID="chave">
          <Row>
            <View style={{ flex: 1 }}>
              <Txt>{key.name || 'Chave sem nome'}</Txt>
              <Txt size="small" tone="muted">Pode {key.scopes.map(describe).join(' e ')}.</Txt>
              <Txt size="small" tone={key.expired ? 'danger' : 'muted'}>
                {key.expired ? 'Vencida' : `Vale até ${formatDate(key.expiresAt)}`} · {key.lastUsedAt ? `último uso em ${formatDateTime(key.lastUsedAt)}` : 'nunca usada'}
              </Txt>
            </View>
            {asking === key.id ? (
              <Button busy={working === key.id} disabled={busy} kind="danger" label="Confirmar" onPress={() => void revoke(key)} testID="confirmar-revogar" />
            ) : (
              <Button disabled={busy} kind="secondary" label="Revogar" onPress={() => setAsking(key.id)} testID="revogar-chave" />
            )}
          </Row>
        </View>
      ))}

      {creating ? (
        <View style={{ gap: Space.sm }} testID="nova-chave">
          <TextInput
            accessibilityLabel="Nome da chave"
            maxLength={MAX_NAME}
            onChangeText={setName}
            placeholder="Nome, para você reconhecer depois"
            placeholderTextColor={colors.muted}
            style={[styles.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
            testID="nome-chave"
            value={name}
          />
          <Txt size="small" tone="muted">O que esta chave pode fazer:</Txt>
          {scopes.map((scope) => {
            const on = chosen.includes(scope.id);

            return (
              <Button
                key={scope.id}
                kind={on ? 'primary' : 'secondary'}
                label={`${on ? '✓ ' : ''}${scope.description.charAt(0).toUpperCase()}${scope.description.slice(1)}`}
                onPress={() => setChosen(on ? chosen.filter((id) => id !== scope.id) : [...chosen, scope.id])}
                testID={`escopo-${scope.id}`}
              />
            );
          })}
          <Txt size="small" tone="muted">Por quanto tempo ela vale:</Txt>
          <Row style={{ flexWrap: 'wrap', justifyContent: 'flex-start' }}>
            {periods.map(([value, label]) => (
              <Button key={value} kind={validity === value ? 'primary' : 'secondary'} label={label} onPress={() => setDays(value)} testID={`validade-${value}`} />
            ))}
          </Row>
          <Row style={{ justifyContent: 'flex-start' }}>
            <Button busy={working === 'criar'} disabled={busy || chosen.length === 0} hint="A chave aparece uma única vez depois de criada." label="Criar chave" onPress={() => void create()} testID="criar-chave" />
            <Button disabled={busy} kind="secondary" label="Cancelar" onPress={() => setCreating(false)} />
          </Row>
        </View>
      ) : active.length >= max ? (
        <Txt size="small" tone="muted">Você já tem {max} chaves, que é o máximo. Revogue uma para criar outra.</Txt>
      ) : (
        <Button disabled={busy} kind="secondary" label="Criar chave de acesso" onPress={() => setCreating(true)} testID="abrir-nova-chave" />
      )}

      <Txt size="small" tone="muted">Para ver ou revogar pelo WhatsApp, escreva: chaves de acesso.</Txt>
    </Card>
  );
}

const styles = StyleSheet.create({
  input: { borderRadius: 10, borderWidth: 1, fontSize: 16, minHeight: 48, paddingHorizontal: Space.md, paddingVertical: Space.sm },
  secret: { borderRadius: 10, borderWidth: 1, gap: Space.sm, padding: Space.md },
});
