# Segurança e privacidade

O que o sistema faz hoje para proteger contas e dados, e o que ainda falta. Este documento descreve
controles técnicos. **Ele não é parecer jurídico, não garante conformidade com a LGPD e não garante
ausência de falhas.** Nenhum teste de invasão foi feito por terceiros.

## Quem pode fazer o quê

| Porta | Como prova quem é | O que alcança |
|---|---|---|
| Mensagem pelo WhatsApp | O provedor entrega o número de quem mandou. O servidor só aceita o provedor com `WEBHOOK_TOKEN` (Evolution) ou com a assinatura da Meta (API oficial) | A conta ligada àquele número |
| API do aplicativo (`/api/v1`) | Sessão do aparelho, criada depois de um "sim" enviado do WhatsApp da pessoa | A conta daquela sessão |
| Painel web (`/painel`) | Link pessoal pedido pelo WhatsApp, que vale 2 horas | A conta de quem pediu |
| Página de conexão do banco | Link de uso único pedido pelo WhatsApp | Registrar uma conexão bancária naquela conta |
| Aviso de conexão do Pluggy (`/api/banco/aviso/…`) | Não prova nada sozinho: o servidor pergunta ao Pluggy de quem é a conexão | Registrar, na conta de quem pediu, a conexão que nasceu do pedido dela |
| Rota antiga `/api/dashboard` | Uma chave única (`DASHBOARD_TOKEN`) | Ver "Riscos conhecidos" |
| Leitura por outros programas (`/api/public/v1` e `/mcp`) | Chave de acesso criada pela própria pessoa no aplicativo. Desligada por padrão (`FEATURE_PUBLIC_API`) | **Só leitura**, só da conta de quem criou a chave e só do que os escopos dela liberam. Ver [`api-publica.md`](api-publica.md) |
| Operador (`/admin` e `/api/admin`) | Uma senha única (`ADMIN_TOKEN`, 32 caracteres ou mais). Sem ela configurada, a tela e as rotas não existem | Contagens do sistema e a troca de plano de uma conta. **Nenhum gasto, saldo, conversa ou memória.** Ver [`planos.md`](planos.md) |

Regras que valem em todas:

- **A conta nunca vem de um parâmetro.** Nenhuma rota aceita telefone, código de conta ou id de outra
  pessoa para decidir de quem são os dados. Um id que pertence a outra conta responde "não existe".
- **Telefone digitado não prova nada.** Ligar um aparelho exige enviar um código do próprio WhatsApp e
  confirmar com "sim", vendo o nome do aparelho. O aplicativo só retira a sessão com um segredo que
  nunca aparece na tela nem passa pelo WhatsApp.
- **Comparações de segredo em tempo constante** (chave do webhook, token de conferência, assinatura).

## Sessões do aplicativo

- Chave aleatória de 32 bytes, entregue uma única vez. O banco guarda só o resumo SHA-256.
- Vence com 30 dias sem uso ou 180 dias no total. No máximo 10 aparelhos por conta.
- Vale só enquanto o número de WhatsApp continuar ligado à conta.
- A pessoa vê e desliga cada aparelho pelo aplicativo ou pelo WhatsApp (`meus aparelhos`).
- Sem cookie: um site estranho não consegue agir em nome de ninguém. Só os sites de
  `API_ALLOWED_ORIGINS` leem as respostas dentro de um navegador.
- Limite de tentativas por endereço de rede e por aparelho (tabela em [`api.md`](api.md)).

No aparelho, o aplicativo guarda a chave no cofre do sistema (Keychain, Keystore). No navegador, ela
fica no `sessionStorage`: vale para uma aba e some ao fechá-la. O aplicativo não tem segredo nenhum
dentro dele, só aceita servidor com `https://`, não mostra texto de erro vindo do servidor e, no
Android, não pede permissão de arquivos nem entra na cópia de segurança do aparelho. Detalhes e
limites em [`aplicativo.md`](aplicativo.md).

## Amigos, divisões e cobranças

Aqui duas contas se encontram, e cada uma só pode ver o que é das duas.

- **Dois PINs que nunca se misturam.** O **PIN de acesso** (8 números, 5 minutos, uso único) só serve para
  entrar no painel. O **PIN de amizade** (`SM-` e 6 letras e números) pode ser compartilhado e só serve para
  convidar: não entra em conta nenhuma, e trocar por outro desliga o anterior na hora.
