# 💰 SalvaMoney Bot — WhatsApp

Bot que registra gastos via WhatsApp e salva direto no Firebase..

## Recursos

- Registro de gastos por texto, áudio e imagem
- Parcelamento com lançamentos nos meses seguintes
- Resumo mensal, resumo do dia e listagem dos últimos gastos
- Dashboard simples para consultar e apagar gastos
- Suporte à Evolution API
- Assistente conversacional com IA (DeepSeek), com consentimento individual
- Seis personalidades de conversa
- Amigos por tag e apelido, divisões de contas e cobranças com confirmação
- Vários cartões com ciclo estimado de fatura e parcelamentos
- Consultoria financeira determinística e pesquisa de investimentos com fontes
- Lembretes de fechamento e vencimento, relatório semanal com personalidade
- Raio-x dos gastos por subcategoria e estabelecimento ("R$ 520 com alimentação, sendo R$ 150 de delivery entre iFood e 99Food e R$ 310 de mercado"), comparação com o mês anterior, projeção e assinaturas
- Plano do salário, registro de entradas e simulador de juros compostos
- Educação financeira: dúvidas sobre dinheiro e investimentos, comparações e trilha de aulas — sem depender de IA
- Banco conectado via Pluggy (Open Finance), somente leitura: saldos, fatura, investimentos e lançamentos importados
- Atendimento personalizado: nome, nível, foco, dicas com os números de cada pessoa e categorias ensinadas

