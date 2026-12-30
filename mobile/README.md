# Aplicativo do SalvaMoney

Um código só, em TypeScript, que vira aplicativo de Android, de iPhone e site (React Native com Expo).
Usa a mesma conta do WhatsApp e não guarda dados nem faz conta com dinheiro: tudo vem do servidor,
pela [API v1](../docs/api.md).

O que existe, o que falta, como publicar e o que foi (e não foi) testado está em
[`docs/aplicativo.md`](../docs/aplicativo.md).

## Rodar

Precisa de Node 22.13 ou mais novo.

```bash
npm ci
```

```bash
cp .env.example .env
```

Preencha `EXPO_PUBLIC_API_URL` no `.env` com o endereço do servidor. Sem ele, o aplicativo abre só com
a demonstração.

| Para | Comando |
|---|---|
| Abrir no navegador | `npx expo start --web` |
| Abrir no celular pelo Expo Go (lendo o QR code) | `npx expo start --go` |
| Conferir os tipos | `npm run typecheck` |
| Rodar os testes | `npm test` |
| Gerar o site (pasta `dist/`) | `npm run export:web` |

No servidor, a API do aplicativo precisa estar ligada (`FEATURE_APP_API=true`) e, para o site, o
endereço dele precisa estar em `API_ALLOWED_ORIGINS`.
