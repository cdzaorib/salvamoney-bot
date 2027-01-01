# WhatsApp: provedores

O bot fala com o WhatsApp por um provedor, escolhido na variável `WHATSAPP_PROVIDER`:

| Valor | Provedor | Situação |
|---|---|---|
| `evolution` (padrão) | Evolution API | Em uso. Nada mudou |
| `cloud` | API oficial do WhatsApp (Cloud API, da Meta) | Pronta no código e desligada. **Nunca foi testada com a Meta de verdade:** os testes usam uma Meta de mentira |

Qualquer outro valor (ou nenhum) mantém a Evolution, com um aviso no log. O bot não troca de provedor
sozinho, não cadastra número, não envia modelo para aprovação e não contrata nada: tudo isso é com você.

Trocar de provedor não muda contas, conversas nem dados. O resto do bot não sabe qual está ligado.

## O que muda de um para o outro

| | Evolution | API oficial |
|---|---|---|
| Um aviso que pede resposta ("Carlos dividiu uma conta com você") | Texto com opções numeradas | Botões, lista ou texto com opções numeradas |
| Perguntas no meio da conversa | Texto com opções numeradas | Igual |
| Quem pode receber | O bot envia para qualquer pessoa | Só quem escreveu ao bot nas últimas 24 horas. Fora disso, só um modelo aprovado pela Meta |
| Saber se a mensagem chegou | O bot não acompanha | Sim: enviada, entregue, lida ou não entregue |
| O que o bot recebe | Texto, áudio, foto, CSV, OFX e contato. Para PDF, Excel e outros arquivos, ele responde o que mandar no lugar | O mesmo, mais o toque em um botão ou em uma lista |
| Custo | O da sua Evolution | Da Meta: [confira na página da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) |

Os botões ficam desligados na Evolution de propósito: no WhatsApp comum eles não funcionam de forma
estável, e a pessoa poderia não ver o que responder. As opções numeradas sempre vão escritas.

## Evolution (como está hoje)

As mensagens chegam em `POST /webhook`, protegido por `WEBHOOK_TOKEN`, e as respostas saem por
`EVOLUTION_API_URL`.

## API oficial: como funciona aqui

### Receber

- **Endereço:** `https://SEU-DOMINIO/webhook/whatsapp`. A Meta confere o endereço com a frase de
  `WHATSAPP_CLOUD_VERIFY_TOKEN`.
- **Assinatura:** cada pedido precisa trazer a assinatura da Meta sobre o corpo exato, feita com o segredo
  do app. Sem ela, o bot responde 401 e não lê nada.
- **Repetidas:** a Meta entrega de novo, por até 7 dias, o que não foi confirmado. Cada mensagem é atendida
  uma vez: há uma lista na memória (10 minutos) e um registro no banco (7 dias). Mais velhas do que isso
  são ignoradas.
- **Várias de uma vez:** são atendidas em ordem, e uma com defeito não atrapalha as outras.
- **Arquivos:** até 20 MB. Se um não abrir, a pessoa é avisada.
- **Ignorados:** figurinha, vídeo, localização, reação, outros tipos de documento, mensagens de grupo e as de
  outro número do mesmo app.

### Enviar

- Nos avisos, até 3 respostas possíveis viram botões. De 4 a 10, ou com um nome comprido demais para um botão,
  viram uma lista. O que não cabe nos limites da Meta sai em texto, com as opções numeradas. Se a Meta recusar
  os botões, o texto vai no lugar.
- Um texto longo sai em partes de até 4.000 caracteres.
- Se a pessoa mandou outra mensagem antes de receber a resposta, a resposta vai citando a mensagem certa.
- Mostrar os dois risquinhos azuis é opcional e vem desligado (`WHATSAPP_CLOUD_MARK_READ=true` liga).

### A regra das 24 horas

A Meta só deixa o bot escrever livremente para quem mandou uma mensagem a ele nas últimas 24 horas. Cada
mensagem da pessoa recomeça a contagem. O bot anota a hora da última mensagem de cada um e respeita a regra
antes de enviar, sem nenhum atalho:

| Situação | O que acontece |
|---|---|
| A pessoa escreveu há menos de 24 horas | A mensagem sai normalmente |
| Passou disso, e há um modelo configurado para aquele aviso | Sai o modelo |
| Passou disso, sem modelo | **Não sai.** A conta, o convite ou o pagamento continuam valendo e aparecem em *pendências* quando a pessoa abrir a conversa |

Um aviso de conta ou um convite de amizade que não saiu por causa disso espera na fila, por até 30 dias. Quando a pessoa
escreve, o bot responde e, logo depois, manda o aviso. De vários iguais sobre a mesma conta, só vai o mais novo.

