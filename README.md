# 💰 SalvaMoney Bot — WhatsApp

Assistente financeiro no WhatsApp. Anota gastos, junta banco, fatura e lançamentos manuais, mostra quanto ainda está livre até o próximo salário e ajuda a guardar e a investir.

- O [guia do assistente financeiro](docs/assistente-financeiro.md) explica cada recurso, com os comandos e as regras de cálculo. Também traz a configuração do Qwen e a migração para PostgreSQL.
- O [guia do banco](docs/pluggy-preview.md) explica como ligar o banco e como a conciliação funciona.
- O [guia para colocar no ar](docs/colocar-no-ar.md) leva do backup até o primeiro teste no WhatsApp.
- O [guia do banco de dados](docs/banco-de-dados.md) explica as migrações do PostgreSQL e o formato com uma linha por conta.
- A [arquitetura](docs/arquitetura.md) mostra como as partes se encaixam; a [API](docs/api.md) traz os contratos do aplicativo e do navegador.
- A [integração com o painel web](docs/web-integration.md) é o contrato completo de amigos, divisões, cobranças, pagamentos, pendências e notificações, com os tipos em TypeScript e um servidor de ensaio para testar no computador.
- O [aplicativo](docs/aplicativo.md) (Android, iPhone e navegador) fica em [`mobile/`](mobile): o que ele faz, o que falta e como rodar.
- O [guia do WhatsApp](docs/canais-whatsapp.md) explica os dois provedores (Evolution e API oficial).
- [Open Finance](docs/open-finance.md) explica os provedores de dados bancários (Pluggy, demonstração e o estado do Banco MCP).
- [Inteligência financeira](docs/inteligencia-financeira.md) mapeia importação de documentos, simulações, previsão e exportação.
- [Planos, limites e métricas](docs/planos.md) descreve o catálogo de planos (sem cobrança), os limites de uso e a tela do operador.
- [Leitura por outros programas](docs/api-publica.md) descreve as chaves de acesso, a API de leitura e o servidor MCP (desligados por padrão).
- [Segurança e privacidade](docs/seguranca.md) lista os controles e os riscos conhecidos.
- O [roteiro](docs/roadmap.md) diz o que está feito, o que falta e o que depende do dono do projeto.

## Recursos

**No dia a dia**

- Registro de gastos por texto, áudio e imagem, com parcelas lançadas nos meses seguintes
- Conciliação com o banco: importa as compras, liga ao que já foi anotado e não conta o pagamento da fatura como gasto
- Revisão de compras e parcelas que parecem repetidas, uma por vez
- Fechamento semanal com o que está livre até o salário e o que precisa de atenção
- Assinaturas, aviso de aumento e despesas anuais, como o IPVA, divididas pelos meses que faltam
- Categorias que aprendem com as correções de cada pessoa
- Resumo mensal, resumo do dia e consultas por categoria ou lugar

**Guardar e investir**

- Quanto é bom, muito bom e excelente guardar, conforme a renda e o que cabe nos gastos
- Metas com nome, para uma pessoa ou para o casal
- Conversa sobre investimentos, com simulação pela Selic do Banco Central e sugestões conforme o perfil de cada pessoa: conservador, moderado ou arrojado
- Plano financeiro e pesquisa de investimentos com fontes

**Com outras pessoas**

- Amigos adicionados pelo PIN de amizade ou pelo número de WhatsApp. Amigo não vê saldo, renda nem gastos
- Divisões de contas iguais, por valor ou por percentual, parceladas ou de todo mês, com prévia antes de enviar
- Cada um aceita, recusa ou contesta a própria parte. Nada é dívida antes do aceite, nem pago antes de quem recebe confirmar
- Pagamento em partes, parcelas combinadas, compensação quando os dois se devem e uma lista única do que está pendente
- Vários cartões com ciclo estimado de fatura e parcelamentos
- Lembretes de fechamento e vencimento

**Do jeito de cada um**

- Conta ligada ao número de WhatsApp: sem senha, sem código, e com um convite para criar a conta logo na primeira mensagem
- Com a IA ligada, é ela que escreve as respostas, acompanhando o jeito de a pessoa escrever e o que foi dito antes; não há frases prontas por tom. Os números vêm sempre do servidor
- Sem a IA, o bot responde com textos curtos e iguais para todo mundo; desabafos como "tô sem grana" já vêm com os números da própria pessoa
- Frases livres, ajuda por assunto e explicação de termos, como CDB e reserva de emergência
- Assistente com IA (Qwen, modelo aberto, na Groq), com consentimento individual, e seis personalidades de conversa
- Painel no navegador, com link pessoal enviado pelo WhatsApp

