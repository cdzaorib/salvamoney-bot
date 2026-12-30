import { Landscape } from '@/components/workspace';
import { css } from '@/components/workspace-style';
import * as Device from 'expo-device';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, TextInput, View } from 'react-native';

import { Button, Card, ErrorBox, Screen, Txt } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Space, useAppTheme } from '@/lib/theme';
import type { Pairing } from '@/lib/types';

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

  const { colors } = useAppTheme();
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const digits = phone.replace(/\D/g, '');
  const number = !phone.trim().startsWith('+') && digits.length <= 11 ? '55' + digits : digits;
  const ready = /^\d{10,15}$/.test(number) && digits.length >= 10 && pin.length === 8;
  const field = { borderWidth: 1, borderRadius: 12, borderColor: colors.border, color: colors.text, padding: 14, fontSize: 18 };

  async function enter() {
    if (!ready || busy || step.name === 'asking') return;
    setBusy(true);
    setError('');
    try {
      const token = await api.loginPin(number, pin, deviceName());
      setPin('');
      if (token) await signIn(token);
      else setError('Confira o WhatsApp e o PIN. Se já passaram 5 minutos, peça outro PIN.');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const start = useCallback(async () => {
    setError('');
    setPin('');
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
      {Platform.OS === 'web' ? <div className="sm"><style>{css}</style>
        <article className="hero"><Landscape/><small>SALVAMONEY</small><h2>Seu dinheiro em um só lugar.</h2>
          <span>A mesma conta que você usa no WhatsApp.</span></article></div> :
        <Txt tone="muted">Seu assistente de finanças, com a mesma conta do WhatsApp.</Txt>}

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
          {hasServer ? (
            <View style={{ gap: Space.sm }}>
              <Txt>Para entrar, peça o PIN ao seu SalvaMoney no WhatsApp.</Txt>
              <Txt tone="accent">Envie “PIN” na conversa privada com o bot.</Txt>
              <Txt size="small">WhatsApp com DDD</Txt>
              <TextInput accessibilityLabel="WhatsApp com DDD" keyboardType="phone-pad" autoComplete="tel"
                value={phone} onChangeText={setPhone} maxLength={24} editable={!busy}
                placeholder="(21) 90000-0000" placeholderTextColor={colors.muted} style={field} />
              <Txt size="small">PIN de acesso</Txt>
              <TextInput accessibilityLabel="PIN de acesso" keyboardType="number-pad" autoComplete="one-time-code"
                secureTextEntry value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, '').slice(0, 8))}
                editable={!busy} placeholder="8 dígitos" placeholderTextColor={colors.muted} style={field}
                onSubmitEditing={() => void enter()} />
              <Txt size="small" tone="muted">Vale por 5 minutos. Nunca compartilhe seu PIN de acesso.</Txt>
              <Button label="Entrar com PIN" disabled={!ready || step.name === 'asking'} busy={busy} onPress={() => void enter()} />
              <Txt size="small" tone="muted">Prefere confirmar pelo WhatsApp? Gere um código e envie ao bot.</Txt>
            </View>
          ) : null}
          {step.name === 'ended' ? (
            <Txt testID="fim-codigo" tone="danger">
              {step.reason === 'refused' ? 'O pedido foi recusado no WhatsApp. Se foi engano, gere outro código.' : 'O código venceu. Gere outro.'}
            </Txt>
          ) : null}
          {hasServer ? (
            <Button kind="secondary" disabled={busy} busy={step.name === 'asking'} label="Gerar código" onPress={() => void start()} testID="gerar-codigo" />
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
        <Button disabled={busy || step.name === 'asking' || step.name === 'waiting'} kind="secondary" label="Ver demonstração" onPress={enterDemo} testID="ver-demo" />
      </Card>
    </Screen>
  );
}