O fechamento da semana é tentado até o fim da hora marcada. Se não sair, fica para a semana seguinte.

### Modelos aprovados

Um modelo é um texto fixo que **você** envia para a Meta aprovar, no Gerenciador do WhatsApp. O bot não tem
nenhum de fábrica. Só estes avisos podem usar modelo: conta nova (`cobranca`), convite de amizade
(`convite`), lembrete (`lembrete`), pagamento informado (`pagamento`) e fechamento da semana (`relatorio`).
Os outros esperam a pessoa escrever.

**Comece por estes dois.** Eles só chamam a pessoa para a conversa:

| | Aviso novo | Fechamento da semana |
|---|---|---|
| Nome sugerido | `aviso_novo` | `fechamento_da_semana` |
| Idioma e categoria | Português (BR), Utilidade | Português (BR), Utilidade |
| Texto | `Você tem um aviso novo no SalvaMoney, sobre uma conta ou um convite de amizade. Toque no botão para ver aqui na conversa.` | `O seu fechamento da semana no SalvaMoney está pronto, com o resumo dos seus gastos. Toque no botão para ver aqui na conversa.` |
| Botão (resposta rápida) | `Ver pendências` | `Fechamento semanal` |

O nome do botão é um comando do bot: não troque. Se o painel reclamar do acento, `Ver pendencias` também
funciona. Depois de aprovados, coloque isto em `WHATSAPP_CLOUD_TEMPLATES`, em uma linha só:

```json
{ "cobranca": { "nome": "aviso_novo", "idioma": "pt_BR" }, "convite": { "nome": "aviso_novo", "idioma": "pt_BR" }, "lembrete": { "nome": "aviso_novo", "idioma": "pt_BR" }, "pagamento": { "nome": "aviso_novo", "idioma": "pt_BR" }, "relatorio": { "nome": "fechamento_da_semana", "idioma": "pt_BR" } }
```

Quem não responde ao "aviso novo" é chamado no máximo uma vez por semana. Ele não conta como o aviso em si:
ninguém pode aceitar com um "sim" uma conta que não viu.

**Modelos completos, para depois.** Trazem os dados e os botões de resposta, e valem como o próprio aviso. Só são
usados quando dizem exatamente o que houve: um pedido para mudar o valor ou a data espera a pessoa escrever.

| Aviso | Texto sugerido | `variaveis` | Botões e `botoes` |
|---|---|---|---|
| `convite` | `Olá! {{1}} quer adicionar você como amigo no SalvaMoney, para dividir contas. Os gastos de cada um continuam só de cada um. Você aceita?` | quem | Aceitar (`aceitar`), Recusar (`recusar`) |
| `cobranca` | `Olá! {{1}} incluiu você em uma conta no SalvaMoney. Conta: {{2}}. Valor da sua parte: {{3}}. Nada entra nos seus gastos antes da sua resposta.` | quem, conta, valor | Aceitar (`aceitar`), Recusar (`recusar`) |
| `pagamento` | `Olá! {{1}} informou um pagamento para você no SalvaMoney. Conta: {{2}}. Valor: {{3}}. O dinheiro já chegou?` | quem, conta, valor | Recebi (`recebi`), Ainda não recebi (`nao_recebi`) |
| `lembrete` | `Olá! Este é um lembrete do seu acerto com {{1}} no SalvaMoney. Conta: {{2}}. Valor: {{3}}. Quando acertar, toque no botão.` | quem, conta, valor | Já paguei (`paguei`), Vou pagar outro dia (`outro_dia`), Parar de lembrar (`silenciar`) |

```json
{ "cobranca": { "nome": "conta_nova", "idioma": "pt_BR", "variaveis": ["quem", "conta", "valor"], "botoes": ["aceitar", "recusar"] } }
```

- **Categoria:** peça Utilidade, porque o aviso fala de algo da própria conta da pessoa. Quem decide é a Meta,
  e o convite pode acabar como Marketing. O preço depende da categoria.
- **Exemplos que o painel pede:** use dados inventados, como "Carlos", "Restaurante" e "50 reais". A Meta cita
  símbolos como `$` entre os motivos de recusa.
- **Se a Meta recusar um texto,** não reescreva para esconder do que se trata. O bot funciona sem ele.
- Um modelo com erro na configuração fica de fora, com um aviso no log. Os outros continuam valendo.

### Quando uma mensagem não sai

O log mostra o número do erro e o que ele quer dizer, sem telefone, texto nem chave.

