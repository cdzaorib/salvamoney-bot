import * as Device from 'expo-device';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, View } from 'react-native';

import { Button, Card, ErrorBox, Screen, Txt } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Space } from '@/lib/theme';
import type { Pairing } from '@/lib/types';

// Entrar no aplicativo: o aplicativo mostra um código, a pessoa envia esse código do PRÓPRIO
// WhatsApp para o SalvaMoney e confirma com "sim". Digitar um número de telefone não prova nada,
// por isso não existe campo de telefone nem de senha aqui.

type Step =
  | { name: 'start' }
  | { name: 'asking' }
  | { name: 'waiting'; pairing: Pairing }
  | { name: 'ended'; reason: 'expired' | 'refused' };

// Um nome para a pessoa reconhecer o aparelho na lista dela. Só o modelo: o nome dado ao aparelho
// costuma ter o nome do dono.
function deviceName(): string {
  if (Platform.OS === 'web') {
    return 'Navegador';
  }

  return (Device.modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Android')).slice(0, 40);
}

export default function LoginScreen() {
  const { api, enterDemo, hasServer, notice, signIn } = useSession();
  const [step, setStep] = useState<Step>({ name: 'start' });
  const [error, setError] = useState('');

  const start = useCallback(async () => {
    setError('');
    setStep({ name: 'asking' });

    try {
      setStep({ name: 'waiting', pairing: await api.startPairing(deviceName()) });
    } catch (failure) {
      setError(errorMessage(failure));
      setStep({ name: 'start' });
    }
  }, [api]);

  const pairing = step.name === 'waiting' ? step.pairing : null;

  // Enquanto a pessoa não confirma no WhatsApp, pergunta ao servidor de tempos em tempos.
  useEffect(() => {
    if (!pairing) {
      return undefined;
    }

    let alive = true;
    let timer: ReturnType<typeof setTimeout>;

    const check = async () => {
      try {
        const claim = await api.claimPairing(pairing.id, pairing.secret);

        if (!alive) {
          return;
        }

        if (claim.status === 'approved') {
          await signIn(claim.token);

          return;
        }

        if (claim.status !== 'pending') {
          setStep({ name: 'ended', reason: claim.status === 'refused' ? 'refused' : 'expired' });

          return;
        }

        setError('');
      } catch (failure) {
        if (alive) {
          setError(errorMessage(failure));
        }
      }

      if (alive) {
        // O código tem validade: passou do horário, não adianta continuar perguntando.
        if (pairing.expiresAt && Date.parse(pairing.expiresAt) < Date.now()) {
          setStep({ name: 'ended', reason: 'expired' });
        } else {
          timer = setTimeout(check, pairing.pollAfterSeconds * 1000);
        }
      }
    };

    timer = setTimeout(check, pairing.pollAfterSeconds * 1000);

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, pairing, signIn]);

  return (
    <Screen testID="tela-entrar" title="SalvaMoney">
      <Txt tone="muted">Seu assistente de finanças, com a mesma conta do WhatsApp.</Txt>

      {notice ? <ErrorBox message={notice} /> : null}
      {error ? <ErrorBox message={error} /> : null}

      {step.name === 'waiting' ? (
        <Card testID="cartao-codigo">
          <Txt size="heading">Envie este código para o SalvaMoney no WhatsApp</Txt>
          <Txt selectable size="big" testID="codigo">{step.pairing.code}</Txt>
          <Txt tone="muted">
            Mande o código do seu WhatsApp, na conversa com o SalvaMoney. Ele vai perguntar se foi você. Responda sim e esta tela entra sozinha.
          </Txt>
          {step.pairing.whatsappLink ? (
            <Button label="Abrir o WhatsApp com o código" onPress={() => void Linking.openURL(step.pairing.whatsappLink as string)} testID="abrir-whatsapp" />
          ) : null}
          <Txt size="small" testID="aguardando" tone="muted">
            Aguardando a sua confirmação no WhatsApp…{formatTime(step.pairing.expiresAt) ? ` O código vale até ${formatTime(step.pairing.expiresAt)}.` : ''}
          </Txt>
          <Button kind="secondary" label="Cancelar" onPress={() => setStep({ name: 'start' })} />
        </Card>
      ) : (
        <Card>
          <Txt size="heading">Entrar com o seu WhatsApp</Txt>
          <View style={{ gap: Space.sm }}>
            <Txt tone="muted">1. Toque em gerar código.</Txt>
            <Txt tone="muted">2. Envie o código para o SalvaMoney, do seu WhatsApp.</Txt>
            <Txt tone="muted">3. Responda sim quando ele perguntar se foi você.</Txt>
          </View>
          {step.name === 'ended' ? (
            <Txt testID="fim-codigo" tone="danger">
              {step.reason === 'refused' ? 'O pedido foi recusado no WhatsApp. Se foi engano, gere outro código.' : 'O código venceu. Gere outro.'}
            </Txt>
          ) : null}
          {hasServer ? (
            <Button busy={step.name === 'asking'} label="Gerar código" onPress={() => void start()} testID="gerar-codigo" />
          ) : (
            <Txt testID="sem-servidor" tone="danger">
              Este aplicativo foi montado sem o endereço do servidor, então só a demonstração funciona.
            </Txt>
          )}
          <Txt size="small" tone="muted">Não pedimos senha de banco, código de autenticação nem número de cartão.</Txt>
        </Card>
      )}

      <Card>
        <Txt size="heading">Só quer conhecer?</Txt>
        <Txt tone="muted">A demonstração mostra as telas com números inventados. Nada é enviado nem guardado.</Txt>
        <Button kind="secondary" label="Ver demonstração" onPress={enterDemo} testID="ver-demo" />
      </Card>
    </Screen>
  );
}