O que a pessoa pede sobre os próprios dados funciona sem ligar nada, e amigos, divisões e cartões já vêm ligados. IA, painel, banco, pesquisa e lembretes automáticos só ligam com a feature flag de cada um (veja [Feature flags e rollback](#-feature-flags-e-rollback)).

## 🚀 Deploy no Railway (grátis)

Para atualizar um bot que já existe, siga o [passo a passo para colocar no ar](docs/colocar-no-ar.md): backup, variáveis, testes e como voltar atrás.

### 1. Crie conta no Railway
Acesse: https://railway.app e entre com GitHub.

### 2. Suba os arquivos
- Crie um repositório no GitHub com esses arquivos
- No Railway: New Project → Deploy from GitHub Repo

### 3. Configure as variáveis de ambiente
No Railway, vá em **Variables** e adicione cada linha do `.env`.

Use `.env.example` como base. Mantenha tokens reais fora do repositório.

Variáveis novas para produção (detalhes no `.env.example`):

- IA: `GROQ_TEXT_MODEL`, `GROQ_FALLBACK_MODEL`, `AI_CONSENT_VERSION`. Para usar a DeepSeek: `AI_TEXT_PROVIDER=deepseek` e `DEEPSEEK_API_KEY`
- Banco: `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET` para o link do WhatsApp, ou `PLUGGY_PERSONAL_CONNECTIONS` para o Meu Pluggy ([como preencher](docs/pluggy-preview.md))
- Painel web: `APP_WEB_URL`, o endereço publicado, e o mesmo endereço em `API_ALLOWED_ORIGINS` ([contrato](docs/web-integration.md#16-do-whatsapp-para-o-painel))
- Painel antigo e link do banco: `PANEL_URL`, só quando o bot não está no domínio público do Railway
- Pesquisa: `BRAVE_API_KEY`
- Custos: `AI_MONTHLY_BUDGET_BRL` e divisão por categoria, `ADMIN_PHONE`, `USD_BRL_RATE` e as tarifas `*_PRICE_*` (obrigatórias para qualquer chamada externa, inclusive áudio e imagem)
- Modelos Groq: `GROQ_TEXT_MODEL=qwen/qwen3.8-27b` para conversar, `GROQ_MODEL=openai/gpt-oss-20b` para achar a categoria de um gasto e `GROQ_VISION_MODEL=qwen/qwen3.8-27b` para fotos. Os antigos `llama-3.1-8b-instant` e `llama-4-scout` [foram desligados](https://console.groq.com/docs/deprecations); quem ainda tem esses nomes nas variáveis usa os novos, com um aviso no log
- Flags: `FEATURE_*`. Amigos, divisões, cartões e o que personaliza a conversa já vêm ligados; IA, pesquisa, lembretes automáticos, painel e banco só ligam com `true` ([tabela](#-feature-flags-e-rollback))
- Convite de amigos: `BOT_WHATSAPP_NUMBER`, só quando o bot não descobre o próprio número sozinho
- Timeouts/schedulers: `AI_*_MS`, `BRAVE_TIMEOUT_MS`, `PROACTIVE_*`. Deixe `GROQ_TEXT_TIMEOUT_MS` e `DEEPSEEK_TIMEOUT_MS` vazias: cada tarefa de IA tem o seu tempo ([tabela](docs/provedores-de-ia.md#qual-tarefa-usa-qual-modelo))

O envio automático do fechamento semanal fica ativo por padrão, mas só alcança quem pediu pelo WhatsApp com `ativar fechamento semanal`. Para desativar a rotina no processo, configure:

```env
WEEKLY_REPORT_SCHEDULER_ENABLED=false
```

### 4. Pegue a URL do servidor
O Railway vai gerar uma URL tipo:
`https://salvamoney-bot-production.up.railway.app`

### 5. Configure o Webhook na Evolution API
No painel da Evolution API:
- Vá em **Webhooks**
- Cole a URL: `https://SUA-URL.railway.app/webhook?webhook_token=SEU_WEBHOOK_TOKEN`
- Ative o evento de mensagens: **messages.upsert**

---

## 💬 Comandos do Bot

| Mensagem | O que faz |
|---|---|
| `oi` · `criar conta` · `entrar` · `sair da conta` | A conta é o próprio número de WhatsApp: sem senha nem código. Quem ainda não tem recebe a pergunta "quer criar a sua?" |
| `como você fala comigo?` · `fala mais formal` · `sem emoji` | Preferências de conversa: valem para as respostas escritas pela IA (o `sem emoji` vale para tudo) |
| `tô sem grana` · `tô preocupado com as contas` · `quero me organizar` · `tenho medo de investir` | Acolhe e mostra o que ajuda: quanto ainda dá para gastar, o retrato da semana, o plano financeiro ou por onde começar a investir |
| `recebo 3000 todo dia 5` | Guarda a renda e diz quanto é bom, muito bom e excelente guardar |
| `gastei 50 almoço` · `35 uber` · `mercado 120,50` | Registra o gasto na categoria certa |
| `comprei um tênis de 300 em 3x` | Lança as três parcelas, uma em cada mês |
| `quanto posso gastar?` · `posso gastar 300?` | Mostra o que está livre até o salário |
| `fechamento semanal` | Junta tudo: livre, contas até o salário, gastos da semana e compras para revisar |
| `raio-x` · `detalhar alimentação` · `comparar meses` | Divide os gastos por tipo e por lugar: delivery, mercado, iFood |
| `minhas dicas` · `me chame de Cris` · `sou iniciante` | Dicas com os números da pessoa e o jeito de falar com ela |
| `temas` · `próxima aula` · `por que investir?` | Aulas curtas sobre dinheiro |
| `conectar banco` · `saldo bancário` · `extrato bancário` | Liga o banco por um link seguro e mostra as contas |
| `conciliar banco` · `revisar duplicadas` | Lê o banco e pergunta sobre o que parece repetido |
| `quanto devo guardar?` · `guardei 300` · `como investir` | Metas de economia e investimentos |
| `qual é o meu perfil de investidor?` · `sou moderado` | As sugestões de investimento seguem o perfil: conservador, moderado ou arrojado |
| `mover uber para Trabalho` | Corrige a categoria e pergunta se vale para as próximas compras |
| `aluguel 1200 todo dia 10` · `contas a pagar` | Contas de todo mês e o que falta pagar. Sem o dia ou o valor, o bot pergunta |
| `boleto 300 dia 28` | Separa o dinheiro de uma conta que se paga uma vez só, até o pagamento |
| `minhas assinaturas` · `despesa anual IPVA 1800 em janeiro` | Mensalidades, aumentos e contas do ano |
| `criar meta viagem 5000 até dezembro` | Cria uma meta e diz quanto guardar por mês |
| `resumo do mês` · `hoje` · `lista` | Mostra os gastos anotados |
| `apagar último` · `apagar mercado` | Apaga o último na hora; pelo nome, mostra a lista e pergunta qual |
| `mercado R$ 50` · `mercado 50 uber 20` · “recebi 3000 e paguei 900 de aluguel” | Anota um gasto, dois de uma vez ou atende pedidos diferentes na mesma mensagem |
| `desfazer` · `errei, foi 700` | Volta atrás ou corrige o valor do que acabou de ser anotado: gasto, conta, fatura, dinheiro guardado, saldo ou salário |
| `mudar aluguel para 950` · `não paguei a luz` | Muda o valor de uma conta ou tira um pagamento anotado, pelo nome |
| `pin` · `abrir meu painel` | Envia o PIN de acesso e o endereço do painel web (com `FEATURE_APP_API=true` e `APP_WEB_URL`) |
| `ativar avisos` · `desativar avisos` | Liga e desliga os avisos da conta no WhatsApp: meta alcançada, limite passado, fatura vencendo |
| `ajuda` · `ajuda guardar` | Mostra os assuntos ou os comandos de um deles |

Não é preciso decorar comandos. O bot também entende perguntas do dia a dia, como “tô gastando muito com delivery?”, “dá pra comprar um celular de 1500 em 10x?”, “vou fechar o mês no azul?” e “o que é CDB?”.

A lista completa está no [guia](docs/assistente-financeiro.md) e nas seções abaixo.

---

## 🤖 Arquitetura de IA

**A IA interpreta e escreve. O servidor calcula, confere, autoriza e grava.** Detalhes, decisões e
custos em [`docs/arquitetura-conversa.md`](docs/arquitetura-conversa.md).

| Responsável | Função |
|---|---|
| Código local (motor de regras) | parsers, cálculos, permissões, validações, prévias e gravações. Funciona sem IA |
| Modelo de conversa (`AI_MODELS`) | entende a conversa, decide qual ferramenta consultar e escreve a resposta (somente com consentimento) |
| Modelo rápido (`AI_MODELS_FAST`) | diz com naturalidade respostas curtas do motor, explica um termo e resume a conversa |
| Groq Whisper e visão | transcrição de áudio e leitura de fotos |
| Brave Search API | pesquisa atual de investimentos, só quando o usuário pede |

O fornecedor da conversa se troca por configuração (Groq, DeepSeek, Gemini, OpenAI, Anthropic, Ollama
ou qualquer serviço compatível): ver [`docs/provedores-de-ia.md`](docs/provedores-de-ia.md).

Fluxo de toda mensagem:

1. O motor de regras tenta primeiro (gastos, divisões, cobranças, cartões, relatórios, o `sim`).
2. Se é conversa, a mensagem **sanitizada** vai para o modelo, que consulta os dados por ferramentas
   do servidor (`panorama`, `buscar_gastos`, `consultar`, `calcular`…). Ele não acessa o banco.
3. Para gravar, o modelo só **prepara**: o servidor mostra a prévia e espera o `sim`. O valor só é
   aceito se a pessoa escreveu aquele número.
4. A resposta é conferida antes do envio. Número que não veio de ferramenta nem da pessoa, "anotei"
   sem ter gravado ou "Pix feito": o modelo refaz uma vez; se errar de novo, vai uma resposta mínima
   só com os dados conferidos.

Garantias:

- **Idempotência:** cada mensagem do webhook usa o `messageId` como chave (gravada como hash). Retry, webhook repetido após reinício, `sim` duplicado ou resposta duplicada do modelo não duplicam gravações.
- **Prazos e queda de fornecedor:** cada chamada tem tempo máximo; estourou, falhou ou recusou, o próximo modelo da fila assume. Três falhas seguidas tiram o modelo da fila por um minuto. Uma única nova tentativa, só em erro passageiro.
- **Nenhum número inventado:** vale para a conversa e para os resumos, planos e relatórios reescritos pela IA.
- **O sim nunca é interpretado pelo modelo:** quem confirma é a pessoa, e quem lê a confirmação é o servidor.
- **Falha de IA nunca bloqueia** registro, correção, consulta ou exclusão de gastos: essas rotas são determinísticas e rodam antes da IA.
- **Logs técnicos** da IA contêm só tarefa, provedor, duração, status, tokens, custo estimado e os nomes das ferramentas usadas. Nenhum conteúdo de conversa.
- **Acompanhamento:** tempo, erros, respostas reprovadas, tokens e custo por modelo e por tarefa aparecem na tela do operador (`/admin`). São só contagens por dia, sem texto de ninguém.
- **Avaliação:** `npm run eval:ia` mede um modelo em 96 conversas fictícias ([`docs/avaliacao-conversa.md`](docs/avaliacao-conversa.md)). Sem `--confirmo-gasto`, nada é gasto.

## 💸 Controle de custos

- Teto mensal padrão de **R$ 60**: R$ 35 conversa, R$ 10 pesquisa, R$ 15 reserva/fallback (tudo configurável).
- Aos **80%**, o administrador (`ADMIN_PHONE`) recebe um aviso (uma vez por mês). No limite, novas chamadas externas são bloqueadas; funções locais continuam.
- Nenhum preço de provedor está fixo no código: configure as tarifas (`*_PRICE_*`) e o câmbio (`USD_BRL_RATE`). **Sem tarifa, a chamada fica bloqueada** em qualquer provedor (Groq, Brave e DeepSeek), para o teto ser rígido.
- **Reserva atômica:** antes de cada tentativa (inclusive a nova tentativa após erro transitório), uma única transação do Firebase confere o teto do mês e da categoria e já lança o custo estimado. Se não couber, a chamada não acontece — chamadas simultâneas não passam juntas do limite. Depois da resposta, a reserva é trocada pelo custo real; erro recusado pelo provedor devolve a reserva, e timeout mantém a estimativa (pode ter sido cobrado). O Whisper é cobrado pela duração real do áudio (`GROQ_AUDIO_PRICE_USD_PER_HOUR`, mínimo de 10 s).
- O consumo fica em `sistema/custosIA/{AAAA-MM}` (totais, contagem e `reservasAbertas`, sem conteúdo). Uma reserva interrompida (ex.: reinício no meio da chamada) continua contando no total — o erro é sempre para o lado de gastar menos.

## 🔒 Consentimento e privacidade

Antes do primeiro recurso com IA, o bot mostra um aviso curto e pede `aceito`. Ficam guardados estado, versão (`AI_CONSENT_VERSION`) e data. Mudar a versão pede novo aceite.

Enviado à IA: valores agregados em reais inteiros (livre até o salário, médias, faixas de economia, valor e prazo das metas, total de parcelas por mês), percentuais, categorias padrão, prazos e dados calculados. **Nunca** vão: PIN, senha, código de aparelho, chave, token, nome, telefone, e-mail, tag, apelidos (viram `PESSOA_1`), nome das metas, identificadores do Firebase, extrato do banco nem histórico bruto. A frase de um gasto só vai quando o bot não o reconhece, para achar a categoria, sem nome, telefone nem tag. Há uma camada de redação no gateway como trava final.

Com a conversa por IA ligada, cada pessoa tem uma **memória** guardada junto dos dados dela: as últimas mensagens (24, por até 30 dias, já sem nome, telefone, documentos, senhas e PINs), um resumo automático sem valores e o que ela pediu para lembrar, com as palavras dela. Suposição do modelo não vira fato: um item só entra com um trecho que a pessoa escreveu. Ela pode ver, corrigir, apagar e desligar.

| Mensagem | O que faz |
|---|---|
| `ativar IA` / `desativar IA` | Pede aceite / revoga o consentimento e apaga o contexto |
| `ativar pesquisa externa` / `desativar pesquisa externa` | Controla a pesquisa com a Brave |
| `privacidade` | Mostra o estado da IA e da pesquisa |
| `meus dados` | Resume o que está armazenado |
| `exportar meus dados` | Envia um JSON com seus dados (sem telefones) |
| `apagar meus dados` | Pede a frase `APAGAR MEUS DADOS 123456` (10 min) e apaga tudo |
| `limpar conversa` | Apaga as mensagens guardadas da conversa |
| `minha memória` | Mostra o que a IA guarda sobre você |
| `esquecer lembrança 2` · `corrigir lembrança 2 para …` | Apaga ou corrige um item |
| `apagar memória` · `desligar memória` · `ligar memória` | Apaga tudo / para de guardar e de usar / volta a guardar |

## 🎭 Personalidades

`Equilibrado` (padrão), `Econômico`, `Estrategista`, `Motivador`, `Professor` e `Sincerão`. A personalidade é uma preferência que segue para a IA, e é a IA que escreve: não existem aberturas, encerramentos nem frases prontas por personalidade. Ela nunca muda cálculos, permissões, segurança ou política de investimento, e os avisos e relatórios automáticos são iguais para todo mundo. O Econômico só comenta um gasto quando há orçamento, meta ou prioridade definida, sempre com o impacto em números.

| Mensagem | O que faz |
|---|---|
| `personalidades` | Lista as seis |
| `testar personalidade sincerão` | Explica como ela é |
| `mudar personalidade para professor` · `quero o modo econômico` | Troca |
| `minha personalidade` | Mostra a atual |

## 👥 Amigos

Uma amizade é o que permite dividir contas, e só começa com o sim dos dois. Dá para adicionar alguém de dois jeitos:

- **Pelo PIN de amizade** dela, como `SM-7K4P9X`. Cada conta tem o seu, que não muda até a pessoa trocar e pode ser passado para quem ela quiser. Ele não abre a conta nem mostra gastos.
- **Pelo número de WhatsApp**, completo e com DDD. Só o final não serve: dois números podem terminar igual, e o convite iria para a pessoa errada.

> O PIN de amizade não é o **PIN de acesso**. Quem manda só `pin` recebe o de acesso: oito números que valem cinco minutos, uma vez só, para entrar no painel. Esse é secreto; o de amizade é para compartilhar.

| Mensagem | O que faz |
|---|---|
| `meu PIN de amizade` | Mostra o seu, com um texto pronto para encaminhar |
| `trocar PIN de amizade` | Cria outro e desliga o anterior na hora. Quem já é amigo continua |
| `adicionar amigo SM-7K4P9X` · `adicionar amigo 11 98888-7777` | Diz de quem é e pergunta se é para convidar. Só envia depois do `sim` |
| `adicionar amigo`, sem mais nada | O bot pergunta o PIN ou o WhatsApp da pessoa |
| compartilhar o contato da pessoa na conversa | O bot pergunta se é para adicionar |
| `1` ou `aceitar amigo` · `2` ou `recusar amigo` | Responde ao convite. Com mais de um esperando, o bot pergunta qual |
| `convites recebidos` · `convites enviados` · `cancelar convite` | O que está em aberto, dos dois lados |
| `meus amigos` · `perfil do Carlos` | A lista, e o que existe entre vocês: a receber, a pagar, pendências |
| `renomear Carlos para Carlão` | Troca o nome pelo qual você chama o amigo |
| `remover amigo Carlos` | Pede confirmação. Impede novas divisões e mantém as contas em aberto e o histórico |
| `bloquear Carlos` · `pessoas bloqueadas` · `desbloquear Carlos` | A pessoa não consegue mais convidar, dividir nem cobrar, e não é avisada |

Depois do aceite, cada lado já chama o outro pelo primeiro nome. Só quando o nome já existe na lista o bot pede outro, e nunca inventa um "Carlos 2". Se os dois se convidarem ao mesmo tempo, a amizade já nasce aceita.

Se o número ainda não tem conta, o bot não manda mensagem para ele. O convite fica guardado por 30 dias, sem o número (só um código embaralhado dele), e aparece para a pessoa quando ela criar a conta. Quem convidou recebe um texto pronto para encaminhar.

Limites por dia, por pessoa: 15 convites, 30 procuras, 10 PINs errados e 5 trocas de PIN. Quem teve um convite recusado espera 1, 7 e 30 dias para tentar de novo. Um PIN que não existe e o PIN de quem bloqueou dão a mesma resposta.

Amigos só são reconhecidos perto de verbos financeiros (dividir, cobrar, dever, pagar, receber): "almocei com Carlos" não gera cobrança. Um amigo vê o seu primeiro nome e as contas em que os dois participam, e nada mais: nem saldo, nem salário, nem gastos, nem cartões.

## ➗ Divisões

Prioridade de interpretação: **1)** valor devido explícito, **2)** percentual ou fração, **3)** divisão igual. Quem pagou absorve o arredondamento; nada passa de 2 casas decimais.

| Mensagem | Resultado |
|---|---|
| `dividir 150 com Carlos` | Total R$ 150, R$ 75 cada |
| `a conta deu 300 e Carlos me deve 150` | Carlos deve R$ 150 |
| `a conta deu 300 e Carlos deve metade` | Carlos deve R$ 150 |
| `dividir 180 com Carlos e Ana` | Três participantes, R$ 60 cada |
| `dividir 180 somente entre Carlos e Ana` | Quem pagou não participa (R$ 90 cada) |
| `dividir 200 com Carlos e Ana, Carlos 50 e Ana 80` | Valores explícitos por pessoa |
| `dividir 150 no Nubank com Carlos` | Pula perguntas, mas mostra a prévia |
| `dividir com Carlos 150` | O valor depois do nome é o total da conta, não a parte dele |
| `dividir 200 por 4 com Carlos` · `éramos 4` · `e mais 2 pessoas` | Conta quem não está no bot: a parte dessas pessoas fica com quem pagou |
| `dividir 120 com Carlos, eu pago 80` | A parte de quem pagou é a que ele disser (Carlos fica com R$ 40) |
| `dividir 150 entre eu, Carlos e Ana` | Divide entre os três |
| `dividir 80 com Carlos sem mim` | Quem pagou não entra na conta e recebe tudo de volta |
| `dividir 100 com 11 98888-7777` | O WhatsApp de um amigo vale como o apelido |
| `paguei 100 do almoço e o Carlos dividiu comigo` | Quem fala pagou: é a mesma divisão de `dividi 100 do almoço com Carlos` |
| `comprei 2 pizzas por 80 e dividi com Carlos` · `2 ingressos por 150 cada` | O número antes da coisa é a quantidade: divide R$ 80 (com `cada`, R$ 300) |
| `dividi 100 com Carlos, ele que pagou` · `o Carlos dividiu o almoço comigo` | Nada é gravado: quem pagou é quem registra, e a resposta mostra a mensagem pronta para ele enviar |
| `cobrar 80 do Carlos pelo almoço` | Cobrança direta, sem gasto para quem cobra |
| `devo 40 pro Carlos do uber` | Anota a sua dívida e avisa o Carlos |
| `divide minha última compra com Carlos` | Divide um gasto que já está anotado, sem anotar de novo |
| `dividir 200 com Carlos e Ana, Carlos 25%` | Percentual por pessoa. Quem não tem valor divide igual o que sobra |
| `dividir 1500 de aluguel com Carlos todo mês dia 10` | Repete todo mês. No dia, o bot pergunta o valor e só envia depois do seu `sim` |
| `divisões mensais` | Mostra as que se repetem, para mudar, pular o mês ou parar |

Toda divisão mostra prévia com total, quem divide, parte de cada um, valores a cobrar, meio de pagamento, cartão/ciclo e em quanto fica o gasto de quem pagou — e só grava após `sim`, numa única atualização multipath. A resposta só diz "já avisei" para quem recebeu a mensagem de verdade. Se a conta já estava nos gastos, anotada antes ou trazida pelo banco, o bot pergunta na hora se é a mesma e deixa só a parte de quem pagou.

Só se divide e se cobra de quem é amigo: um nome, código ou número que não é de um amigo recebe a orientação de adicionar a pessoa, e nada é gravado. O código de 6 dígitos de um amigo ainda vale como o apelido (`cobrar 80 de 123456`) e passa pela mesma prévia. Com as divisões desligadas (`FEATURE_SPLITS=false`), essas mensagens seguem o fluxo antigo.

Parcelado no cartão (`dividir 1200 em 3x no Nubank com Carlos`): o bot pergunta se o acerto é **por parcela** (padrão, uma cobrança por fatura) ou **pelo total**. O amigo aceita ou recusa na hora, sem esperar a fatura fechar.

Quando alguém **recusa** a parte dela, quem pagou escolhe: assumir o valor, mandar outro ou `dividir entre todos` que ficaram. Quem já tinha aceitado precisa concordar com o aumento.

## 💳 Cartões

Guardamos apenas apelido, dia estimado de fechamento, dia de vencimento e o indicador de padrão. Número, validade e CVV são recusados.

| Mensagem | O que faz |
|---|---|
| `adicionar cartão Nubank fecha dia 3 vence dia 10` | Cadastra (sem fechamento, estima 7 dias antes do vencimento) |
| `meus cartões` · `cartão padrão Inter` · `remover cartão Inter` | Gerencia |
| `minha fatura Nubank fechou hoje` | Corrige o ciclo e libera as cobranças da fatura |
| `Nubank fecha dia 8 e vence dia 15` | Cadastra o cartão ou corrige os dias dele |
| `quando fecha o Nubank?` · `melhor dia para comprar no Nubank?` | Responde com os dias cadastrados |
| `minha fatura está em 800` · `o Nubank veio 1200` | Separa o valor como conta a pagar, sem somar nos gastos, e compara com as compras anotadas |
| `fatura do Nubank 800 dia 28` · `apagar fatura do Nubank` | Separa o dinheiro até o dia do pagamento · Esquece o valor contado |
| `paguei a fatura do Nubank 800` · `paguei o Nubank` | Baixa a fatura sem somar de novo nos gastos, para quem já anota as compras do cartão |

Compras no dia do fechamento ou depois entram na fatura seguinte. O fechamento é sempre uma estimativa: a conciliação lê as compras do banco, não o ciclo do cartão.

## 🧾 Cobranças e pagamentos

**Nada é dívida antes do aceite**: a parte só entra nos gastos de quem deve depois do sim. **E nada é pago antes da confirmação**: quem deve informa, e só vale quando quem recebe confirma.

Aceite, pagamento e fatura são três coisas separadas. Ligada a cartão, a cobrança pode ser aceita na hora e fica **aguardando a fatura**; no fechamento estimado vai para "a receber" e "a pagar", os dois são avisados e vale o vencimento do cartão de quem pagou.

| Mensagem | Quem | O que faz |
|---|---|---|
| `pendentes` · `minhas pendências` · `tenho alguma coisa pendente?` | ambos | Tudo o que está em aberto, começando pelo que espera você: convites, contas para aceitar, pagamentos para confirmar, a pagar, a receber |
| `quem me deve?` · `quanto eu devo pro Carlos?` · `cobranças vencidas` · `contas que dividi` | ambos | A resposta com os números, por pessoa. Aceita período: `quem me deve de setembro?` |
| `histórico de pagamentos` · `pagamentos aguardando confirmação` | ambos | O que já foi pago e o que espera um sim |
| `cobranças` · `a receber` · `a pagar` · `cobranças com Carlos` | ambos | Lista numerada |
| `paguei` · `paguei cobrança 2` · `paguei R$ 40` · `paguei 40 pro Carlos` | devedor | Informa pagamento (valor sem número da cobrança pede confirmação) |
| `recebi cobrança 2` · `recebi` | credor | Confirma e encerra (ou registra parcial) |
| `recebi do Carlos` · `Carlos me pagou 50` | credor | Recebimento espontâneo, com confirmação |
| `não recebi cobrança 2` | credor | Volta ao estado anterior |
| `aceitar cobrança 2` · `recusar cobrança 2 motivo ...` | devedor | Responde |
| `aceitar 2` · `recusar 2` · `aceitar cobrança` · `recusar o café porque não fui` | devedor | Formas curtas do mesmo pedido, pelo número ou pelo nome da conta |
| `contestar cobrança 2 valor 50 motivo ...` · `contestar o almoço, foi 60` | devedor | Sugestão; nada muda sozinho |
| `aprovar sugestão 2` · `manter cobrança 2` · `cancelar cobrança 2` | credor | Reenvia/mantém/cancela (com confirmação) |
| `cancelar cobrança Carlos` · `apagar cobrança do almoço` · `o Carlos não precisa mais pagar o uber` | credor | Acha a cobrança pelo nome; com mais de uma, mostra as opções |
| `cancelar a divisão do almoço` · `não quero mais cobrar o Carlos` | credor | Desiste da conta inteira, ou de tudo o que a pessoa deve. Mostra a lista e espera o sim; o que já foi pago continua no histórico |
| `cobrar novamente Carlos` | credor | 1 lembrete por cobrança a cada 24 h |
| `vou pagar dia 10` | devedor | Combina uma data. Quem cobra é avisado |
| `parcelar a dívida com o Carlos em 3 vezes` | ambos | Proposta de parcelas. Só vale quando o outro aceita |
| `juntar as contas com o Carlos` | ambos | Quando os dois se devem, propõe um pagamento só com a diferença. Só vale com o sim dos dois, e cada conta guarda o histórico |
| `silenciar lembretes` · `reativar lembretes` · `me lembra 2 dias antes` | devedor | Controla lembretes |
| `balanço` | ambos | Gasto líquido, a receber, a pagar, aguardando confirmação, parciais e compartilhados |

Quem recebe um aviso pode responder do jeito que fala: `blz, aceito`, `eu nem fui nesse almoço`, `só comi 30`, `pago sexta`, `só chegou 20`, `não caiu ainda`, `que conta é essa?`. A resposta só é usada quando existe uma única cobrança esperando por ela (ou quando o aviso das últimas 48 horas aponta para uma) e não há outra pergunta em aberto; com mais de uma, o bot mostra as opções. `ok` e `beleza` podem ser só um "vi": para aceitar uma dívida, o bot mostra as opções de novo. Um valor diferente do que foi avisado também só vale depois do `sim`. `cobrar o Carlos de novo` e `lembrar Carlos` mandam o lembrete quando o Carlos tem cobrança aberta.

O número de uma cobrança é a posição dela na lista. O número citado em um aviso continua valendo para aquela cobrança por 7 dias, mesmo que a lista ande; ao ver a lista de novo, valem os números dela.

Quando a cobrança de uma conta dividida deixa de valer — o amigo recusa, quem cobrou cancela ou aprova um valor menor —, o que não vai mais ser recebido volta para o gasto de quem pagou a conta, e a resposta avisa. Cada pagamento parcial confirmado vira um gasto pago de quem deve; o que falta continua pendente, e cancelar depois não apaga o que já foi pago. No *quanto posso gastar?*, o reembolso confirmado depois do saldo informado volta para o que sobra.

Pagamentos parciais preservam valor original, total pago e saldo. Lembretes automáticos (flag `FEATURE_PROACTIVE_MESSAGES`) saem no fechamento estimado e no vencimento, entre 9h e 21h, e param após o pagamento confirmado; depois do vencimento, só lembretes manuais. Reembolsos e partes de amigos não inflam o gasto pessoal líquido.

## 📈 Consultoria e investimentos

Onboarding progressivo: o bot pergunta só o dado necessário para a função pedida.

| Mensagem | O que faz |
|---|---|
| `orientação financeira` | Plano na ordem: essenciais → dívidas caras → reserva → metas curtas → investimentos |
| `renda variável média 5000 mínimo 3500` | Usa a faixa conservadora (mínimo ou 80% da média) |
| `despesas essenciais 2200` · `tenho reserva de 5000` · `reserva de 8 meses` | Perfil |
| `dívida cartão 2000 juros 12% ao mês` · `quitei a dívida cartão` · `não tenho dívidas` | Dívidas |
| `sou moderado` · `tenho 30 anos` · `objetivo viagem 6000 em 12 meses` · `liquidez alta` | Perfil de investidor |
| `meu perfil financeiro` | Perfil completo |
| `pesquisar investimentos` | Pesquisa com fontes (só quando pedida) |

Regras: reserva padrão de 6 meses de essenciais (3 a 12); 50/30/20 só como referência, com percentuais calculados pela situação real; dívida cara (cartão, cheque especial ou juros ≥ 2% a.m.) tem prioridade; o perfil de investidor pede revisão a cada 6 meses ou após mudança importante.

Pesquisa: exige idade, perfil de risco, objetivo, prazo, liquidez, reserva e dívidas. Menores recebem só educação financeira. Até 3 opções (renda fixa, Tesouro, CDB, fundos, ETFs, ações; cripto só quando compatível), comparando compatibilidade, risco, liquidez, prazo, custos/impostos, indicador, data e links. Sem alavancagem ou derivativos. Consultas à Brave são genéricas (sem dados pessoais); fontes oficiais primeiro (BCB, CVM, Tesouro Direto, B3); conclusões exigem duas fontes independentes e divergências são mostradas. Conteúdo web é tratado como não confiável (tentativas de prompt injection são descartadas). Se a pesquisa falhar, a resposta traz o aviso **SEM VERIFICAÇÃO AO VIVO** e nenhuma taxa, preço ou ranking. No Firebase ficam só consultas genéricas, URLs citadas, data e modo.

## 🚩 Feature flags e rollback

| Variável | Subsistema | Sem a variável |
|---|---|---|
| `FEATURE_FRIENDS` | Amigos | ligado |
| `FEATURE_SPLITS` | Divisões e cobranças (requer amigos) | ligado |
| `FEATURE_CARDS` | Cartões e faturas | ligado |
| `FEATURE_PERSONALITIES` | Personalidades | ligado |
| `FEATURE_FINANCIAL_ADVISOR` | Consultoria financeira | ligado |
| `FEATURE_SHARED_GOALS` | Convites e avisos de metas em dupla | ligado |
| `FEATURE_ACCOUNT_NOTICES` | Avisos da própria conta no WhatsApp, só para quem mandou `ativar avisos` | ligado |
| `FEATURE_SPENDING_INSIGHTS` | Raio-x: gastos por tipo e por lugar | ligado |
| `FEATURE_FINANCIAL_EDUCATION` | Aulas, temas e dica do dia | ligado |
| `FEATURE_PERSONALIZATION` | Nome, nível, foco e dicas de cada pessoa | ligado |
| `FEATURE_CONVERSATIONAL_AI` | IA conversacional (Qwen na Groq + consentimento) | desligado |
| `FEATURE_INVESTMENT_RESEARCH` | Pesquisa de investimentos | desligado |
| `FEATURE_PROACTIVE_MESSAGES` | Lembretes automáticos (requer divisões) | desligado |
| `FEATURE_WEB_PANEL` | Painel antigo no navegador, com link pessoal enviado pelo WhatsApp. Com `APP_WEB_URL`, o bot manda o endereço do painel web no lugar dele | desligado |
| `FEATURE_BANK_SYNC` | Link para cada pessoa conectar o próprio banco | desligado |
| `FEATURE_APP_API` | API do aplicativo e do navegador (`/api/v1`) | desligado |
| `FEATURE_PUBLIC_API` | Leitura por outros programas: chaves de acesso, `/api/public/v1` e servidor MCP em `/mcp` (requer a API do aplicativo) | desligado |

O que funciona sozinho já vem ligado e só desliga com o valor `false`. O que depende de uma chave de fora ou manda mensagem por conta própria só liga com o valor `true`. Em `NODE_ENV=development`, flags sem valor ficam todas ligadas.

Gastos, conciliação, revisão, fechamento, economia, investimentos, assinaturas e metas individuais não têm flag: respondem só a quem pediu e só com os dados da própria pessoa. O que roda sozinho depende de um pedido no WhatsApp (`ativar fechamento semanal`, `ativar conciliação`).

**Rollback:** defina a flag do subsistema com problema como `false` no Railway e reinicie o serviço. Os dados gravados continuam no Firebase (as mudanças são aditivas) e voltam a ser usados quando a flag for religada. Com todas as flags em `false` ficam só os comandos sobre os próprios dados; cobranças criadas no fluxo novo continuam aparecendo e respondendo pelos comandos antigos (`cobranças recebidas`, `aceitar cobrança 1`). Para parar só o consumo de IA sem desligar recursos, reduza `AI_MONTHLY_BUDGET_BRL` ou remova `BRAVE_API_KEY`.

## 🗃️ Dados e migração

Mudanças só aditivas, sob `grupos/SALVAMONEY/usuarios/{tag}`: `amigos`, `cartoes`, `divisoes`, `privacidade`, `preferencias/personalidade`, `preferencias/lembretes`, `pesquisas`, `idempotencia` (hashes) e `migracoes`. Cobranças novas usam os caminhos existentes (`cobrancasEnviadas`/`cobrancasRecebidas`) com campos extras (`estado`, `valorOriginal`, `valorPago`, `pagamentos`, `fechamentoPrevisto`, `vencimento`...). O perfil financeiro ganha campos opcionais. Controle de custos em `sistema/custosIA`.

As aulas e as preferências ficam em `preferencias/educacao` e `preferencias/perfil`. As conexões do link ficam em `bancos`; fora do usuário, `bankLinks` guarda o resumo do link em aberto e `pluggyPendingDeletes`, os encerramentos que o Pluggy ainda não confirmou.

Amigos, divisões e cobranças também só acrescentam campos:

| Caminho | O que guarda |
|---|---|
| `pinsAmizade/{PIN}` | De quem é cada PIN de amizade |
| `amizades/{menor}_{maior}` | A relação entre duas contas: estado, datas e quem convidou. É ela que decide; a lista de cada pessoa é uma cópia |
| `convitesAmizade` | Convite para um número que ainda não tem conta, sem o número (só um código embaralhado), por 30 dias |
| `avisosPendentes` · `notificacoes` | Mensagens entre amigos que ainda não saíram, para tentar de novo, e a lista que o painel mostra (90 dias, 200 itens) |
| `travas` | Impede duas mudanças ao mesmo tempo na mesma cobrança ou amizade |
| No usuário: `pinAmizade` · `amigos` · `usoAmizade` | O próprio PIN, a cópia das amizades e os limites do dia |
| No usuário: `divisoes` · `divisoesRecorrentes` · `cobrancasEnviadas` · `cobrancasRecebidas` · `acertos` | As contas divididas, as de todo mês, cada parte e as propostas de compensação |

O assistente financeiro usa estes campos, também só aditivos:

| Caminho dentro do usuário | O que guarda |
|---|---|
| `banco` | Data da última conciliação, movimentações já vistas (identificador embaralhado) e o último lote, para desfazer |
| `revisao` | Casos à espera de resposta, os já resolvidos e a última resposta, para desfazer |
| `regrasEstabelecimento` | Categoria aprendida para cada lugar |
| `economias` · `metasEconomia` | Cada valor guardado e a meta do mês |
| `metas` · `convitesMeta` | Metas de que a pessoa participa e convites recebidos |
| `assinaturas` · `despesasAnuais` | Mensalidades ignoradas ou já avisadas e contas do ano |
| `contasAvulsas` | Contas que se pagam uma vez só, com o valor e o vencimento |
| `saldoInformado` · `faturasInformadas` · `pagamentosFatura` | Saldo digitado, valor da fatura contado pela pessoa (com o dia em que ela vai pagar) e faturas pagas, que não entram como gasto |
| `painel` | Link ativo (só o resumo SHA-256) e a última ação, para desfazer |
| `ultimoRegistro` | O que a última mensagem anotou e como estava antes, para `desfazer` |
| `gastosApagados` | Gastos apagados, por 30 dias, para o painel poder recuperar |

Fora do usuário ficam `metasCompartilhadas/{id}` (nome, valor, prazo e participantes) e `painelAcessos/{resumo}` (validade do link).

Migrações idempotentes (rodam na primeira mensagem do usuário com `FEATURE_CARDS` ou `FEATURE_SPLITS`, marcadas em `migracoes/{id}`):

- `2026_09_cartao_legado`: o antigo `perfilFinanceiro.vencimentoCartao` vira o cartão "Cartão principal" (se não houver cartões).
- `2026_09_cobrancas_estado`: cobranças antigas ganham `estado`, `valorOriginal` e `valorPago` derivados do `status`, nas duas cópias quando existirem. Registros incompletos são mantidos como estão.

Nada é apagado ou renomeado; tags, sessões, usuários, gastos, cobranças, parcelas, metas, alertas, preferências e relatórios existentes continuam iguais.

## ⚠️ Limitações

- O banco é lido pelo Pluggy, só para quem conectou o próprio. O link do WhatsApp foi testado com respostas simuladas: valide primeiro com um banco de teste (`PLUGGY_INCLUDE_SANDBOX=true`).
- O fechamento da fatura é estimado, e o pagamento entre amigos depende da confirmação de quem recebe.
- O valor livre é tão bom quanto os dados: sem banco conectado nem saldo informado, ele parte da renda menos os gastos anotados, e a mensagem avisa que é uma estimativa.
- As mudanças de várias etapas usam uma fila em memória. Rode uma única instância do bot.
- O custo de imagem é estimado por requisição; tokens das chamadas antigas ao Groq são estimados pelo tamanho do texto.
- Com a IA conversacional ligada, as chamadas antigas ao Groq (resumo, dicas, classificador de categoria) também exigem o consentimento do usuário e recebem conteúdo sanitizado. Com ela desligada e uma `GROQ_API_KEY` preenchida, essas chamadas continuam existindo, sem pedir aceite. O bot apaga segredos, telefone, e-mail, documento e tag antes de enviar; nomes e descrições de gastos vão.
- O contexto da IA fica em memória: reiniciar o processo limpa a conversa (dados financeiros não se perdem).
- Pesquisa depende da disponibilidade da Brave e das fontes; sem tarifa configurada ela fica em modo "sem verificação ao vivo".
- Orientações são educativas e não substituem consultoria profissional personalizada.

---

## Segurança recomendada

Configure `WEBHOOK_TOKEN` para recusar chamadas ao webhook sem token. O token pode ser enviado por `Authorization: Bearer ...`, pelo header `x-webhook-token` ou pela query `?webhook_token=...`, conforme o provedor permitir.

Configure `DASHBOARD_TOKEN` para proteger `/api/dashboard` e `/api/gasto/:id`. Com ele ativo, abra o dashboard com `?token=SEU_TOKEN` para que a interface repasse o token nas chamadas da API.

Use `NODE_ENV=production` no Railway. Sem `NODE_ENV`, o backend também assume o modo seguro: webhook e API do dashboard recusam chamadas enquanto os tokens não estiverem configurados. Para desenvolvimento local sem tokens, declare explicitamente `NODE_ENV=development`.

Por padrão, logs escondem telefone, mensagens e transcrições. Use `LOG_SENSITIVE_DATA=true` somente em diagnóstico controlado: ele mostra telefone e texto, mas valores, tags e códigos continuam escondidos.

### Firebase Realtime Database

As regras do Realtime Database devem bloquear leitura e escrita direta do público. O frontend não deve acessar o Firebase diretamente; toda consulta ou alteração de dados precisa passar pelo backend.

O backend usa `firebase-admin`, que autentica com credenciais de service account e ignora as Security Rules do Realtime Database. Por isso, rules fechadas protegem contra acesso público direto sem impedir o bot, webhook ou dashboard backend de ler e gravar dados.

As rules ficam em `database.rules.json`:

```json
{
  "rules": {
    ".read": false,
    ".write": false
  }
}
```

Para aplicar manualmente, após revisar o projeto/ambiente:

```bash
firebase database:rules:set database.rules.json --project SEU_PROJECT_ID
```

---

## Estrutura do código

`server.js` fica como ponto de entrada do Express: carrega a configuração, monta os serviços e registra as rotas públicas.

| Arquivo | Responsabilidade |
|---|---|
| `src/config.js` | Variáveis de ambiente atuais, defaults e validação |
| `src/firebase-db.js` | Inicialização do Firebase Realtime Database |
| `src/routes.js` | Webhook, dashboard, home e health nas rotas existentes |
| `src/bot-service.js` | Recebe cada mensagem e decide a ordem dos comandos |
| `src/bot/account-service.js` | Criação de código, entrada e troca de conta |
| `src/bot/ai-media-service.js` | IA de texto, transcrição de áudio e leitura de imagem |
| `src/bot/commands.js` | Detectores de comandos e extração do nome ao criar código |
| `src/bot/categories.js` | Regras de categoria usadas em texto, imagem e IA |
| `src/bot/date-utils.js` | Datas do bot, chave mensal do Firebase e nomes dos meses |
| `src/bot/expense-service.js` | Resumos, lançamento, parcelamento e exclusão de gastos |
| `src/bot/text-utils.js` | Normalização de texto e limpeza de chaves |
| `src/providers/whatsapp.js` | Envio por Evolution API |
| `src/providers/groq.js` | Chat, transcrição, leitura de imagem e download de mídia |
| `src/webhook-parser.js` | Leitura dos payloads recebidos no webhook |
| `src/session-store.js` | Sessões do WhatsApp com cache e Firebase |
| `src/message-dedupe.js` | Bloqueio em memória de mensagens repetidas |
| `src/security.js` | Leitura e comparação de tokens de webhook/dashboard |
| `src/safe-log.js` | Máscaras para logs de telefone, texto, valores e mídia |
| `src/dashboard-page.js` | HTML atual do dashboard |
| `src/expense-parser.js` | Parser de valor, gasto simples e parcelamento |
| `src/ai/ai-gateway.js` | Fila de modelos com timeout, retry único, circuit breaker, orçamento e consentimento |
| `src/ai/tasks.js` | Qual tarefa usa qual fila, com o limite de resposta e o tempo de cada uma |
| `src/ai/privacy.js` · `secret-filter.js` | Redação e sanitização de tudo que sai para provedores externos, inclusive PINs, senhas e tokens |
| `src/ai/ai-metrics.js` · `answer-cache.js` | Contagens da IA por dia, e explicações de termos guardadas para não pagar duas vezes |
| `src/ai/cost-tracker.js` | Orçamento mensal com reserva atômica, tarifas configuráveis e alertas ao administrador |
| `src/ai/request-context.js` | Contexto por mensagem (consentimento, `messageId`) |
| `src/services/idempotency-store.js` | Chaves idempotentes (hash) para ações mutáveis |
| `src/services/migration-service.js` | Migrações aditivas e idempotentes por usuário |
| `src/bot/assistant-service.js` | Orquestra os recursos novos e as prévias pendentes |
| `src/social/*` | Regras de amigos, divisões, cobranças, pagamentos, acertos e pendências. É a mesma regra para o WhatsApp e para o painel |
| `src/platform/api/*` | As rotas de `/api/v1` que o painel usa para gastos, renda, amigos, divisões, cobranças, pagamentos, pendências e notificações |
| `src/bot/split-parser.js` · `split-service.js` | A conversa de uma divisão: ler o pedido, mostrar a prévia e pedir o sim |
| `src/bot/obligation-service.js` · `charge-commands.js` · `charge-answers.js` | A conversa sobre cobranças e pagamentos: comandos e respostas do dia a dia |
| `src/bot/notice-desk.js` | Descobre a qual aviso a pessoa está respondendo |
| `src/bot/friend-service.js` · `card-service.js` | A conversa sobre amigos e apelidos, e cartões e ciclos |
| `src/bot/advisor-service.js` · `financial-planner.js` | Perfil ampliado e plano determinístico |
| `src/bot/investment-research-service.js` · `src/research/*` | Pesquisa com Brave, política de fontes e catálogo |
| `src/bot/proactive-scheduler.js` | Lembretes de fechamento e vencimento |
| `src/bot/copilot-service.js` | Conduz as conversas do assistente financeiro, uma mensagem por vez por pessoa |
| `src/bank/*` | Cliente do Pluggy, classificação das movimentações, correspondência com o que já foi anotado e plano de gravação |
| `src/bot/bank-sync-service.js` · `invoice-import-service.js` · `csv-table.js` · `invoice-csv.js` · `statement-ofx.js` | Conciliação com o banco e importação de fatura ou extrato (CSV e OFX), com prévia, duplicados e desfazer |
| `src/bot/bank-link-service.js` · `src/bank-routes.js` · `src/bank-connect-page.js` | Link para conectar o banco e a página que abre a tela do Pluggy |
| `src/bot/spending-insights-service.js` · `spending-insights.js` · `merchants.js` | Raio-x dos gastos e catálogo de lojas |
| `src/bot/education-service.js` · `education-topics.js` | Aulas e temas |
| `src/bot/personalization-service.js` | Preferências e dicas de cada pessoa |
| `src/bot/duplicate-finder.js` · `review-service.js` | Procura compras contadas duas vezes e conduz a revisão |
| `src/bot/free-balance.js` · `card-bills.js` · `free-balance-service.js` | Conta do que está livre até o salário e do que cada fatura vai cobrar |
| `src/bot/card-talk.js` · `card-bill-name.js` · `told-invoice-service.js` | O que a pessoa conta sobre o cartão: dias, fechamento, valor da fatura e o nome que ela usa para falar dela |
| `src/bot/weekly-closing-service.js` | Mensagem do fechamento semanal |
| `src/bot/savings-ladder.js` · `savings-advice-service.js` | Faixas de economia e registro do que foi guardado |
| `src/bot/investment-guide-service.js` · `investment-simulation.js` | Conversa sobre investimentos e simulação com imposto |
| `src/bot/category-learning-service.js` · `merchant-rules-service.js` | Correções de categoria e regras por lugar |
| `src/bot/recurring.js` · `subscription-service.js` · `annual-expense-service.js` | Assinaturas, aumentos e despesas anuais |
| `src/bot/monthly-bills.js` · `fixed-expense-service.js` | Contas de todo mês, contadas do jeito da pessoa ou por comando |
| `src/bot/upcoming-bill.js` · `upcoming-bill-service.js` · `one-off-bill.js` | Contas que ainda vão vencer: leitura da frase, dinheiro separado e pagamento |
| `src/bot/goal-service.js` · `goals.js` | Metas com nome, convites e o que cada um mostra |
| `src/bot/everyday-phrases.js` · `suggestions.js` · `help.js` · `money-glossary.js` | Frases do dia a dia, sugestões com SIM/NÃO, ajuda e explicação de termos |
| `src/bot/ai-actions.js` · `money-facts.js` · `reply-check.js` | Pedidos que a IA pode escolher, números que ela recebe e conferência do que ela escreve |
| `src/bot/expense-desk.js` · `expense-record.js` · `expense-trash.js` · `money-profile.js` | Criar, corrigir, apagar e recuperar um gasto pelo painel, com o mesmo formato da conversa, e a renda e o orçamento do mês |
| `src/panel/*` · `src/bot/panel-service.js` | Página, link de acesso e dados do painel |

---

## Verificação local

```bash
npm run check
npm test
```

Para desenvolver o painel sem WhatsApp nem banco de dados, este comando sobe a API com três contas de mentira, e o terminal faz o papel do WhatsApp:

```bash
npm run dev:api
```

---

## 📂 Estrutura Firebase criada pelo bot

```
bot_sessions/
  {phone}/
    user: "João"
    group: "CASA2024"

grupos/{group}/usuarios/{user}/gastos/{ano_mes}/
  {id}/
    desc: "almoço"
    value: 50
    cat: "Alimentação"
    date: "2026-05-14"
    user: "João"
    viaBot: true
```