| O que houve | Exemplos | O que o bot faz |
|---|---|---|
| Falha passageira | 130429, 131016, 131056 | Na resposta a quem escreveu, tenta mais 2 vezes em segundos. Um aviso fica para a fila |
| Fora das 24 horas | 131047 | Para de enviar até a pessoa escrever |
| Problema na sua conta ou na configuração | 190 (chave vencida), 100 ou 803 (identificador errado), 131042 (pagamento), 133010 (número não registrado) | Não insiste. Alguém precisa resolver no painel da Meta ou nas variáveis |
| A pessoa não pode receber, ou a Meta não aceita o conteúdo | 131026, 131049, 132015 | Não repete |
| A Meta não respondeu a tempo | | Não repete a resposta, porque ela pode ter saído. Um aviso fica para a fila: em um caso raro, a pessoa o recebe duas vezes |

Um modelo recusado, ou sem resposta da Meta, também não se repete: a mesma pessoa fica um dia sem receber outro, ou
uma semana se ela não pode ou não quer receber.

Se vier um número sem explicação, a [lista da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes/)
diz o que ele é.

A Meta às vezes aceita a mensagem e só depois avisa que ela não chegou. O bot anota no log de que assunto ela
era e **nunca reenvia sozinho**.

## Antes de decidir

- **Número:** o que está em uso no WhatsApp precisa ser apagado do WhatsApp para entrar na API oficial, e depois
  não funciona mais no aplicativo do celular. Prefira um número novo, com o atual na Evolution. As pessoas
  precisam escrever para o número novo, e o antigo para de responder quando o bot troca de provedor: avise antes.
- **Custo:** pelo resumo da página de preços, desde 1º de outubro de 2026 as mensagens de atendimento também são
  cobradas depois de uma cota mensal gratuita. Não há preço neste guia:
  [confira na página da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).