Cada recurso novo tem uma feature flag própria (veja [Feature flags e rollback](#feature-flags-e-rollback)).

## 🚀 Deploy no Railway (grátis)

### 1. Crie conta no Railway
Acesse: https://railway.app e entre com GitHub.

### 2. Suba os arquivos
- Crie um repositório no GitHub com esses arquivos
- No Railway: New Project → Deploy from GitHub Repo

### 3. Configure as variáveis de ambiente
No Railway, vá em **Variables** e adicione cada linha do `.env`.

Use `.env.example` como base. Mantenha tokens reais fora do repositório.

Variáveis novas para produção (detalhes no `.env.example`):

- IA: `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `GROQ_FALLBACK_MODEL`, `AI_CONSENT_VERSION`
- Pesquisa: `BRAVE_API_KEY`
- Custos: `AI_MONTHLY_BUDGET_BRL` e divisão por categoria, `ADMIN_PHONE`, `USD_BRL_RATE` e as tarifas `*_PRICE_*` (obrigatórias para qualquer chamada externa, inclusive áudio e imagem)
- Modelo Groq: `GROQ_MODEL=openai/gpt-oss-20b` (o antigo `llama-3.1-8b-instant` foi desativado nos planos Free/Developer)
- Flags: `FEATURE_*` (cada uma com `true` explícito)
- Timeouts/schedulers: `AI_*_MS`, `DEEPSEEK_TIMEOUT_MS`, `BRAVE_TIMEOUT_MS`, `PROACTIVE_*`
- Banco (Pluggy): `PUBLIC_BASE_URL`, `APP_SECRET`, `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_WEBHOOK_SECRET` ou `PLUGGY_WEBHOOK_TOKEN` e os ajustes `BANK_*` (passo a passo em [Banco via Pluggy](#-banco-via-pluggy-open-finance))

O scheduler do relatório semanal automático fica ativo por padrão e envia somente para contas que fizeram opt-in pelo WhatsApp. Para desativar a rotina no processo, configure:

```env
WEEKLY_REPORT_SCHEDULER_ENABLED=false
```

### 4. Pegue a URL do servidor
O Railway vai gerar uma URL tipo:
`https://salvamoney-bot-production.up.railway.app`

### 5. Configure o Webhook na Evolution API
No painel da Evolution API:
- Vá em **Webhooks**
- Cole a URL: `https://SUA-URL.railway.app/webhook`
- Ative o evento de mensagens: **messages.upsert**

---

## 💬 Comandos do Bot

| Mensagem | O que faz |
|---|---|
| `entrar João CASA2024` | Vincula o número ao usuário/grupo |
| `trocar conta Ana CASA2024` | Troca o vínculo atual para outro usuário/grupo |
| `gastei 50 almoço` | Registra R$50 em Alimentação |
| `35 uber` | Registra R$35 em Transporte |
| `mercado 120,50` | Registra R$120,50 em Alimentação |
| `resumo` | Mostra total do mês por categoria |
| `quanto gastei hoje?` | Mostra o total e os gastos recentes do dia |
| `listar gastos` | Mostra até 10 gastos recentes do mês |
| `configurar relatório semanal sábado 9h` | Muda dia e hora do relatório automático (padrão domingo 20h) |
| `raio-x` · `detalhar alimentação` | Para onde o dinheiro foi, por subcategoria e estabelecimento |
| `plano do salário` · `simular 300 por mês por 5 anos` | Divide o salário e projeta juros compostos |
| `o que é CDB?` · `por que investir?` · `próxima aula` | Tira dúvidas e ensina sobre dinheiro |
| `conectar banco` · `saldo bancário` | Liga o banco pelo Open Finance (somente leitura) |
| `bom dia` · `minhas dicas` · `me chame de Cris` | Atendimento com o nome e os números de cada pessoa |
| `ajuda` | Mostra todos os comandos (só os dos recursos ligados) |

Os comandos dos recursos novos estão nas seções abaixo.

---

## 🤖 Arquitetura de IA

| Responsável | Função |
|---|---|
| Código local | regras, parsers, cálculos, permissões, validações e gravações |
| DeepSeek (`deepseek-flash`) | interpretação complexa e redação (somente com consentimento) |
| Groq Whisper | transcrição de áudio |
| GPT-OSS na Groq | fallback textual quando a DeepSeek falha ou demora |
| Brave Search API | pesquisa atual de investimentos, só quando o usuário pede |

Fluxo de toda mensagem:

1. Regras e parsers determinísticos tentam primeiro (gastos, divisões, cobranças, cartões etc.).
2. Se necessário, o contexto **sanitizado** vai para a IA.
3. A IA devolve só intenção/ação estruturada em JSON.
4. O backend valida esquema, usuário, permissões, valores e estado.
5. Ações ambíguas ou sensíveis mostram uma **prévia** e pedem `sim`.
6. Somente o backend grava no Firebase — o modelo nunca acessa o banco.

Garantias:

- **Idempotência:** cada mensagem do webhook usa o `messageId` como chave (gravada como hash). Retry, webhook repetido após reinício, `sim` duplicado ou resposta duplicada do modelo não duplicam gravações.
- **Timeouts e fallback:** texto comum com teto de ~3 s, pesquisa ~12 s, áudio/imagem ~20 s. Uma única nova tentativa só em erro transitório (nunca em loop) e circuit breaker por provedor.
- **Falha de IA nunca bloqueia** registro, correção, consulta ou exclusão de gastos: essas rotas são determinísticas e rodam antes da IA.
- **Logs técnicos** da IA contêm só tarefa, provedor, duração, status, tokens e custo estimado. Erros registram apenas status/código.

## 💸 Controle de custos

- Teto mensal padrão de **R$ 60**: R$ 35 DeepSeek, R$ 10 pesquisa, R$ 15 reserva/fallback (tudo configurável).
- Aos **80%**, o administrador (`ADMIN_PHONE`) recebe um aviso (uma vez por mês). No limite, novas chamadas externas são bloqueadas; funções locais continuam.
- Nenhum preço de provedor está fixo no código: configure as tarifas (`*_PRICE_*`) e o câmbio (`USD_BRL_RATE`). **Sem tarifa, a chamada fica bloqueada** em qualquer provedor (DeepSeek, Brave e Groq — texto, áudio e imagem), para o teto ser rígido.
- **Reserva atômica:** antes de cada tentativa (inclusive a nova tentativa após erro transitório), uma única transação do Firebase confere o teto do mês e da categoria e já lança o custo estimado. Se não couber, a chamada não acontece — chamadas simultâneas não passam juntas do limite. Depois da resposta, a reserva é trocada pelo custo real; erro recusado pelo provedor devolve a reserva, e timeout mantém a estimativa (pode ter sido cobrado). O Whisper é cobrado pela duração real do áudio (`GROQ_AUDIO_PRICE_USD_PER_HOUR`, mínimo de 10 s).
- O consumo fica em `sistema/custosIA/{AAAA-MM}` (totais, contagem e `reservasAbertas`, sem conteúdo). Uma reserva interrompida (ex.: reinício no meio da chamada) continua contando no total — o erro é sempre para o lado de gastar menos.

## 🔒 Consentimento e privacidade

Antes do primeiro recurso com DeepSeek, o bot mostra um aviso curto e pede `aceito`. Ficam guardados estado, versão (`AI_CONSENT_VERSION`) e data. Mudar a versão pede novo aceite.

Enviado à IA: valores agregados, percentuais, categorias padrão (com os totais por subcategoria do catálogo fixo, como "Delivery" e "Mercado", quando o raio-x está ligado), prazos, dados calculados e, com a personalização ligada, o nível e o foco declarados. **Nunca** vão: nome (inclusive o escolhido em `me chame de ...`), telefone, e-mail, tag, apelidos (viram `PESSOA_1`), identificadores do Firebase, descrições das transações, nomes de estabelecimentos, dados bancários (banco, conta, saldo, extrato) nem histórico bruto. Há uma camada de redação no gateway como trava final.

O contexto da conversa fica **só em memória**: últimas 6 mensagens ou ~24 h. No Firebase ficam apenas dados financeiros informados, preferências e configurações.

| Mensagem | O que faz |
|---|---|
| `ativar IA` / `desativar IA` | Pede aceite / revoga o consentimento e apaga o contexto |
| `ativar pesquisa externa` / `desativar pesquisa externa` | Controla a pesquisa com a Brave |
| `privacidade` | Mostra o estado da IA e da pesquisa |
| `meus dados` | Resume o que está armazenado |
| `exportar meus dados` | Envia um JSON com seus dados (sem telefones) |
| `apagar meus dados` | Pede a frase `APAGAR MEUS DADOS 123456` (10 min) e apaga tudo |
| `limpar conversa` | Apaga o contexto da IA |

## 🎭 Personalidades

`Equilibrado` (padrão), `Econômico`, `Estrategista`, `Motivador`, `Professor` e `Sincerão`. A personalidade muda só tom e apresentação — nunca cálculos, permissões, segurança ou política de investimento. Vale também para alertas e relatório semanal. O Econômico só comenta um gasto quando há orçamento, meta ou prioridade definida, sempre com o impacto em números.

| Mensagem | O que faz |
|---|---|
| `personalidades` | Lista as seis |
| `testar personalidade sincerão` | Mostra um exemplo |
| `mudar personalidade para professor` · `quero o modo econômico` | Troca |
| `minha personalidade` | Mostra a atual |

## 👥 Amigos

A tag de 6 dígitos continua sendo o identificador interno; o apelido é uma camada local de cada usuário.

| Mensagem | O que faz |
|---|---|
| `adicionar amigo 123456` | Envia convite (o outro lado recebe só primeiro nome e tag) |
| `aceitar amigo 123456` · `recusar amigo 123456` | Responde ao convite |
| `apelido Carlos` · `apelido 123456 Carlos trabalho` | Define o apelido local (único; nomes repetidos pedem outro, nunca "Carlos 2") |
| `renomear Carlos para Carlão` | Troca o apelido |
| `meus amigos` | Lista amigos e convites |
| `remover amigo Carlos` | Pede confirmação; bloqueia novas operações, mantém histórico e pendências |

Amigos só são reconhecidos perto de verbos financeiros (dividir, cobrar, dever, pagar, receber): "almocei com Carlos" não gera cobrança. Amigos veem apenas as operações em que participam; carteira compartilhada é outra permissão (não ativada).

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
| `cobrar 80 do Carlos pelo almoço` | Cobrança direta, sem gasto para quem cobra |

Toda divisão mostra prévia com total, participantes, parte de cada um, valores a cobrar, meio de pagamento, cartão/ciclo e o lançamento líquido de quem pagou — e só grava após `sim`, numa única atualização multipath. Mensagens com tag (`cobrar 80 de 123456`) continuam no fluxo antigo.

Parcelado no cartão (`dividir 1200 em 3x no Nubank com Carlos`): o bot pergunta se o acerto é **por parcela** (padrão, uma cobrança por fatura) ou **pelo total**.

## 💳 Cartões

Guardamos apenas apelido, dia estimado de fechamento, dia de vencimento e o indicador de padrão. Número, validade e CVV são recusados.

| Mensagem | O que faz |
|---|---|
| `adicionar cartão Nubank fecha dia 3 vence dia 10` | Cadastra (sem fechamento, estima 7 dias antes do vencimento) |
| `meus cartões` · `cartão padrão Inter` · `remover cartão Inter` | Gerencia |
| `minha fatura Nubank fechou hoje` | Corrige o ciclo e libera as cobranças da fatura |
| `Nubank vence dia 15` | Ajusta o vencimento |

Compras no dia do fechamento ou depois entram na fatura seguinte. Para estes cartões cadastrados à mão o fechamento é sempre uma estimativa; com o banco conectado, `minha fatura` (sem nome de cartão) mostra a fatura, o vencimento e o limite reais lidos do banco. Os dois cadastros são independentes.

## 🧾 Cobranças e pagamentos

Estados: aguardando aceite, aceita, aguardando fechamento, disponível para pagamento, pagamento parcial, pagamento informado, paga, recusada, contestada e cancelada. O campo antigo `status` continua sincronizado (compatível com cobranças existentes e com o site).

Ligada a cartão, a cobrança aparece na hora como **aguardando fechamento**; no fechamento estimado vai para "a receber"/"a pagar", os dois são avisados e vale o vencimento do cartão de quem pagou.

| Mensagem | Quem | O que faz |
|---|---|---|
| `cobranças` · `a receber` · `a pagar` · `cobranças com Carlos` | ambos | Lista numerada |
| `paguei` · `paguei cobrança 2` · `paguei R$ 40` · `paguei 40 pro Carlos` | devedor | Informa pagamento (valor sem número da cobrança pede confirmação) |
| `recebi cobrança 2` · `recebi` | credor | Confirma e encerra (ou registra parcial) |
| `recebi do Carlos` · `Carlos me pagou 50` | credor | Recebimento espontâneo, com confirmação |
| `não recebi cobrança 2` | credor | Volta ao estado anterior |
| `aceitar cobrança 2` · `recusar cobrança 2 motivo ...` | devedor | Responde |
| `contestar cobrança 2 valor 50 motivo ...` | devedor | Sugestão; nada muda sozinho |
| `aprovar sugestão 2` · `manter cobrança 2` · `cancelar cobrança 2` | credor | Reenvia/mantém/cancela (com confirmação) |
| `cobrar novamente Carlos` | credor | 1 lembrete por cobrança a cada 24 h |
| `silenciar lembretes` · `reativar lembretes` | devedor | Controla lembretes |
| `balanço` | ambos | Gasto líquido, a receber, a pagar, aguardando confirmação, parciais e compartilhados |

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

## 🔎 Raio-x dos gastos

Flag `FEATURE_SPENDING_INSIGHTS`. Tudo calculado no backend, em centavos, sem IA.

| Mensagem | O que faz |
|---|---|
| `raio-x` · `raio-x de agosto` · `para onde foi meu dinheiro?` | Categorias do mês com as subcategorias, lugares que mais pesaram, comparação com o mesmo período do mês anterior e projeção de fechamento |
| `detalhar alimentação` · `quanto gastei com comida?` | "Você gastou R$ 520,40 com alimentação, sendo: Mercado R$ 310,00 — Assaí · Delivery R$ 150,40 — iFood R$ 110,50 (2x) e 99Food R$ 39,90 ..." |
| `quanto gastei com delivery?` · `quanto gastei no ifood?` | Uma subcategoria ou um estabelecimento |
| `comparar meses` | Mês atual × anterior, categoria por categoria |
| `onde mais compro` | Ranking de estabelecimentos |
| `minhas assinaturas` | Assinaturas e contas que se repetem, com custo mensal e anual |

Como funciona:

- `src/bot/merchants.js` tem um catálogo de mais de 200 estabelecimentos (iFood, 99Food, Rappi, Assaí, Uber, Netflix...) e 40 subcategorias (Mercado, Delivery, Restaurante, Apps de transporte, Combustível, Streaming...). Inclui os nomes que aparecem em fatura e extrato (`IFD*RESTAURANTE`, `UBER *TRIP`, `RAPPI*RAPPI BRASIL`).
- A categoria gravada no gasto é respeitada; o catálogo só detalha dentro dela. O que não é reconhecido fica em "Outros" da categoria e aparece somado.
- A projeção ("no ritmo atual, setembro fecha perto de...") não multiplica aluguel, contas mensais nem parcelas.
- Com o relatório semanal ligado, a maior categoria da semana sai detalhada ("sendo Mercado R$ 310,00 e Delivery R$ 150,40").
- Com a IA conversacional ligada, ela passa a receber também os totais por subcategoria (nomes do catálogo fixo; nenhuma descrição digitada).

## 💰 Plano do salário e simulador

Flag `FEATURE_SALARY_PLAN`. Usa o mesmo plano determinístico da consultoria (essenciais → dívidas caras → reserva → objetivos → investimentos).

| Mensagem | O que faz |
|---|---|
| `plano do salário` · `onde investir meu salário?` | Divide o salário em valores: essenciais, dívida cara, reserva, objetivo e uso livre, explicando o porquê da ordem |
| `caiu meu salário` · `caiu meu salário de 3500` · `recebi 3500` | Registra a entrada do mês e monta o plano com o valor real |
| `recebi bônus de 800` · `recebi 500 de freela` · `ganhei 1000` | Registra o dinheiro extra e sugere o destino dele |
| `tenho 5000 para investir` | Plano para um valor que já existe (não registra entrada) |
| `minhas entradas` · `apagar última entrada` | Lista e desfaz entradas do mês |
| `simular 300 por mês por 5 anos` · `simular 10 mil por 2 anos a 10% ao ano` | Juros compostos |
| `quanto preciso guardar por mês para ter 50 mil em 5 anos?` | Aporte necessário |
| `em quanto tempo junto 20 mil guardando 500 por mês?` | Prazo |

Regras: o bot pergunta só o que falta (renda, essenciais, dívidas, reserva); nunca indica produto específico nem promete rendimento; o simulador **não usa taxa "do dia"** — vale a taxa informada pela pessoa ou três cenários hipotéticos rotulados (0%, 6% e 10% ao ano), sempre como conta bruta, e avisa quando a taxa informada parece promessa de golpe. Entradas ficam em `entradas/{ano_mes}` e nunca viram gasto.

## 📚 Educação financeira

Flag `FEATURE_FINANCIAL_EDUCATION`. Base de conhecimento local (`src/bot/education-topics.js`): 52 temas, 8 comparações e 30 dicas, revisados para não citar taxas do dia. Funciona sem IA e sem custo.

| Mensagem | O que faz |
|---|---|
| `por que investir?` · `como começar a investir?` | Explica o motivo e o passo a passo |
| `o que é CDB?` · `como funciona o Tesouro Selic?` · `vale a pena investir em ações?` | Explica um tema em poucas linhas, com o cuidado principal |
| `CDB ou poupança?` · `diferença entre CDB e LCI` | Comparação lado a lado |
| `temas` | Lista o que o bot sabe explicar |
| `próxima aula` · `reiniciar trilha` | Trilha de 23 aulas: do orçamento e das dívidas aos investimentos, terminando em como evitar golpes |
| `dica do dia` | Uma dica curta |

Temas: orçamento, dívidas, cartão de crédito, reserva de emergência, metas, inflação, juros compostos, liquidez × risco × retorno, Selic e CDI, Tesouro Direto (Selic, prefixado e IPCA+), marcação a mercado, CDB, LCI/LCA, FGC, poupança, crédito privado, perfil de investidor, diversificação, ações, ETFs, FIIs, fundos, previdência, cripto, investir no exterior, imposto sobre investimentos, 13º, FGTS, holerite, cheque especial, empréstimos, score, consórcio ou financiamento, alugar ou comprar, golpes, corretoras, Open Finance e outros. Quando a pessoa tem dados no perfil, a explicação termina conectando o tema à situação dela (ex.: dívida cara antes de investir). Perguntas fora da base seguem para a IA conversacional, se estiver ligada.

## 🏦 Banco via Pluggy (Open Finance)

Flag `FEATURE_BANK_SYNC`. Conexão **somente leitura**: o bot não movimenta dinheiro e nunca vê a senha do banco.

### Configuração

1. Crie a aplicação no painel da [Pluggy](https://dashboard.pluggy.ai) e copie `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET`.
2. Defina `PUBLIC_BASE_URL` com o endereço público do servidor (ex.: `https://SUA-URL.railway.app`) e um `APP_SECRET` longo e aleatório, que não deve mais mudar (veja [Segurança recomendada](#segurança-recomendada)).
3. Proteja o webhook com `PLUGGY_WEBHOOK_SECRET` (assinatura `X-Pluggy-Signature`, se a sua conta oferecer) **ou** `PLUGGY_WEBHOOK_TOKEN` (valor aleatório; o bot coloca o token na URL do webhook de cada conexão). Sem nenhum dos dois o webhook recusa tudo e a atualização fica só pelo agendador.
4. Se o painel da Pluggy pedir os domínios autorizados do Connect, inclua o domínio de `PUBLIC_BASE_URL`.
5. Ligue `FEATURE_BANK_SYNC=true` e reinicie. Na inicialização o servidor avisa no log o que estiver faltando.

Não é preciso cadastrar webhook no painel: cada conexão é criada com `PUBLIC_BASE_URL/webhook/pluggy` como destino.

### Comandos

| Mensagem | O que faz |
|---|---|
| `conectar banco` | Explica o que será lido, pede `sim` e envia um link de uso único (20 min) para a página de conexão |
| `meus bancos` | Conexões, situação e última atualização |
| `saldo bancário` | Saldo das contas |
| `extrato bancário` | Últimos lançamentos lidos do banco |
| `minha fatura` | Fatura atual, vencimento e limite dos cartões conectados |
| `meus investimentos` | Posição por tipo (renda fixa, fundos, ações...) |
| `sincronizar banco` | Busca novidades agora |
| `reconectar banco Nubank` | Renova o acesso quando o banco pede login de novo |
| `parar de importar lançamentos` · `voltar a importar lançamentos` | Mantém só saldos, sem criar gastos |
| `desconectar banco` · `desconectar banco Nubank e apagar lançamentos` | Encerra a conexão (com confirmação); os lançamentos ficam, a menos que peça para apagar |

### O que acontece com os dados

- **Fluxo:** `conectar banco` → aceite → link `PUBLIC_BASE_URL/banco/conectar#t=...` → a página abre o widget oficial da Pluggy → a conexão é registrada e a primeira leitura chega no WhatsApp como resumo. Só o hash do link fica guardado; ele expira e vale uma vez.
- **Dono da conexão:** a Pluggy recebe um identificador opaco (HMAC do `APP_SECRET`), nunca tag, nome ou telefone. O bot só aceita uma conexão cujo identificador confere com o de quem pediu o link.
- **Lançamentos:** débitos viram gastos (`origem: banco`) e créditos viram entradas. Não entram: pagamento de fatura, transferência entre contas próprias, aplicação e resgate, estorno e lançamento pendente. Compras parceladas no cartão entram parcela por parcela.
- **Sem duplicar:** um gasto digitado com o mesmo valor em data próxima (±2 dias) é reconhecido como o mesmo lançamento; divisões com amigos casam pelo valor bruto. Reconectar o mesmo banco reaproveita o que já foi importado.
- **Categorias:** primeiro as regras que a pessoa ensinou, depois o catálogo de estabelecimentos, depois a categoria informada pelo banco.
- **Primeira importação:** o mês atual e os meses anteriores em que a pessoa não registrava à mão, até `BANK_INITIAL_SYNC_DAYS` (90).
- **Atualização:** webhook da Pluggy, agendador (`BANK_SYNC_INTERVAL_MS`, 6 h) e `sincronizar banco`. Salário identificado no extrato gera o aviso com o plano do salário; avisos respeitam o horário de 9h a 21h e o `silenciar lembretes`.
- **IA:** o texto de um lançamento do banco (que pode trazer o nome de outra pessoa, como em um Pix) nunca é enviado a provedores de IA, em nenhum modo — vão só categoria, data e valor. Isso vale também para a análise e o relatório semanal escritos pela IA antiga (Groq).
- **Guardado no Firebase:** nome do banco, final da conta, saldos, limites, posição de investimentos e os lançamentos. Nada de senha, token do banco ou número completo de conta. `meus dados`, `exportar meus dados` e `apagar meus dados` incluem as conexões (apagar também encerra a conexão na Pluggy).
- **Limite:** 5 conexões por pessoa.

## 🙋 Personalização

Flag `FEATURE_PERSONALIZATION`. Cada pessoa ajusta como quer ser atendida; nada disso muda cálculos ou regras.

| Mensagem | O que faz |
|---|---|
| `bom dia` · `boa noite` · `e aí` | Saudação com o nome, o total do mês, onde o dinheiro foi (com subcategorias), o foco e a dica mais urgente |
| `minhas dicas` · `como estou?` · `o que posso melhorar?` | Até 4 dicas com os números da pessoa: dívida cara, orçamento, gasto acima do que entrou, fatura vencendo, reserva, delivery, assinaturas, gastos em "Outros", sobra do mês |
| `me chame de Cris` · `esquecer meu nome` | Nome usado nas respostas e no relatório semanal |
| `sou iniciante` · `sou intermediário` · `sou avançado` | Ajusta o tom da IA e o ponto de partida da trilha de aulas |
| `meu foco é sair das dívidas` · `meu foco` · `remover foco` | Focos: sair das dívidas, juntar para um objetivo, montar a reserva, começar a investir, controlar os gastos. Muda a ordem das dicas |
| `ifood é lazer` · `sempre que aparecer petz use Pets` | Ensina uma categoria: corrige os gastos do mês e vale para os próximos, inclusive os que vêm do banco |
| `mudar categoria do último gasto para Lazer` · `isso é transporte` | Corrige só o último gasto digitado |
| `minhas regras` · `esquecer regra ifood` | Lista o que foi ensinado; esquecer uma regra também devolve à categoria anterior os gastos que ela mudou |
| `minhas preferências` | Tudo em um lugar: nome, nível, foco, personalidade, regras, lembretes e bancos |
| `obrigado` · `valeu` | Resposta curta, sem cair em "não entendi" |

O nome escolhido é tratado como dado pessoal: entra na lista de redação e nunca é enviado à IA. Ficam em `preferencias/perfil` (nome, nível e foco) e `regrasCategoria`.

## 🚩 Feature flags e rollback

| Variável | Subsistema |
|---|---|
| `FEATURE_CONVERSATIONAL_AI` | IA conversacional (DeepSeek + consentimento) |
| `FEATURE_PERSONALITIES` | Personalidades |
| `FEATURE_FRIENDS` | Amigos |
| `FEATURE_SPLITS` | Divisões e cobranças (requer amigos) |
| `FEATURE_CARDS` | Cartões e faturas |
| `FEATURE_FINANCIAL_ADVISOR` | Consultoria financeira |
| `FEATURE_INVESTMENT_RESEARCH` | Pesquisa de investimentos |
| `FEATURE_PROACTIVE_MESSAGES` | Lembretes automáticos (requer divisões) |
| `FEATURE_SPENDING_INSIGHTS` | Raio-x dos gastos, assinaturas e detalhe no relatório semanal |
| `FEATURE_FINANCIAL_EDUCATION` | Educação financeira (base local, sem IA) |
| `FEATURE_SALARY_PLAN` | Plano do salário, entradas e simulador |
| `FEATURE_PERSONALIZATION` | Nome, nível, foco, dicas e categorias ensinadas |
| `FEATURE_BANK_SYNC` | Banco via Pluggy (exige as variáveis `PLUGGY_*`, `PUBLIC_BASE_URL` e `APP_SECRET`) |

Em produção cada flag só liga com o valor `true`. Em `NODE_ENV=development`, flags sem valor ficam ligadas.

**Rollback:** defina a flag do subsistema com problema como `false` no Railway e reinicie o serviço. Os dados gravados continuam no Firebase (as mudanças são aditivas) e voltam a ser usados quando a flag for religada. As cinco últimas não dependem de IA nem geram custo de provedor (a Pluggy tem cobrança própria). Com todas as flags desligadas o bot se comporta como a versão anterior; cobranças criadas no fluxo novo continuam aparecendo e respondendo pelos comandos antigos (`cobranças recebidas`, `aceitar cobrança 1`). Para parar só o consumo de IA sem desligar recursos, reduza `AI_MONTHLY_BUDGET_BRL` ou remova `DEEPSEEK_API_KEY`/`BRAVE_API_KEY`.

## 🗃️ Dados e migração

Mudanças só aditivas, sob `grupos/SALVAMONEY/usuarios/{tag}`: `amigos`, `cartoes`, `divisoes`, `privacidade`, `preferencias/personalidade`, `preferencias/lembretes`, `pesquisas`, `idempotencia` (hashes) e `migracoes`. Cobranças novas usam os caminhos existentes (`cobrancasEnviadas`/`cobrancasRecebidas`) com campos extras (`estado`, `valorOriginal`, `valorPago`, `pagamentos`, `fechamentoPrevisto`, `vencimento`...). O perfil financeiro ganha campos opcionais. Controle de custos em `sistema/custosIA`.

Recursos de raio-x, salário, educação, personalização e banco (também só aditivos):

- Por usuário: `entradas/{ano_mes}` (salário e dinheiro extra), `regrasCategoria` (categorias ensinadas), `preferencias/perfil` (nome, nível e foco), `preferencias/educacao` (posição na trilha) e `bancos` (`consentimento`, `itens`, `contas`, `investimentos`, `transacoes` e `preferencias`).
- Gastos importados do banco ficam em `gastos/{ano_mes}/pg_{id}` com `origem: "banco"`; os digitados não mudam de formato.
- Na raiz: `pluggyItems/{itemId}` (qual tag é dona da conexão), `bankLinks/{hash}` (links de conexão, sem o token), `pluggyUsers/{id opaco}`, `bankNotices/{tag}` (avisos aguardando o horário permitido) e `pluggyPendingDeletes` (encerramentos a repetir na Pluggy). Todos são limpos pela manutenção periódica ou por `apagar meus dados`.

Migrações idempotentes (rodam na primeira mensagem do usuário com `FEATURE_CARDS` ou `FEATURE_SPLITS`, marcadas em `migracoes/{id}`):

- `2026_09_cartao_legado`: o antigo `perfilFinanceiro.vencimentoCartao` vira o cartão "Cartão principal" (se não houver cartões).
- `2026_09_cobrancas_estado`: cobranças antigas ganham `estado`, `valorOriginal` e `valorPago` derivados do `status`, nas duas cópias quando existirem. Registros incompletos são mantidos como estão.

Nada é apagado ou renomeado; tags, sessões, usuários, gastos, cobranças, parcelas, metas, alertas, preferências e relatórios existentes continuam iguais.

## ⚠️ Limitações

- Sem banco conectado, fechamento de fatura é estimado; pagamentos entre amigos sempre dependem da confirmação de quem recebe.
- Banco: a conciliação com gastos digitados é por valor igual e datas próximas — duas compras diferentes de mesmo valor na mesma semana podem ser tratadas como uma. Lançamento já importado não é atualizado se o banco corrigir depois. Pix recebido de amigo aparece como entrada. A correspondência das categorias da Pluggy é aproximada (o nome do estabelecimento tem prioridade).
- Banco: a checagem de dono depende de a Pluggy devolver na conexão o identificador enviado no token (`clientUserId`). `PLUGGY_ALLOW_ITEMS_WITHOUT_USER=true` dispensa essa checagem e só deve ser usada em teste.
- Banco: controle de repetição de avisos, de eventos do webhook e limite de requisições ficam em memória, por instância. Com mais de uma instância do servidor, use um armazenamento compartilhado antes de escalar.
- A integração com a Pluggy foi validada com um cliente simulado nos testes; faça uma conexão de teste (sandbox: `PLUGGY_INCLUDE_SANDBOX=true`) antes de liberar para usuários.
- O dashboard usa um token único (`DASHBOARD_TOKEN`): quem tem o token consulta os gastos do mês de qualquer telefone vinculado, inclusive os importados do banco. Trate-o como credencial de administrador e não o compartilhe com usuários.
- Raio-x: gastos com descrição genérica ("compras", "pix") ficam em "Outros" da categoria. Ensinar a categoria (`joão é moradia`) resolve os próximos.
- Educação e plano do salário são orientação educativa: sem recomendação de produto específico, taxa do dia ou promessa de retorno.
- O custo de imagem é estimado por requisição; tokens das chamadas antigas ao Groq são estimados pelo tamanho do texto.
- Com a IA conversacional ligada, as chamadas antigas ao Groq (resumo, dicas, classificador de categoria) também exigem o consentimento do usuário e recebem conteúdo sanitizado.
- O contexto da IA fica em memória: reiniciar o processo limpa a conversa (dados financeiros não se perdem).
- Pesquisa depende da disponibilidade da Brave e das fontes; sem tarifa configurada ela fica em modo "sem verificação ao vivo".
- Orientações são educativas e não substituem consultoria profissional personalizada.

---

## Segurança recomendada

Configure `WEBHOOK_TOKEN` para recusar chamadas ao webhook sem token. O token pode ser enviado por `Authorization: Bearer ...`, pelo header `x-webhook-token` ou pela query `?webhook_token=...`, conforme o provedor permitir.

Configure `DASHBOARD_TOKEN` para proteger `/api/dashboard` e `/api/gasto/:id`. Com ele ativo, abra o dashboard com `?token=SEU_TOKEN` para que a interface repasse o token nas chamadas da API.

Use `NODE_ENV=production` no Railway. Sem `NODE_ENV`, o backend também assume o modo seguro: webhook e API do dashboard recusam chamadas enquanto os tokens não estiverem configurados. Para desenvolvimento local sem tokens, declare explicitamente `NODE_ENV=development`.

Por padrão, logs escondem telefone, mensagens e transcrições. Use `LOG_SENSITIVE_DATA=true` somente em diagnóstico controlado.

Com `FEATURE_BANK_SYNC` ligada o servidor ganha quatro rotas (ausentes com a flag desligada):

| Rota | Proteção |
|---|---|
| `GET /banco/conectar` | Página estática com CSP restrita (script só do endereço do Pluggy Connect e com nonce), `X-Frame-Options: DENY` e sem cache. O token do link fica no fragmento (`#t=`), que não vai para o servidor nem para logs de acesso |
| `POST /api/banco/connect-token` · `POST /api/banco/item` | Exigem o token de uso único do link; limite de requisições por IP; erros sem detalhes internos |
| `POST /webhook/pluggy` | Assinatura HMAC (`PLUGGY_WEBHOOK_SECRET`, tolerância de 5 min) ou token (`PLUGGY_WEBHOOK_TOKEN`). O conteúdo do webhook serve só de gatilho: os dados são sempre buscados de novo na API da Pluggy |

Defina um `APP_SECRET` próprio antes de ligar o banco (sem ele o servidor usa o `WEBHOOK_TOKEN` e avisa no log). Esse segredo gera o identificador que prova de quem é cada conexão, então **não o troque sem necessidade**. Para trocar, coloque o valor anterior em `APP_SECRET_OLD`: as conexões existentes continuam reconhecidas e as novas já usam o segredo novo. Se o segredo mudar sem o anterior, a conexão aparece em `meus bancos` como "não reconhecida", para de importar, a pessoa é avisada uma vez e tudo volta sozinho quando o valor anterior for informado.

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
| `src/bot-service.js` | Orquestra os comandos recebidos pelo bot |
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
| `src/safe-log.js` | Máscaras para logs de telefone, texto e mídia |
| `src/dashboard-page.js` | HTML atual do dashboard |
| `src/expense-parser.js` | Parser de valor, gasto simples e parcelamento |
| `src/ai/ai-gateway.js` | DeepSeek → GPT-OSS com timeout, retry único, circuit breaker, orçamento e consentimento |
| `src/ai/privacy.js` | Redação e sanitização de tudo que sai para provedores externos |
| `src/ai/cost-tracker.js` | Orçamento mensal com reserva atômica, tarifas configuráveis e alertas ao administrador |
| `src/ai/request-context.js` | Contexto por mensagem (consentimento, `messageId`) |
| `src/services/idempotency-store.js` | Chaves idempotentes (hash) para ações mutáveis |
| `src/services/migration-service.js` | Migrações aditivas e idempotentes por usuário |
| `src/bot/assistant-service.js` | Orquestra os recursos novos e as prévias pendentes |
| `src/bot/split-parser.js` · `split-service.js` | Interpretação, prévia e gravação de divisões |
| `src/bot/obligation-service.js` · `charge-state.js` | Máquina de estados de cobranças, pagamentos e lembretes |
| `src/bot/friend-service.js` · `card-service.js` | Amigos/apelidos e cartões/ciclos |
| `src/bot/advisor-service.js` · `financial-planner.js` | Perfil ampliado e plano determinístico |
| `src/bot/investment-research-service.js` · `src/research/*` | Pesquisa com Brave, política de fontes e catálogo |
| `src/bot/proactive-scheduler.js` | Lembretes de fechamento e vencimento |
| `src/bot/merchants.js` | Catálogo de estabelecimentos e subcategorias |
| `src/bot/spending-insights.js` · `spending-insights-service.js` | Raio-x: contas puras e comandos |
| `src/bot/education-topics.js` · `education-service.js` | Base de conhecimento, comparações, trilha e interpretação das perguntas |
| `src/bot/salary-plan-service.js` · `investment-simulator.js` | Plano do salário, entradas e juros compostos |
| `src/bot/personalization-service.js` | Saudação, dicas, nome, nível, foco e categorias ensinadas |
| `src/pluggy/pluggy-client.js` · `webhook-signature.js` · `transaction-mapper.js` | Cliente HTTP da Pluggy, verificação do webhook e conversão de lançamentos |
| `src/bot/bank-service.js` · `bank-sync-service.js` · `bank-sync-scheduler.js` | Comandos, consentimento, link, sincronização, conciliação e manutenção |
| `src/bank-routes.js` · `bank-connect-page.js` | Rotas e página de conexão do banco |

---

## Verificação local

```bash
npm run check
npm test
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
