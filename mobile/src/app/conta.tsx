import { useState } from 'react';
import { Platform, View } from 'react-native';

import { AccessKeysCard } from '@/components/access-keys-card';
import { Button, Card, ErrorBox, Loading, Row, Screen, Txt } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { activityLabel, channelLabel, formatCents, formatDateTime, formatMonth } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Space, useAppTheme, type ThemePreference } from '@/lib/theme';
import type { ActivityEvent, Device, Me, PlanView } from '@/lib/types';
import { useResource } from '@/lib/use-resource';

const THEMES: [ThemePreference, string][] = [['system', 'Do aparelho'], ['light', 'Claro'], ['dark', 'Escuro']];

interface Account {
  me: Me;
  plan: PlanView;
  devices: Device[];
  activity: ActivityEvent[];
}

// Conta: quem está conectado, o plano, os aparelhos com acesso e o que aconteceu na conta.
export default function AccountScreen() {
  const { api, leaveDemo, signOut, status } = useSession();
  const { preference, setPreference } = useAppTheme();
  const [leaving, setLeaving] = useState(false);
  const account = useResource<Account>(async () => {
    const [me, plan, devices, activity] = await Promise.all([api.me(), api.plan(), api.devices(), api.activity()]);

    return { activity, devices, me, plan };
  }, `conta:${status}`);

  return (
    <Screen onRefresh={account.reload} refreshing={account.refreshing} testID="tela-conta" title="Conta">
      {account.loading ? <Loading /> : null}
      {account.error ? <ErrorBox message={account.error} onRetry={account.reload} /> : null}

      {account.data ? (
        <>
          <Card testID="cartao-perfil">
            <Txt size="title" testID="nome-conta">{account.data.me.user.name || 'Sua conta'}</Txt>
            {api.isDemo ? (
              <Txt tone="muted">Você está na demonstração. Nenhuma conta está conectada.</Txt>
            ) : (
              <Txt tone="muted">
                {account.data.me.channels.whatsapp.linked ? `WhatsApp terminado em ${account.data.me.channels.whatsapp.ending}` : 'Nenhum WhatsApp vinculado.'}
              </Txt>
            )}
          </Card>

          <Plan plan={account.data.plan} />
          {api.isDemo ? null : <Devices devices={account.data.devices} onChange={account.reload} />}
          {/* Só aparece quando o servidor tem a leitura por outros programas ligada. */}
          {!api.isDemo && account.data.me.features.publicApi ? <AccessKeysCard onChange={account.reload} /> : null}
          {api.isDemo ? null : <Activity events={account.data.activity} />}
        </>
      ) : null}

      <Card>
        <Txt size="heading">Aparência</Txt>
        <Row style={{ flexWrap: 'wrap', gap: Space.sm, justifyContent: 'flex-start' }}>
          {THEMES.map(([value, label]) => (
            <View key={value} style={Platform.OS === "web" ? {flexGrow: 1} : undefined}><Button kind={preference === value ? 'primary' : 'secondary'} label={label} onPress={() => setPreference(value)} testID={`tema-${value}`} /></View>
          ))}
        </Row>
      </Card>

      <Card>
        <Txt size="heading">Privacidade</Txt>
        <Txt size="small" tone="muted">
          Para baixar todos os seus dados, apagar a memória da conversa ou excluir a conta, escreva na conversa: exportar meus dados, apagar memória ou excluir minha conta.
        </Txt>
      </Card>

      {api.isDemo ? (
        <Button kind="secondary" label="Sair da demonstração" onPress={leaveDemo} testID="sair" />
      ) : (
        <Button
          busy={leaving}
          hint="Este aparelho deixa de ter acesso à conta."
          kind="danger"
          label="Sair deste aparelho"
          onPress={() => {
            setLeaving(true);
            void signOut().finally(() => setLeaving(false));
          }}
          testID="sair"
        />
      )}
    </Screen>
  );
}

function Plan({ plan }: { plan: PlanView }) {
  // Planos desligados no servidor: a tela não mostra nada sobre plano.
  if (!plan.enabled || !plan.plan) {
    return null;
  }

  return (
    <Card testID="cartao-plano">
      <Row>
        <Txt part="label" size="heading">Plano {plan.plan.name}</Txt>
        <Txt part="value" tone="muted">{plan.plan.priceCents > 0 ? `${formatCents(plan.plan.priceCents)} por mês` : 'Sem custo'}</Txt>
      </Row>
      {plan.limits ? (
        <View style={{ gap: Space.xs }}>
          <Txt size="small" tone="muted">Bancos conectados: até {plan.limits.banks}</Txt>
          <Txt size="small" tone="muted">
            Planilhas exportadas em {formatMonth(plan.usage?.month)}: {plan.usage?.exportsThisMonth ?? 0} de {plan.limits.exportsPerMonth}
          </Txt>
          <Txt size="small" tone="muted">Respostas com IA por dia: até {plan.limits.aiCallsPerDay}</Txt>
        </View>
      ) : null}
      <Txt size="small" tone="muted">Nenhuma cobrança é feita por este aplicativo.</Txt>
    </Card>
  );
}

function Devices({ devices, onChange }: { devices: Device[]; onChange(): void }) {
  const { api } = useSession();
  const [asking, setAsking] = useState('');
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');

  const remove = async (id: string) => {
    setWorking(id);
    setError('');

    try {
      await api.removeDevice(id);
      onChange();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setWorking('');
      setAsking('');
    }
  };

  return (
    <Card testID="cartao-aparelhos">
      <Txt size="heading">Aparelhos com acesso</Txt>
      {error ? <Txt tone="danger">{error}</Txt> : null}
      {devices.map((device) => (
        <View key={device.id} style={{ gap: Space.xs }} testID="aparelho">
          <Row>
            <View style={{ flex: 1 }}>
              <Txt>{device.name || 'Aparelho'}{device.current ? ' (este)' : ''}</Txt>
              <Txt size="small" tone="muted">Conectado em {formatDateTime(device.since)}</Txt>
            </View>
            {device.current ? null : asking === device.id ? (
              <Button busy={working === device.id} kind="danger" label="Confirmar" onPress={() => void remove(device.id)} testID="confirmar-remover" />
            ) : (
              <Button kind="secondary" label="Remover" onPress={() => setAsking(device.id)} testID="remover-aparelho" />
            )}
          </Row>
        </View>
      ))}
      <Txt size="small" tone="muted">Não reconhece algum? Remova aqui, ou escreva desconectar todos os aparelhos no WhatsApp.</Txt>
    </Card>
  );
}

function Activity({ events }: { events: ActivityEvent[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(0, 5);

  return (
    <Card testID="cartao-atividade">
      <Txt size="heading">Atividade da conta</Txt>
      {events.length === 0 ? <Txt tone="muted">Nada registrado ainda.</Txt> : null}
      {shown.map((event, index) => (
        <View key={`${event.at}-${index}`} style={{ gap: 2 }} testID="atividade">
          <Txt>{activityLabel(event.type)}</Txt>
          <Txt size="small" tone="muted">{[formatDateTime(event.at), channelLabel(event.channel), event.detail].filter(Boolean).join(' · ')}</Txt>
        </View>
      ))}
      {events.length > 5 && !all ? <Button kind="secondary" label="Ver tudo" onPress={() => setAll(true)} /> : null}
    </Card>
  );
}