- **O PIN de acesso só aparece na conversa privada de quem o pediu.** Ele não vai no endereço do painel, não passa pela
  IA, não fica na conversa guardada e sai mascarado do registro do servidor. Quem entra com ele é avisado no WhatsApp,
  com o nome do aparelho e o jeito de desconectar tudo.
- **Aviso só para quem pediu.** Os avisos da própria conta precisam de *ativar avisos*, saem de dia e no máximo duas vezes
  por dia. Cada um é conferido de novo na hora de sair, e para de sair assim que a pessoa desliga.
- **Convite não é amizade.** Nada é dividido nem cobrado antes de a outra pessoa aceitar.
- **O que um amigo vê:** o nome que a pessoa cadastrou, a data da amizade e as contas em que os dois estão.
  Saldo, renda, gastos, cartões, telefone e outros amigos nunca saem. Os testes conferem isso no perfil do
  amigo e procuram telefone e código interno em cada resposta da API.
- **Adivinhar não compensa.** Por dia e por pessoa: 30 procuras, 10 PINs errados, 15 convites e 5 trocas de
  PIN. A conta fica no banco: reiniciar o servidor não zera. O PIN que não existe e o de quem bloqueou dão a
  mesma resposta.
- **Bloquear** impede convites, divisões e cobranças novas, sem avisar a outra pessoa. O que já existia entre
  as duas continua de pé: bloquear ou remover alguém não apaga dívida de ninguém.
- **Cada ação confere de quem ela é.** Só quem deve aceita, recusa ou contesta. Só quem recebe confirma um
  pagamento. A cobrança de outra pessoa responde "não existe".
- **Identificadores.** Os da API são resumos feitos com uma chave do servidor (`chg_…`, `per_…`, `exp_…`).
  O código interno da conta não aparece em nenhum deles, e dois amigos recebem códigos diferentes para uma
  mesma terceira pessoa.
- **O valor que a pessoa viu é o que vale.** Aceitar ou confirmar um valor que mudou depois de aparecer na
  tela é recusado, com o valor novo na resposta.

Limite conhecido: o bloqueio é da conta. Se a pessoa bloqueada apagar tudo e criar outra conta, precisa ser
bloqueada de novo.

## Chaves de acesso de outros programas

Vêm desligadas (`FEATURE_PUBLIC_API`). Com a opção ligada, a pessoa pode autorizar outro programa (um
assistente de IA, uma planilha) a **ler** parte dos próprios dados.

- **Só leitura, por construção.** Não existe rota nem ferramenta de escrita. Um teste confere que o
  banco fica idêntico depois das leituras.
- **Só o dono cria.** A chave nasce no aplicativo, que por sua vez só entra com a confirmação pelo
  WhatsApp da pessoa. Pelo WhatsApp dá para ver e revogar, não para criar: o segredo ficaria no
  histórico da conversa.
- **Segredo de 256 bits, mostrado uma vez.** O banco guarda só o resumo SHA-256. Ele não vai para o
  log do servidor, para a atividade da conta nem para o cofre do aparelho.
- **Escopos.** `summary:read` e `expenses:read`, conferidos no servidor a cada pedido. No servidor
  MCP, a ferramenta fora do escopo nem aparece na lista.
- **Validade fixa** de 30, 90 ou 365 dias, sem renovação por uso. Até 5 chaves por conta.
- **Credenciais que não se misturam.** A chave de leitura não entra na API do aplicativo (não conversa,
  não muda nada, não cria outra chave) e a sessão do aplicativo não entra nas rotas de leitura.
- **Morre junto com o vínculo.** Revogação, validade vencida, `sair da conta`, `apagar meus dados` ou
  o número passar a outra conta encerram a chave, sem deixar registro órfão no banco.
- **Lista fechada do que sai.** A resposta é montada campo a campo. Não saem telefone, código de conta,
  nomes de outras pessoas, credencial de banco nem dado bruto de Open Finance. Em meta feita em
  conjunto sai só a parte de quem criou a chave.
