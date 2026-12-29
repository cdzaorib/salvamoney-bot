# WhatsApp: provedores

O bot fala com o WhatsApp por um provedor, escolhido na variável `WHATSAPP_PROVIDER`:

| Valor | Provedor | Situação |
|---|---|---|
| `evolution` (padrão) | Evolution API, a que está no ar hoje | Em uso |
| `cloud` | API oficial do WhatsApp (Cloud API, da Meta) | Escrito e testado contra um servidor de mentira. **Nunca foi ligado à Meta de verdade.** |

Qualquer outro valor (ou nenhum) mantém a Evolution, com um aviso no log. Uma variável antiga com
outro nome não impede o bot de subir.

O resto do bot não sabe qual provedor está ligado: ele só recebe uma mensagem no formato comum
(telefone, texto, arquivo, id da mensagem) e pede para enviar um texto. Trocar de provedor não muda
contas, conversa, memória nem dados.

## Evolution (como está hoje)

Nada mudou. As mensagens chegam em `POST /webhook`, protegido por `WEBHOOK_TOKEN`, e as respostas
saem por `EVOLUTION_API_URL`.

## API oficial (Cloud API)

### O que o adaptador faz

- **Conferência do endereço.** A Meta chama `GET /webhook/whatsapp` com `hub.mode=subscribe`,
  `hub.verify_token` e `hub.challenge`. O bot devolve o `hub.challenge` só quando o token é o de
  `WHATSAPP_CLOUD_VERIFY_TOKEN`.
- **Assinatura de cada mensagem.** Cada `POST /webhook/whatsapp` precisa trazer
  `X-Hub-Signature-256: sha256=…`, o HMAC-SHA256 do corpo exato do pedido com o segredo do app
  (`WHATSAPP_CLOUD_APP_SECRET`). Sem assinatura válida, o bot responde 401 e não processa nada.
- **Repetição.** A Meta reenvia por até 7 dias o que não foi confirmado, e isso gera mensagens
  repetidas. O bot confirma na hora (200), trabalha depois, e não processa duas vezes a mesma
  mensagem: há a lista em memória dos últimos 10 minutos e o registro no banco, que dura 7 dias.
  Mensagens com mais de 7 dias são ignoradas.
- **Só o número do bot.** Eventos de outro número do mesmo app (`phone_number_id` diferente de
  `WHATSAPP_CLOUD_PHONE_NUMBER_ID`) são ignorados.
- **Tipos de mensagem.** Texto, áudio, foto, fatura em CSV, resposta de botão ou lista e contato
  compartilhado chegam ao bot. Áudio, foto e CSV são baixados da Meta em dois pedidos, os dois com a
  chave de acesso, com limite de 20 MB. Figurinha, vídeo, localização, reação e avisos de entrega são
  ignorados, como já acontece na Evolution.
- **Envio.** `POST https://graph.facebook.com/{versão}/{id do número}/messages`, com
  `Authorization: Bearer`. Respostas longas saem em partes de até 4.000 caracteres.
- **Log.** A chave de acesso, o segredo do app e o corpo das respostas da Meta nunca vão para o log.
  De um envio recusado ficam só o status e o código numérico do erro.

### O que o adaptador não faz

- **Mensagens por iniciativa do bot fora da janela de atendimento.** Lembretes, relatório semanal e
  avisos a amigos são enviados como texto comum. A plataforma da Meta restringe mensagens iniciadas
  pela empresa a modelos aprovados; o envio de modelos **não foi implementado**. Com este provedor,
  esses envios podem ser recusados pela Meta, e o bot registra a recusa sem tentar contornar.
- **Marcar como lida, botões e listas no envio.** Não implementado.

### Variáveis

Só são exigidas com `WHATSAPP_PROVIDER=cloud`. Nesse caso as `EVOLUTION_*` deixam de ser exigidas.

| Variável | De onde vem |
|---|---|
| `WHATSAPP_CLOUD_ACCESS_TOKEN` | Chave de acesso do app na Meta |
| `WHATSAPP_CLOUD_API_VERSION` | A versão da Graph API mostrada no painel do app, no formato `v23.0`. Não tem padrão, de propósito |
| `WHATSAPP_CLOUD_APP_SECRET` | Segredo do app (usado para conferir a assinatura) |
| `WHATSAPP_CLOUD_PHONE_NUMBER_ID` | Id do número de WhatsApp no painel do app |
| `WHATSAPP_CLOUD_VERIFY_TOKEN` | Uma frase longa e aleatória, criada por você e repetida no painel da Meta |

Essas chaves ficam só nas variáveis do Railway. Nunca em conversa, print ou repositório.

### O que depende de você para ligar

1. Criar o app na Meta, com o produto WhatsApp, e ter um número habilitado na API oficial.
2. Conferir, na documentação e no painel da Meta, **o preço atual** das conversas e **o que acontece
   com o número que hoje está no aplicativo do WhatsApp** quando ele passa para a API oficial. Nenhum
   dos dois pontos foi conferido aqui.
3. Preencher as cinco variáveis no Railway e trocar `WHATSAPP_PROVIDER` para `cloud`.
4. No painel do app, apontar o webhook para `https://SEU-DOMINIO/webhook/whatsapp`, com o mesmo
   token de conferência, e assinar o campo `messages`.
5. Mandar uma mensagem de teste e acompanhar o log.

Trocar de provedor gera custo e muda o número em uso: só com a sua autorização.

## De onde vieram os formatos

O site da documentação da Meta não pôde ser aberto nesta sessão de trabalho (o endereço está fora da
rede permitida). Os formatos foram conferidos em duas fontes:

- o código do SDK oficial da Meta para Node.js, no repositório `WhatsApp/WhatsApp-Nodejs-SDK`
  (conferência do webhook, assinatura, corpo do envio, tipos das mensagens recebidas);
- os resumos das páginas oficiais devolvidos pela busca: [criar o endpoint do webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint),
  [referência do webhook de mensagens](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages),
  [mídia](https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media/),
  [mensagens de texto](https://developers.facebook.com/docs/whatsapp/cloud-api/messages/text-messages) e
  [configurar webhooks](https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks/).

Dois pontos ficaram **sem confirmação** e estão escritos de forma a não quebrar se forem diferentes:
o limite exato de caracteres de uma mensagem de texto (o bot corta em 4.000) e o formato do contato
compartilhado (se vier diferente do esperado, a mensagem é ignorada).

Antes de ligar em produção, vale abrir a documentação atual e conferir esses formatos de novo.

## Testes

`test/whatsapp-cloud.test.js` sobe o webhook de verdade e uma "Meta" de mentira, e confere: a
conferência do endereço, a assinatura sobre o corpo exato, a recusa sem assinatura, a mensagem
repetida, a mensagem antiga, o evento de outro número, o download de áudio, foto e CSV com a chave, o
arquivo grande demais, a resposta em partes e o log sem segredos. `test/routes-webhook.test.js`
continua cobrindo a Evolution.