- **Regras de uso, a dúvida mais séria.** Tire com a Meta antes de gastar qualquer coisa:
  - A [política comercial do WhatsApp](https://whatsappbusiness.com/policy/) cita cobrança de dívidas e
    empréstimo entre pessoas entre os negócios não permitidos. O bot divide contas entre amigos e envia
    lembretes. Descreva o recurso como ele é e pergunte se é aceito.
  - Os [termos da plataforma](https://www.whatsapp.com/legal/business-solution-terms) têm uma parte sobre
    provedores de inteligência artificial, e há uma
    [página de preço própria](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers.md)
    para eles. O bot conversa com IA: confirme se isso vale para você.
  - Cada pessoa precisa ter [aceitado receber as mensagens](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in)
    e poder parar.

## Passo a passo para ativar

**Faça primeiro em um segundo serviço no Railway, com outro banco de dados.** O bot de hoje continua no ar
pela Evolution enquanto você testa. As telas da Meta mudam de nome; os links levam à página oficial de cada passo.

**Na Meta**

- [ ] 1. Crie a conta empresarial e um app com o WhatsApp ([primeiros passos](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started)).
- [ ] 2. Escolha o número. A Meta oferece um [número de teste](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers.md), que fala com até 5 telefones cadastrados: comece por ele.
- [ ] 3. Crie um usuário do sistema e gere a chave de acesso dele, com as permissões `business_management`,
  `whatsapp_business_messaging` e `whatsapp_business_management`.
- [ ] 4. Anote o identificador do número, o identificador da conta do WhatsApp, o segredo do app e a versão da API.
- [ ] 5. [Registre o número na API](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/registration).
  Ter o número no painel não basta. O PIN tem 6 algarismos: se o número já tem a confirmação em duas etapas, é o
  mesmo; se não tem, você escolhe um agora e guarda.

  ```bash
  curl -X POST "https://graph.facebook.com/VERSAO/ID-DO-NUMERO/register" \
    -H "Authorization: Bearer CHAVE-DE-ACESSO" -H "Content-Type: application/json" \
    -d '{ "messaging_product": "whatsapp", "pin": "SEU-PIN" }'
  ```

**No Railway, no serviço de teste**

- [ ] 6. Preencha as cinco variáveis obrigatórias ([tabela](#variáveis)). O log de início diz se falta alguma.
- [ ] 7. Mude `WHATSAPP_PROVIDER` para `cloud`. A partir daqui, aquele serviço para de atender pela Evolution.
  Com uma variável faltando ou errada, o bot não sobe e o log diz qual é.

**De volta à Meta**

- [ ] 8. Em WhatsApp > Configuração, [cadastre o webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint):
  endereço `https://SEU-DOMINIO/webhook/whatsapp` e a mesma frase de `WHATSAPP_CLOUD_VERIFY_TOKEN`. O log
  mostra "A Meta conferiu o endereço do webhook". Só funciona depois do passo 7.
- [ ] 9. Assine o campo `messages`. É o único necessário: as confirmações de entrega vêm nele.
- [ ] 10. Deixe o app em modo ao vivo (*Live*). A Meta avisa que, em desenvolvimento, parte dos avisos não chega.
- [ ] 11. Confira tudo com o comando abaixo, na pasta do projeto, com as mesmas variáveis em um arquivo `.env` (ele
  não vai para o repositório). O comando só lê: não envia mensagem e não muda nada.

  ```bash
  node scripts/whatsapp-check.js                                        # só a configuração, sem usar a internet
  node scripts/whatsapp-check.js --consultar-meta --conta=ID-DA-CONTA   # pergunta à Meta sobre número, app e modelos
  ```

  Se ele disser que nenhum app está inscrito na conta, falta este pedido, uma vez:

  ```bash
  curl -X POST "https://graph.facebook.com/VERSAO/ID-DA-CONTA/subscribed_apps" -H "Authorization: Bearer CHAVE-DE-ACESSO"
  ```

- [ ] 12. Envie os modelos para aprovação, preencha `WHATSAPP_CLOUD_TEMPLATES` quando forem aprovados e rode o
  comando do passo 11 de novo.
- [ ] 13. Faça os testes abaixo. Só depois repita os passos no serviço principal, com o número definitivo. Se a
  variável `BOT_WHATSAPP_NUMBER` estiver preenchida, troque o número nela também.

Os comandos com a chave preenchida não vão para conversa, print nem repositório.

## Como testar

| Faça | O certo é |
|---|---|
| Mande "oi" | A resposta chega em segundos |
| Mande um áudio com um gasto, uma foto de nota, uma fatura ou um extrato em CSV e um em OFX | O bot entende cada um |
| Divida uma conta com um amigo que escreveu ao bot hoje | O aviso chega com botões, e o toque em "Aceitar" aceita aquela conta |
| Divida uma conta com quem não escreve há mais de 24 horas | Chega o modelo. Sem modelo, não chega nada, e o log diz "Fora das 24 horas" |

Com o número de teste, o erro 131030 no log quer dizer que aquele telefone ainda não foi cadastrado no painel do app.

## Como voltar para a Evolution

1. No Railway, mude `WHATSAPP_PROVIDER` para `evolution`. Por isso, não apague as variáveis `EVOLUTION_*`.
2. Confira se a instância da Evolution está conectada e se o webhook dela aponta para `/webhook`.
3. Mande "oi". Nenhum dado muda na troca, nem na volta.

Um número que foi para a API oficial não volta sozinho para a Evolution: ele precisa sair da API e ser ativado de
novo no aplicativo do WhatsApp. É mais um motivo para usar um número novo.

## Variáveis

Só valem com `WHATSAPP_PROVIDER=cloud`. Nesse caso as `EVOLUTION_*` deixam de ser exigidas. Ficam só no
Railway, nunca em conversa, print ou repositório.

| Variável | De onde vem |
|---|---|
| `WHATSAPP_CLOUD_ACCESS_TOKEN` | A chave de acesso do usuário do sistema |
| `WHATSAPP_CLOUD_API_VERSION` | A versão mostrada no painel do app, no formato `v23.0`. Não tem padrão, de propósito. Cada versão [vence um dia](https://developers.facebook.com/docs/graph-api/changelog/versions) |
| `WHATSAPP_CLOUD_APP_SECRET` | O segredo do app, nas configurações básicas dele |
| `WHATSAPP_CLOUD_PHONE_NUMBER_ID` | O identificador do número no painel. Não é o telefone |
| `WHATSAPP_CLOUD_VERIFY_TOKEN` | Uma frase longa, inventada por você e repetida no painel (passo 8) |
| `WHATSAPP_CLOUD_TEMPLATES` | Opcional. Os [modelos aprovados](#modelos-aprovados) |
| `WHATSAPP_CLOUD_MARK_READ` | Opcional. `true` mostra os risquinhos azuis |

## O que foi confirmado, e o que não foi

Consulta feita em 30/12/2026. **O site de documentação da Meta não abre de onde este trabalho foi feito.** O que vem
dele foi lido pelos resumos da busca, e não nas páginas: vale abrir os links antes de ativar.

| Assunto | Fonte oficial |
|---|---|
| Formato dos botões, listas, citação, marcar como lida, modelos, arquivos, confirmações de entrega e erros; registro do número e inscrição do app | Arquivo [`facebook/openapi`](https://github.com/facebook/openapi/blob/main/business-messaging-api_v23.0.yaml), versão 23.0 |
| Conferência do endereço e assinatura | Código da Meta em [`WhatsApp-Nodejs-SDK`](https://github.com/WhatsApp/WhatsApp-Nodejs-SDK) e [`whatsapp-business-jaspers-market`](https://github.com/fbsamples/whatsapp-business-jaspers-market) |
| Regra das 24 horas | Resumo de [mensagens de atendimento](https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages/) |
| Repetição por até 7 dias e tamanho do pedido (3 MB) | Resumo de [webhooks](https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks/) |
| Números dos erros, e o que é passageiro | Resumos de [códigos de erro](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes/) e das [novidades](https://developers.facebook.com/documentation/business-messaging/whatsapp/changelog/) |
| Ordem e repetição das confirmações de entrega | Resumo de [confirmações](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status) |
| Limites, revisão e categorias dos modelos | Resumos de [componentes](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components.md), [revisão](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review) e [categorias](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization) |
| Tamanho do texto (4.096) e dos arquivos | Resumos de [texto](https://developers.facebook.com/docs/whatsapp/cloud-api/messages/text-messages) e [arquivos](https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media/) |
| Situação do número (`CONNECTED`) | Resumo de [números](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers) |

**Sem confirmação**, e escrito para não causar estrago se for diferente:

- Como tudo se comporta com a Meta de verdade. Nada foi enviado a ela.
- Se uma reação reabre as 24 horas. O bot conta que não.
- O que chega quando a pessoa toca no botão de um modelo simples. O bot espera o nome do botão; se vier outra
  coisa, a pessoa pode escrever `pendências`.
- Se nomes de botão com acento são aceitos nos modelos. A página fala em "alfanuméricos".
- Se o app precisa de verificação da empresa ou de política de privacidade para ficar em modo ao vivo.
- Se o número de teste também precisa do passo 5. O comando do passo 11 responde.
- Se o número de teste aceita celulares brasileiros que, no WhatsApp, estão sem o nono dígito. Se o erro 131030
  aparecer com um telefone já cadastrado, cadastre-o também sem o 9.
- O sentido exato do erro 131048, sobre o qual as páginas se contradizem. O bot não insiste.

## Limites conhecidos

- **Quem usa nome de usuário e esconde o telefone** não é atendido: o bot conhece cada pessoa pelo número. O log
  registra "sem o telefone de quem mandou".
- **As perguntas no meio da conversa** continuam em texto numerado, nos dois provedores: só os avisos levam botões.
- **Avisos fora da fila** (convite de meta em dupla, aviso do banco, alerta de gasto com IA) não são tentados de
  novo. Para receber o alerta de gasto, o `ADMIN_PHONE` precisa ter escrito ao bot nas últimas 24 horas.
- **A Meta recebe a confirmação antes de o bot terminar o trabalho.** Se o servidor cair nesse instante, a
  mensagem se perde. Na Evolution é igual.
- **O registro de entregas** fica só na memória, sem o texto das mensagens. Depois de um reinício, uma falha ainda
  aparece no log, mas sem o assunto.
- **A hora da última mensagem** fica em `plataforma/janelasWhatsapp`, com um código no lugar do telefone. Apaga-se
  sozinha: em 1 dia, ou em 7 se a pessoa foi chamada por um modelo.

## Para quem mexe no código

O contrato que os dois provedores cumprem está no começo de `src/channels/whatsapp.js`. O mais importante:
`sendMessage.tracked` devolve `{ id, ok, reason? }`, e `reason` só vem quando repetir não adianta:
`fora_da_janela` (sai quando a pessoa escrever) ou `recusada` (não sai). `registerWebhook` aceita `onStatus`, que
recebe cada notícia de entrega. Hoje ninguém o usa: as falhas vão só para o log.

| Arquivo | O que faz |
|---|---|
| `src/channels/whatsapp.js` | Escolhe o provedor e lê o corpo dos webhooks |
| `src/channels/inbound.js` | O caminho de uma mensagem recebida, igual para os dois |
| `src/channels/whatsapp-cloud.js` | Envio e webhook da API oficial |
| `src/channels/cloud-*.js` | As regras: conteúdo, erros, janela, modelos, entregas, recebimento e conferência |
| `src/providers/whatsapp.js` | Envio pela Evolution |

Testes: `test/whatsapp-contract.test.js` roda as mesmas conferências nos dois provedores. Os
`test/whatsapp-cloud*.test.js` sobem o webhook de verdade com uma Meta de mentira, e
`test/whatsapp-check.test.js` confere a configuração e os exemplos deste guia.