- **Texto é entregue como dado.** Parte dele não foi a pessoa que escreveu (vem do banco, ou de um
  amigo que mandou uma cobrança ou criou uma meta em conjunto). Caracteres de controle e marcas
  invisíveis são retirados, o tamanho é limitado, campos de data só saem como data, e as instruções
  do servidor MCP dizem ao assistente para nunca tratar esse texto como ordem.
- **Limites:** 60 pedidos por minuto por chave; 30 chaves erradas a cada 10 minutos por endereço.

## Webhooks

- **Evolution:** `WEBHOOK_TOKEN` obrigatório fora do ambiente de desenvolvimento. Prefira enviar no
  cabeçalho `x-webhook-token`: a chave na URL (`?token=`) também é aceita, mas URLs costumam ficar
  gravadas em registros de servidores intermediários.
- **API oficial do WhatsApp:** assinatura HMAC-SHA256 sobre o corpo exato do pedido, com o segredo do
  app. Sem assinatura válida, nada é lido. Mensagens com mais de 7 dias são ignoradas.
- **Repetição:** uma mensagem repetida não é processada de novo (memória por 10 minutos, banco por 7
  dias). As chaves de repetição são guardadas como resumo, não em texto.

## Dinheiro e IA

- **Todo valor vem do servidor.** O modelo não tem acesso ao banco de dados nem executa consultas
  livres: ele só chama ferramentas com parâmetros validados, e cada ferramenta lê apenas a conta de
  quem está conversando.
- **Gravar exige o "sim" da pessoa**, lido pelo servidor. O modelo não consegue dizer "anotei" por
  conta própria: a resposta é conferida, e números que as ferramentas não devolveram barram a resposta.
- **Link só do servidor.** O modelo não escreve site, link nem e-mail: ele deduz o endereço pelo nome e pode
  mandar a pessoa para o site de um estranho. `src/ai/link-guard.js` barra a resposta que traz um, em qualquer
  texto escrito pela IA, e tira os links do que o modelo relê da conversa. Passam o `cvv.org.br`, os endereços
  `gov.br` e o nome de uma loja que está nos dados da pessoa ("Booking.com"), nunca um com o nome do SalvaMoney.
  O link do painel e o do banco são montados pelo servidor com `PANEL_URL` ou o domínio público do Railway e vão
  direto para a pessoa: o modelo não vê o endereço nem o código que está nele.
- **Texto que vem de fora é dado, não ordem.** Descrição de gasto, nome de loja, conteúdo de fatura e
  mensagem recuperada chegam ao modelo marcados como dados. A proteção de verdade não depende de o
  modelo obedecer: mesmo enganado, ele não grava sem confirmação nem inventa número.
- **Menos dado para fora.** Antes de ir ao provedor de IA, nome, sobrenome, apelidos de amigos, e-mail,
  CPF, telefone e código da conta são trocados por marcadores. Descrições importadas do banco não vão.
  Totais, categorias e metas vão: sem eles o assistente não teria o que explicar.
- **A pessoa decide.** A IA externa só funciona depois do aceite, e pode ser desligada a qualquer
  momento (`desativar IA`).
- **Teto de gasto.** Limite de custo por pessoa e para o sistema inteiro; ao atingir, o bot continua
  respondendo pelo motor de regras.

Detalhes em [`arquitetura-conversa.md`](arquitetura-conversa.md).

## Banco (Open Finance)

- O SalvaMoney nunca pede senha de banco. A pessoa entra na tela do próprio provedor.
- As chaves do provedor ficam só no servidor. Nunca vão para o navegador, para a conversa, para o log
  nem para o modelo.
- Uma conexão só é aceita quando o provedor confirma que ela nasceu do pedido daquela conta. O id de
  uma conexão informado pelo navegador, ou por um aviso recebido de fora, não basta.
- Só consulta. Não existe pagamento, Pix nem transferência.
- Desconectar encerra a conexão também no provedor; se ele não responder, o servidor repete até
  conseguir.
- O aceite vale para a empresa nomeada no aviso: trocar de provedor pede o aceite de novo.
- Aviso de provedor (webhook) só é lido com assinatura válida sobre o corpo exato, dentro de 5
  minutos, e a mesma entrega nunca roda duas vezes. O aviso é um sinal, nunca o dado.
- Dados de demonstração são recusados em produção e sempre avisados. Detalhes em
  [`open-finance.md`](open-finance.md).

## O que a pessoa controla

