# Colocar o SalvaMoney no ar

O bot roda em um serviço do Railway ligado a este repositório. Quando a branch conectada recebe uma mudança, o Railway [publica a versão nova sozinho](https://docs.railway.com/deployments/github-autodeploys). Por isso, faça os passos 1 a 3 antes de juntar a versão nova na `main`.

## 1. Guarde uma cópia dos dados

No [console do Firebase](https://firebase.google.com/docs/database/manage-data-console), abra **Realtime Database**, aba **Data**, e escolha **Export JSON** no menu de três pontos. O arquivo tem dados pessoais: guarde no seu computador, nunca no GitHub.

A versão nova só acrescenta informações. A cópia é a sua garantia.

## 2. Confira o serviço no Railway

O projeto tem três serviços: o bot, a Evolution API e o Postgres dela. Sem um plano ativo, o Railway [para todos](https://docs.railway.com/pricing/free-plan) e recusa publicações com `Your trial has expired`. Se for o caso, escolha um plano na página **Plans** e ligue de novo o Postgres, a Evolution e o bot, nessa ordem.

Depois, em **Settings** do serviço do bot, confira:

- **Repositório e branch:** este repositório, na `main`.
- **Domínio público:** precisa existir um, como `https://salvamoney-bot.up.railway.app`. O painel usa esse endereço sozinho.
- **Healthcheck Path:** `/health`. Assim a versão nova [só entra no lugar da antiga](https://docs.railway.com/deployments/healthchecks) depois de responder.
- **Réplicas:** uma só. O bot organiza as mensagens na própria memória.

## 3. Preencha as variáveis

Em **Variables**, use **New Variable** ou cole várias de uma vez no **RAW Editor**. As mudanças [só valem depois de clicar em **Deploy**](https://docs.railway.com/variables). Chaves e senhas ficam só ali: nunca em conversa, print ou no GitHub.

**Sem estas, o bot não funciona:**

| Variável | O que é |
| --- | --- |
| `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE` | O endereço, a chave e o nome da instância do WhatsApp na Evolution API |
| `FIREBASE_DB_URL` | O endereço do Realtime Database |
| `FIREBASE_SERVICE_ACCOUNT_BASE64` | O arquivo da conta de serviço do Firebase, em base64. Se o serviço já usa outra das opções do `.env.example`, mantenha |
| `WEBHOOK_TOKEN` | Um texto longo inventado por você, só com letras e números. Sem ele, o bot recusa todas as mensagens |
| `DASHBOARD_TOKEN` | Outro texto longo, diferente do primeiro |

**Para foto, áudio e IA:** toda chamada paga precisa de preço e cotação, para respeitar o limite do mês. Sem isso, ela fica bloqueada.

```env
GROQ_API_KEY=
USD_BRL_RATE=
AI_MONTHLY_BUDGET_BRL=60
ADMIN_PHONE=
GROQ_TEXT_PRICE_INPUT_USD_PER_MTOK=0.80
GROQ_TEXT_PRICE_OUTPUT_USD_PER_MTOK=4.00
GROQ_FALLBACK_PRICE_INPUT_USD_PER_MTOK=0.17
GROQ_FALLBACK_PRICE_OUTPUT_USD_PER_MTOK=0.36
GROQ_LEGACY_PRICE_INPUT_USD_PER_MTOK=0.17
GROQ_LEGACY_PRICE_OUTPUT_USD_PER_MTOK=0.36
GROQ_AUDIO_PRICE_USD_PER_HOUR=0.04
GROQ_VISION_PRICE_USD_PER_REQUEST=0.004
```

- `USD_BRL_RATE` é a cotação do dólar no dia. `ADMIN_PHONE` é o seu WhatsApp com 55 e DDD, só números, para o aviso de gasto com IA.
- Preços conferidos em 27/12/2026 na página da [Groq](https://console.groq.com/docs/models). O da foto é uma estimativa para cima. Eles mudam: confira antes de colar.
- A IA que conversa e lê fotos é o [Qwen 3.8 27B](https://console.groq.com/docs/model/qwen/qwen3.8-27b), um modelo aberto que roda nos servidores da Groq. Ele está em teste lá e tem [limite de uso](https://console.groq.com/docs/rate-limits): veja o da sua conta nas configurações da Groq. Se o Qwen falhar em uma conversa, o bot tenta o GPT-OSS 20B, outro modelo aberto.
- A Groq diz que [não guarda as mensagens por padrão](https://console.groq.com/docs/your-data), mas pode manter registros por até 30 dias para investigar erro ou abuso. Para evitar isso, ligue **Zero Data Retention** nas configurações de dados da conta.
- Se o serviço ainda usa um modelo que a Groq [desligou](https://console.groq.com/docs/deprecations), o bot troca pelo atual e avisa no log.

**Para cada pessoa ligar o próprio banco pelo WhatsApp:** no [painel do Pluggy](https://dashboard.pluggy.ai), crie uma aplicação e copie as duas chaves dela.

```env
FEATURE_BANK_SYNC=true
PLUGGY_CLIENT_ID=
PLUGGY_CLIENT_SECRET=
PLUGGY_INCLUDE_SANDBOX=true
```

Com `PLUGGY_INCLUDE_SANDBOX=true`, aparecem os bancos de teste do Pluggy. Teste com um deles e depois troque por `false`. O link enviado usa o domínio público do serviço, como o painel. Para ligar só o seu banco pelo Meu Pluggy, siga [este guia](pluggy-preview.md).

### Guardar os dados no Railway, em vez do Firebase

O bot copia tudo do Firebase para um Postgres na primeira publicação, confere a cópia e só então entra no ar. O Firebase fica como estava. Faça isso com o bot parado, para nenhum gasto ficar de fora.

1. No projeto, crie um Postgres só para o SalvaMoney, separado do Postgres da Evolution. Com o nome `salvamoney-db`, por exemplo.
2. No serviço do bot, crie as variáveis `STORAGE_BACKEND=postgres` e `DATABASE_URL=${{salvamoney-db.DATABASE_URL}}`. Mantenha as do Firebase: a cópia usa elas.
3. Em **Settings**, preencha **Pre-Deploy Command** com `npm run migrate:postgres -- --apply`. Se a cópia falhar, o Railway [não publica](https://docs.railway.com/deployments/pre-deploy-command). Nas próximas publicações, o comando vê que os dados já estão lá, não mexe neles e guarda uma [cópia de segurança](banco-de-dados.md#cópia-de-segurança-antes-de-cada-versão) por 7 dias.
4. Publique e procure `Cópia concluída e conferida` no log.

Antes de mudar, saiba:

- **O site antigo para de acompanhar o bot**, porque ele lê e grava direto no Firebase. Use o painel (`FEATURE_WEB_PANEL=true` e a mensagem `painel`).
- **Feche o Firebase depois que tudo estiver funcionando.** Na aba **Rules** do Realtime Database, publique as regras de [`database.rules.json`](../database.rules.json). Com elas, só o servidor do bot consegue ler a cópia antiga.
- **Não deixe o plano vencer.** Sem plano pago, o Railway [apaga os volumes depois de um prazo](https://docs.railway.com/pricing/plans).
- **Para voltar ao Firebase**, troque para `STORAGE_BACKEND=firebase`. O que foi anotado no Postgres não volta junto.

## 4. Ligue o WhatsApp ao bot

Na Evolution API, abra os webhooks da instância:

- **URL:** `https://SEU-DOMINIO/webhook?webhook_token=SEU_WEBHOOK_TOKEN`
- **Evento:** `messages.upsert`
- **webhookBase64:** ligado, para receber foto e áudio

Confira também se a instância está conectada. Depois de muito tempo parada, pode ser preciso ler o QR code outra vez.

## 5. Teste

Abra `https://SEU-DOMINIO/health`. A resposta certa começa com `{"ok":true`. Depois, mande pelo WhatsApp, de um número que ainda não tem conta:

1. `oi`. O bot pergunta se você quer criar a conta. Responda `sim` e diga o seu nome: a conta fica ligada ao seu número, sem senha nem código
2. `recebo 3000 todo dia 5` e `meu saldo é 1000`, com os seus números
3. `gastei 50 almoço` e, em seguida, `desfazer`
4. `quanto posso gastar?` e `fechamento semanal`
5. a foto de um comprovante e um áudio curto
6. `sair da conta` e depois `entrar`, para ver que a conta volta sozinha

## 6. O que já vem ligado

Estes recursos funcionam sem nenhuma variável. Mande a mensagem de teste para conferir. Para desligar um deles, crie a variável com o valor `false` e clique em **Deploy**: os dados continuam guardados.

| Variável | Mensagem de teste |
| --- | --- |
| `FEATURE_FRIENDS` e `FEATURE_SPLITS` | `adicionar amigo 11 98888-7777`, com o WhatsApp de alguém que também tem conta (ou o PIN de amizade da pessoa), e `sim`. Depois que ela responde `aceitar amigo`: `dividir 80 mercado com Carlos` e `sim`. Do outro celular, `aceito` e depois `paguei`; no seu, `recebi` |
| `FEATURE_CARDS` | `adicionar cartão Nubank fecha dia 3 vence dia 10` |
| `FEATURE_FINANCIAL_ADVISOR` | `orientação financeira` |
| `FEATURE_SPENDING_INSIGHTS` | `quanto gastei com comida esse mês?` e `raio-x` |
| `FEATURE_FINANCIAL_EDUCATION` | `temas` e `próxima aula` |
| `FEATURE_PERSONALIZATION` | `me chame de` com o seu nome e `minhas dicas` |
| `FEATURE_SHARED_GOALS` | `criar meta viagem 3000` e `convidar Carlos para a meta viagem`, com o nome de um amigo seu |
| `FEATURE_PERSONALITIES` | `personalidades` |

Sem variável nenhuma também funcionam: `como investir` (o bot pergunta o seu perfil de investidor e adapta as sugestões), `qual é o meu perfil de investidor?`, `como você fala comigo?`, `fala mais formal` e `sem emoji`.

O convite para um amigo que ainda não tem conta leva um link para a conversa com o bot. O bot descobre o próprio número na primeira mensagem que recebe. Se o link não aparecer, crie a variável `BOT_WHATSAPP_NUMBER` com o número do bot, só com dígitos (55, DDD e número).

## 7. Ligue os outros recursos, um por vez

Estes começam desligados, porque dependem de uma chave de fora ou mandam mensagem por conta própria. Crie a variável com o valor `true`, clique em **Deploy** e mande a mensagem de teste. Para desligar, troque por `false`.

| Variável | Mensagem de teste |
| --- | --- |
| `FEATURE_WEB_PANEL` | `painel` |
| `FEATURE_BANK_SYNC` | `conectar banco`. Precisa das chaves do Pluggy, no passo 3 |
| `FEATURE_PROACTIVE_MESSAGES` | Não tem mensagem: envia os lembretes das cobranças entre amigos |
| `FEATURE_CONVERSATIONAL_AI` | `por onde eu começo a organizar minha vida?`. O bot pede o seu `aceito` antes de usar a IA. Leia o quadro abaixo antes de ligar |
| `FEATURE_INVESTMENT_RESEARCH` | `pesquisar investimentos`. Precisa de `BRAVE_API_KEY` e do [preço da busca](https://api-dashboard.search.brave.com/documentation/pricing) em `BRAVE_PRICE_USD_PER_1000_REQUESTS` |

### Antes de ligar a conversa por IA

Com `FEATURE_CONVERSATIONAL_AI=true`, o que não é comando direto vira conversa com um modelo de IA, que consulta os dados da pessoa pelas ferramentas do servidor e escreve a resposta. **Isso gasta por uso**, na conta do provedor escolhido.

1. Escolha o provedor e crie a chave de API na conta de desenvolvedor dele. Assinatura pessoal de ChatGPT ou do Claude não serve: a API é cobrada à parte.
2. Preencha a chave (por exemplo `ANTHROPIC_API_KEY`) e a fila de modelos em `AI_MODELS`, com o preço de cada um. O formato e os exemplos estão em `docs/provedores-de-ia.md`. Modelo sem preço fica bloqueado.
3. Confira os tetos: `AI_MONTHLY_BUDGET_BRL` (sistema inteiro, padrão R$ 60) e `AI_USER_MONTHLY_BRL` (por pessoa, padrão R$ 6). Ao chegar no teto, a IA para e o resto do bot continua.
4. Antes de liberar para todo mundo, meça o modelo: `npm run eval:ia -- --confirmo-gasto` (`docs/avaliacao-conversa.md`).

O que muda para quem usa: o bot mostra um aviso de privacidade novo, dizendo para qual empresa os dados da conversa vão, e pede `aceito`. Quem já tinha aceitado a versão antiga vê o aviso uma vez. Trocar de provedor depois pede o aceite de novo.

Para voltar atrás sem desligar tudo: `AI_AGENT=false` devolve o comportamento antigo (a IA só escolhe um pedido de uma lista), e `AI_NARRATE=false` faz as respostas curtas do bot saírem com o texto do servidor, sem passar pelo modelo.

## Se algo der errado

Os avisos aparecem no log do serviço, no Railway.

| O que acontece | O que fazer |
| --- | --- |
| Os serviços aparecem parados, ou o Railway responde `Your trial has expired` | Escolha um plano e ligue os serviços de novo, como no passo 2 |
| `O Firebase não respondeu` ou `Não foi possível copiar` no log | Confira as variáveis do Firebase e o `DATABASE_URL`. Nada foi copiado, e o Firebase está como antes |
| `❌ Variáveis ausentes` no log | Preencha as variáveis que ele lista |
| O bot não responde e o log mostra `Webhook recusado` | O token do endereço na Evolution está diferente do `WEBHOOK_TOKEN` |
| O bot não responde e o log não mostra `Webhook recebido` | Confira o endereço, o evento e se a instância do WhatsApp está conectada |
| O banco foi autorizado, mas o `conectado ✅` não chegou | Espere 15 minutos: o Pluggy avisa o bot quando a conexão termina. Se não vier, envie `conectar banco` de novo. Nos registros do serviço deve aparecer `conexão registrada pelo aviso do provedor` |
| `conectar banco` responde que ainda não está pronta | Confira `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` e se o serviço tem domínio público |
| Foto e áudio não funcionam | Confira `GROQ_API_KEY`, os preços da Groq, `USD_BRL_RATE` e o `webhookBase64` |
| A IA não responde e o log mostra `[ai]` com `bloqueado_` | Falta preço ou cotação, ou o limite do mês acabou |
| A IA quase nunca responde e o log mostra `[ai]` com `timeout` | Apague `GROQ_TEXT_TIMEOUT_MS` e `DEEPSEEK_TIMEOUT_MS`, se existirem: um valor curto ali corta a conversa no meio. Sem elas, cada tarefa usa o próprio tempo. Se ainda acontecer, aumente só o da conversa: `AI_TASK_TIMEOUT_MS=agent_chat:20000` |
| O log mostra `groq-text` com `error` muitas vezes | O limite de uso do Qwen pode ter acabado. O modelo reserva responde enquanto isso. Veja o limite na conta da Groq |
| A versão nova deu problema | Em **Deployments**, abra os três pontos da última versão boa e escolha [**Rollback**](https://docs.railway.com/guides/roll-back-bad-deploy). Código e variáveis voltam como estavam |