| Pedido | Comando |
|---|---|
| Ver o que o sistema guarda | `meus dados` |
| Receber uma cópia | `exportar meus dados` |
| Apagar a conta e tudo o que há nela | `apagar meus dados` (pede uma frase exata de confirmação) |
| Ver, corrigir e apagar o que a IA lembra | `o que você lembra de mim?`, `corrigir lembrança 1 para …`, `esquecer lembrança 1`, `apagar memória` |
| Ver a conversa recente guardada | A tela Conversa do aplicativo mostra a conversa que o servidor guarda para a IA, com o aviso de como apagar |
| Desligar a memória ou a IA | `desligar memória`, `desativar IA` |
| Ver e desligar aparelhos | `meus aparelhos`, `desconectar aparelho 1` |
| Ver e revogar o acesso de outros programas | `chaves de acesso`, `revogar chave 1`, `revogar todas as chaves`, ou a tela Conta do aplicativo |
| Desconectar o banco | `desconectar banco` |

A leitura da conversa recente pelo aplicativo (`GET /api/v1/chat/messages`) exige a sessão do
aparelho e não aceita parâmetro para escolher a conta. Ela devolve só quem falou, quando, por onde e o texto,
do jeito que está guardado: com documentos, e-mails e números longos já escondidos. Quem não aceitou
a IA, ou desligou a memória, recebe a lista vazia. O aplicativo não grava essa conversa no aparelho.

O aviso do que mudou (`GET /api/v1/sync`) também é só da conta da sessão. Ele diz o nome da parte que mudou
("gastos de setembro"), nunca um valor, um texto ou de quem veio, e nada disso é gravado.

Retenção: a conversa recente guardada para a IA é apagada depois de 30 dias. Lembranças têm origem,
data e confiança, e só viram "fato" quando a pessoa disse. Os gastos ficam até a pessoa apagar.
Um gasto apagado, pelo WhatsApp ou pelo painel, ainda pode ser recuperado por 30 dias e depois é apagado de vez. Quem
apaga todos os dados da conta apaga também os que estavam à espera.

Antes de cada versão nova, o servidor copia o banco inteiro para uma tabela do próprio banco
([detalhes](banco-de-dados.md#cópia-de-segurança-antes-de-cada-versão)). Essa cópia dura 7 dias. Quem apaga a conta nesse
intervalo sai do banco na hora, e da cópia quando ela vence.

## Registro de atividade

Cada conta tem uma lista das operações sensíveis (as últimas 200), que a própria pessoa consulta pelo
aplicativo: conta criada, aparelho conectado, recusado ou removido, IA aceita ou desligada, dados
exportados, memória apagada, banco conectado ou desconectado, chave de acesso criada, usada (uma vez
por dia por chave) ou revogada. Cada item guarda o tipo, a data, o canal
e, no máximo, um nome curto (do aparelho, do banco ou da chave). Nunca guarda valor em dinheiro, texto de
conversa, telefone inteiro nem endereço de rede. A lista some junto com a conta.

## Log técnico

- Telefones aparecem mascarados e o texto das mensagens não é gravado, a menos que
  `LOG_SENSITIVE_DATA=true`. **Não ligue isso em produção.**
- De erros de serviços externos ficam só o status e o código, nunca o corpo da resposta.
- Chaves e segredos nunca são escritos no log (há testes para isso na API oficial do WhatsApp).

## Segredos

- Só em variáveis de ambiente do Railway. Nunca no repositório, que é público.
- Nunca cole senha, chave, QR code ou o `WEBHOOK_TOKEN` em conversa, print ou chamado.
- Se uma chave vazar: troque no serviço de origem, atualize a variável e reinicie.

## Dependências

`npm audit --omit=dev` apontava 20 falhas conhecidas em dezembro de 2026. Dez foram corrigidas sem
mudar versões principais, entre elas as duas críticas. Restam dez moderadas, todas trazidas pelo
`firebase-admin`; a correção exige a versão principal seguinte dele, que ainda não foi avaliada. Com a
produção inteira no PostgreSQL, a saída mais simples é remover o Firebase.

O aplicativo tem as próprias dependências, em `mobile/`. Lá o `npm audit` aponta 24 avisos, nenhum
crítico: 20 moderados nas ferramentas de montagem do Expo, que rodam no computador de quem monta e
não no celular, e 4 altos nas ferramentas de teste. O conserto oferecido para os moderados é voltar
seis versões do Expo; não foi aplicado. Detalhes em [`aplicativo.md`](aplicativo.md).

Os testes do servidor e os do aplicativo rodam sozinhos no GitHub a cada envio; os do servidor, com
um PostgreSQL de verdade.

## Riscos conhecidos

| Risco | Situação |
|---|---|
| **Conexão do WhatsApp por QR code.** A Evolution ligada por QR code usa o protocolo do WhatsApp Web, que não é a API oficial. O WhatsApp pode bloquear o número, e isso tira o bot do ar para todo mundo | O adaptador da API oficial está escrito e testado contra um servidor de mentira. Ligar depende de uma conta na Meta, de um número e de custo: decisão do dono. Para vender o serviço, é o caminho recomendado |
| **Rota antiga `/api/dashboard`**: uma chave única para todos | Substituída pela API v1. Desligar quando o aplicativo estiver no ar |
| **Limites de uso na memória do processo** | Valem para um servidor só e zeram ao reiniciar |
| **Senha única do operador** | Não há conta por operador nem registro de quem fez a troca de plano. Quem tem a senha consegue descobrir se um número é cliente. A troca aparece na atividade da conta afetada |
| **O servidor fala com o banco como dono de tudo** | O isolamento entre contas é garantido pelo código e pelos testes, não por regras do banco. A coluna de dono já existe para quando houver um leitor que justifique regras por linha |
| **Dados em repouso** | A proteção é a do provedor de banco. Não há criptografia por campo |
| **Dados agregados vão ao provedor de IA** | Escolher o provedor é escolher para onde vão. Ver [`provedores-de-ia.md`](provedores-de-ia.md) |
| **Um número de WhatsApp que muda de dono** | Quem ficar com o número fala pela conta. Não há segundo fator. Mitigação possível: pedir confirmação extra depois de muito tempo sem uso |
| **Cópias de segurança** | Dependem do Railway. Não há rotina própria nem teste de restauração |
| **Chave de acesso vazada** | Quem tiver a chave lê os dados que ela libera até alguém revogar ou a validade acabar. A lista mostra o último uso e a atividade registra o uso uma vez por dia, o que ajuda a perceber, mas não impede |
| **Texto hostil lido por um assistente de IA** | Um gasto pode ter como descrição uma frase feita para enganar o assistente que lê pela chave, e nem toda descrição é escrita pela própria pessoa: algumas vêm do banco ou de um amigo com quem ela divide contas. O servidor limpa e avisa que é dado; a defesa final é do assistente. A chave só lê, então esse texto não muda nada no SalvaMoney. Mas um assistente que também tenha outras ferramentas (e-mail, navegador, arquivos) pode ser levado a usá-las errado, inclusive para mandar os dados a outro lugar |
| **O servidor MCP nunca foi usado por um assistente de verdade** | Foi conferido com o cliente oficial do protocolo, em ensaio local. O login por OAuth que a especificação descreve não foi feito: só funcionam programas que aceitam uma chave fixa no cabeçalho |
| **Chave da sessão no navegador** | No site, a chave fica no `sessionStorage`, e um script malicioso dentro da página conseguiria lê-la. O site não carrega script de terceiros e deve ser servido com a política de segurança de conteúdo descrita em [`aplicativo.md`](aplicativo.md). No celular a chave fica no cofre do sistema |
| **O aplicativo nunca rodou em um celular** | Foi testado por testes automáticos e no navegador. O comportamento no Android e no iPhone, incluindo o cofre e as permissões, ainda não foi visto em um aparelho |
| **Nada disso foi testado por terceiros** | Sem teste de invasão e sem revisão jurídica |

## O que falta para tratar dados de clientes pagantes

Lista de trabalho, não de conformidade:

1. Política de privacidade e termos de uso escritos por quem responde por eles.
2. Definir o encarregado de dados e o canal de atendimento ao titular.
3. Contrato de tratamento de dados com cada fornecedor (banco de dados, IA, Open Finance, WhatsApp).
4. Rotina de cópia de segurança com restauração testada.
5. Plano de resposta a incidentes: quem avisa quem, em quanto tempo.
6. Revisão de segurança por terceiros antes de abrir para o público.
