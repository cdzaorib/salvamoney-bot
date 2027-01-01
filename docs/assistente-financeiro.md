# Assistente financeiro no WhatsApp

Para começar, três mensagens bastam: `recebo 3000 todo dia 5`, os gastos do dia (`mercado 50`) e `quanto posso gastar?`. O resto do guia mostra o que mais dá para pedir. Quem quer juntar o banco segue o [guia do Meu Pluggy](pluggy-preview.md).

## Fechamento da semana e quanto sobra até o salário

| Mensagem | O que acontece |
| --- | --- |
| `fechamento semanal` | Quanto está livre até o salário, o que vence até lá, os gastos da semana e as possíveis duplicatas |
| `ativar fechamento semanal` | Recebe a mensagem todo domingo às 20h. `configurar fechamento semanal sexta 19h` muda o dia e a hora |
| `quanto posso gastar?` | Só a parte do dinheiro livre |
| `posso gastar 300?` ou `posso comprar um tênis de 300?` | Diz se cabe, com as contas já separadas |
| `meu saldo é 1000` ou `tenho 500 no nubank e 300 na carteira` | Informa o saldo de hoje para quem não conectou o banco |

O valor livre parte do melhor dado disponível, nesta ordem:

1. **Saldo do banco** conectado, sem poupança e investimentos.
2. **Saldo informado**, válido por sete dias ou até o próximo salário. Os gastos anotados depois dele já são descontados.
3. **Renda cadastrada** menos o que foi gasto desde o último pagamento. É uma estimativa, e a mensagem diz isso.

Desse valor saem a fatura do cartão que vence antes do salário, as contas fixas que ainda não foram pagas, as parcelas, as cobranças de amigos aceitas e o que falta para a meta do mês. A compra no cartão conta na semana em que foi feita; no saldo, ela só pesa quando a fatura vence. Assim, compra e fatura não são descontadas duas vezes.

A fatura ainda aberta já conta o que vai entrar até ela fechar: parcelas, assinaturas do cartão e compras anotadas que o banco ainda não mostrou. A mensagem diz quanto falta entrar, para o número bater com o aplicativo do cartão.

**A conta que venceu sem ser paga continua separada.** Ela aparece com o aviso “venceu e não achei o pagamento” e a frase pronta para contar que já foi paga. Assim o valor livre não sobe sozinho no dia seguinte ao vencimento. Com o banco conectado, esse aviso dura cinco dias, ou vinte quando o banco já mostrou o pagamento do mês anterior.

**O extrato não usa os mesmos nomes que a pessoa.** O bot sabe que “Enel” paga a conta de luz, “Sabesp” a de água e “Prefeitura” o IPTU, mesmo com o valor um pouco diferente. Um Pix para o dono do imóvel conta como o aluguel quando tem o valor exato e cai perto do vencimento. Depois de três meses para a mesma pessoa, conta também com o reajuste.

**Conta paga antes de olhar o saldo.** Quem informa o saldo e, no mesmo dia, anota que pagou uma conta recebe uma pergunta: esse dinheiro já tinha saído? Com a resposta, o valor não é descontado duas vezes.

Com o banco conectado, o bot espera o salário por até cinco dias se ele atrasar. O vencimento da fatura vem do cartão cadastrado ou, na falta dele, do próprio banco.

### Valor da fatura sem conectar o banco

Quem não anota todas as compras do cartão pode contar o valor que aparece no aplicativo dele:

| Mensagem | O que acontece |
| --- | --- |
| `minha fatura está em 800` ou `o nubank veio 1200` | Vira conta a pagar no vencimento, sem somar nos gastos. O bot compara com as compras anotadas e diz a diferença |
| `fatura 1200 vence dia 10` | O mesmo, já com o vencimento |
| `fatura do nubank 800 dia 28` ou `vou pagar o nubank 800 dia 28` | Separa o dinheiro até o dia em que a pessoa vai pagar. O vencimento do cartão não muda |
| `vou pagar a fatura dia 28` | Pergunta só o valor e separa o dinheiro até esse dia |
| `minha fatura` | Valor, vencimento e se a fatura ainda está aberta |
| `paguei a fatura` ou `paguei o nubank` | Sugere o valor que estava em aberto. Basta responder `sim` |
| `não paguei a fatura` ou `apagar pagamento da fatura` | Tira o pagamento anotado, e a fatura volta a ficar em aberto |
| `apagar fatura do nubank` ou `fatura zerada` | Esquece o valor contado. As compras anotadas nesse cartão continuam contando |
| `não consigo pagar a fatura` ou `devo parcelar a fatura?` | Explica o que costuma sair mais barato |

- Compras no cartão anotadas depois dessa mensagem somam na fatura aberta. Depois de paga, um valor novo é da próxima.
- Se falta o vencimento ou há mais de um cartão, o bot pergunta só isso.
- O apelido do cartão cadastrado vale como o nome do banco: `paguei o roxinho 800`.
- `gastei 300 no cartão` e `nubank 300` não dizem se foi uma compra ou o pagamento da fatura, então o bot pergunta com o quê foi.
- Quem cadastrou a fatura como conta de todo mês não a vê duas vezes: aquele valor só vale enquanto a pessoa não conta o certo nem anota as compras do cartão.
- Com o cartão no banco conectado, vale o valor do banco.

### Contas de todo mês

O valor livre só fica certo se o bot conhece as contas. Dá para contar do jeito que se fala:

| Mensagem | O que acontece |
| --- | --- |
| `aluguel 1200 todo dia 10` | Mostra a conta e grava depois do SIM |
| `pago 99 de internet` ou `luz vence dia 15` | Pergunta só o que falta: o dia ou o valor |
| `minhas contas: aluguel 1200 dia 10, luz 150 e netflix 55,90` | Cadastra várias de uma vez |
| `gasto fixo internet 99 dia 10` | Grava na hora |
| `a conta de luz veio 120` | Pergunta se já foi paga antes de anotar como gasto |
| `contas a pagar` · `listar fixos` · `apagar fixo internet` | Mostra o que falta pagar, a lista completa ou tira uma conta |

- Cadastrar de novo com o mesmo nome corrige o valor e o dia. Não cria uma segunda conta.
- A conta cadastrada não é um gasto. Quando pagar, anote `paguei aluguel 1200`, e o bot para de separar aquele valor.
- Uma conta com dia que ainda não chegou, como `aluguel 900 dia 28` dita no dia 20, não vira gasto. O bot oferece cadastrar e já separa o dinheiro.
- “Gasto uns 800 de mercado por mês” é um hábito, sem dia para vencer. O bot oferece um aviso se passar desse valor.

### Contas que se pagam uma vez só

Um boleto ou uma consulta que ainda vai vencer não é gasto, mas o dinheiro já tem dono. O bot separa esse valor até o pagamento:

| Mensagem | O que acontece |
| --- | --- |
| `boleto 300 dia 28` ou `dentista 200 sexta que vem` | Diz se cabe e pergunta se separa o dinheiro. Responder `todo mês` cadastra como conta fixa |
| `conta a pagar boleto 300 dia 28` | Separa na hora |
| `contas a pagar: pintor 400 dia 27, multa 90 dia 26` | Separa várias de uma vez |
| `tenho que pagar 300 de dentista` ou `separar 300 para o boleto` | Pergunta só o dia |
| `chegou um boleto de 300` | Pergunta se já foi pago. Responder `dia 28` separa o dinheiro até lá |
| `paguei boleto 300` | Anota o gasto e tira a conta da lista |
| `apagar conta boleto` ou `não vou mais pagar o dentista` | Tira a conta da lista, sem anotar gasto |

- O valor fica fora de `quanto posso gastar?` até o pagamento, mesmo depois de vencer. Um mês depois do vencimento, a conta esquecida deixa de prender o dinheiro.
- O que vence depois do próximo salário aparece em *Mais para frente*, no fim de `contas a pagar`, e não mexe no que está livre agora.
- `dentista 200 sexta` pode ser a sexta que passou ou a que vem, então o bot pergunta. Já `mercado 50 sexta` é a última sexta.
- Dito no dia 29, `boleto 300 para dia 28` é o do mês que vem. Se o boleto vence hoje ou já venceu, o bot pergunta se foi pago.
- Com o banco conectado, o pagamento que aparece no extrato também tira a conta da lista.
- Uma compra do dia a dia com data, como `uber 20 dia 28`, só recebe a conta de quanto sobra. Uma despesa maior e distante, como `festa 2000 em dezembro`, vira a sugestão de juntar aos poucos.
- O bot não manda lembrete no dia do vencimento.

## Compras e parcelas repetidas

| Mensagem | O que acontece |
| --- | --- |
| `revisar` ou `tem parcela duplicada?` | Pergunta sobre um caso por vez, com as opções numeradas. Também aceita `sim` e `não` |
| `desfazer revisão` | Desfaz a última resposta |

O bot procura nos três últimos meses, com ou sem banco conectado:

- o mesmo parcelamento ou a mesma parcela lançados duas vezes;
- a compra anotada inteira e também em parcelas;
- a mesma compra anotada à mão e trazida pelo banco ou pela fatura em CSV, mesmo que a pessoa tenha arredondado o valor, usado outro nome ou anotado dias depois. Ficam o nome e a categoria que ela escolheu, com o valor exato;
- a conta anotada inteira e depois dividida com alguém. Nesse caso, o bot pergunta logo depois da divisão;
- a mesma mensagem enviada duas vezes em poucos minutos;
- duas cobranças iguais do mesmo lugar no mesmo dia, para conferir com a loja;
- o pagamento da fatura anotado como gasto quando as compras do cartão já contaram.

Nada é apagado sem resposta. Duas corridas iguais no mesmo dia são comuns e não viram pergunta. Quando a pessoa diz que são compras diferentes, o par não volta a aparecer.

**A fatura não soma duas vezes.** Com `paguei a fatura 850`, o bot confere se as compras do cartão já foram anotadas. Se foram, o pagamento só baixa o saldo. Se não foram, ele pergunta se a pessoa anota as compras aqui e guarda a resposta. Quando o banco conectado já mostrou o mesmo pagamento, o bot avisa e não anota de novo. Quando ainda não mostrou, o aviso baixa a fatura na hora e não é descontado outra vez depois. Com mais de um cartão, diga o nome: `paguei a fatura do nubank 850`. O mesmo pagamento contado de novo em poucos dias é confirmado antes.

## Quanto guardar e como investir

| Mensagem | O que acontece |
| --- | --- |
| `recebo 10 mil todo dia 5` | Salva a renda e diz quanto é bom, muito bom e excelente guardar |
| `quanto devo guardar?` | As mesmas faixas, comparadas com os gastos dos últimos meses |
| `guardar 1000 por mês` | Define a meta, que vale todo mês até ser trocada ou cancelada com `cancelar meta` |
| `guardei 300` ou `guardei 300 na reserva` | Registra o valor guardado. Não é gasto |
| `quanto já guardei?` · `desfazer guardado` | Mostra o total ou tira o último registro |
| `como investir` | Pergunta só o que falta saber e explica o próximo passo |
| `qual é o meu perfil de investidor?` · `sou moderado` | Descobre, mostra ou troca o perfil: conservador, moderado ou arrojado |
| `simular investimento 500 por mês por 12 meses` | Rendimento e imposto. Aceita `a 10% ao ano`, `a 1% ao mês` e `a 110% do CDI` |

**As faixas sobem com a renda.** São de 3%, 5% e 10% para quem recebe até R$ 1.500 e chegam a 15%, 25% e 40% a partir de R$ 20.000. Com R$ 10.000, por exemplo, são R$ 1.000, R$ 2.000 e R$ 3.000. Entre um ponto e outro a porcentagem muda aos poucos. Com `definir faixas de economia`, valem as da pessoa.

**O que cabe vem dos gastos reais.** O bot usa a média de até três meses fechados, sem contar o mês em que a pessoa começou a anotar pela metade, e soma as contas fixas que não foram anotadas. Quem tem pouca folga recebe um valor menor para começar.

**A ordem dos investimentos é fixa:** quitar dívida cara, montar a reserva de emergência e só então escolher pelo prazo. O bot fala de tipos de produto e não de um título específico. Quem tem menos de 18 anos recebe só educação financeira.

**As sugestões seguem o perfil da pessoa.** O bot pergunta, em linguagem simples, como ela reage quando o dinheiro oscila: prefere não ver o valor cair (conservador), aceita alguma oscilação (moderado) ou aguenta quedas fortes (arrojado). O conservador fica na renda fixa. O moderado pode levar uma parte pequena do dinheiro de longo prazo para ETFs de ações. O arrojado, uma parte maior, e cripto só em parcela pequena. Bolsa e cripto valem só para o que fica 5 anos ou mais, e nunca antes de a dívida cara estar quitada e a reserva pronta. Quem responde `não sei` segue pelo mais cauteloso e não ouve a pergunta de novo. Vale sempre o aviso: é informação geral, não uma recomendação individual.

**A taxa não é inventada.** A simulação consulta a meta da Selic na [série 432 do Banco Central](https://dadosabertos.bcb.gov.br/dataset/432-taxa-de-juros---meta-selic-definida-pelo-copom). Se a consulta falhar, o bot pede a taxa. O imposto segue a tabela da renda fixa da [Lei 11.033/2004](https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2004/lei/l11033.htm), pelo tempo de cada depósito.

## Aprender com as correções

| Mensagem | O que acontece |
| --- | --- |
| `mover uber para Trabalho` | Muda a compra mais recente em Uber e pergunta se vale para as próximas |
| `isso é lazer` | Muda o gasto que acabou de ser anotado (até 2 horas depois) |
| `mover mercado do dia 17 para casa` | O dia ou o valor ajudam a escolher a compra |
| `sempre coloca uber em trabalho` | Guarda a regra direto e pergunta sobre as compras deste mês |
| `organizar categorias` | Mostra um lugar por vez entre as compras que ficaram em “Outros” |
| `minhas regras` · `esquecer regra 1` | Lista ou apaga o que foi aprendido |
| `mudar uber para 30` | Corrige o valor de um gasto anotado à mão |

- Se a categoria não existir, `mover` cria uma nova. Formas de pagamento, datas e lugares de guardar dinheiro não viram categoria.
- A regra é do estabelecimento e fica só no perfil da pessoa, em `regrasEstabelecimento`. “Uber” não vale para “Uber Eats”.
- Ela vale para gasto por texto, áudio, foto, IA, divisão, fatura em CSV e banco. Passa na frente das palavras conhecidas e da sugestão da IA.
- Nada é aprendido sem um SIM, exceto com “sempre” e em `organizar categorias`, que avisam antes.
- Mudar uma parcela muda o parcelamento inteiro. Apagar uma categoria apaga as regras dela.

## Assinaturas, aumentos e despesas anuais

| Mensagem | O que acontece |
| --- | --- |
| `minhas assinaturas` | Lista as mensalidades e as contas que se repetem, com o total por mês e por ano |
| `ignorar assinatura 2` · `acompanhar assinatura Netflix` | Tira da lista ou volta a acompanhar |
| `despesa anual IPVA 1800 em janeiro` | Cadastra e diz quanto guardar por mês até lá |
| `ipva 1800 em janeiro` ou `pago 900 de iptu todo ano` | Oferece cadastrar como despesa anual. Se faltar o mês, pergunta |
| `despesas anuais` · `apagar despesa anual IPVA` | Lista ou apaga |
| `guardei 150 para o IPVA` · `usei 150 do IPVA` | Põe ou tira dinheiro da reserva dessa despesa |
| `paguei o IPVA` · `IPVA foi à vista` | Registra o pagamento ou corrige um que parecia parcela |

- Uma cobrança vira mensalidade depois de três meses seguidos com valor parecido. Para marcas conhecidas, como Netflix e Spotify, bastam dois. Parcelas, faturas e compras comuns ficam de fora.
- Conta de luz, água ou escola pode variar: aparece com a média das três últimas.
- Quando o valor muda pelo menos R$ 1 e 2%, o aviso sai na hora (se a pessoa anotou o gasto) e no fechamento da semana. Se houver conta fixa cadastrada com o valor antigo, o bot oferece atualizar.
- O que vence até o próximo salário já sai do valor livre. Conta fixa cadastrada não é contada duas vezes.
- A despesa anual é dividida pelos salários que faltam. O pagamento é reconhecido pelo nome (ou por “Prefeitura” e “Sefaz”, quando o valor fecha), de 75 dias antes a 45 dias depois do vencimento, vindo do banco, da fatura ou de uma mensagem. Ele usa a reserva e passa para o ano seguinte com o valor novo.
- Um pagamento que cabe de 2 a 12 vezes no valor cadastrado é tratado como carnê: 600 de um IPVA de 1.800 é a primeira de três. As próximas entram nas contas do mês, menos o que a reserva cobre.
- Apagar o lançamento do pagamento devolve o dinheiro à reserva.

## Metas com nome, para uma pessoa ou para o casal

| Mensagem | O que acontece |
| --- | --- |
| `criar meta viagem 5000 até dezembro com Bia` | Cria a meta, diz quanto dá por mês e convida a pessoa |
| `convidar Carlos para a meta viagem` | Convida pelo nome de um amigo ou pelo número de WhatsApp da pessoa |
| `aceitar meta viagem` · `recusar meta viagem` | Responde ao convite |
| `guardei 200 para a viagem` · `tirei 50 da viagem` | Anota no que a própria pessoa guardou |
| `minhas metas` · `meta viagem` | Mostra o progresso, quanto falta e quanto dá por mês para cada um |
| `mostrar só o total na meta viagem` · `mostrar cada valor na meta viagem` | Muda o que a outra pessoa vê |
| `mudar meta viagem para 6000` · `meta viagem até março` | Muda o valor ou o prazo e avisa a outra pessoa |
| `sair da meta viagem` · `apagar meta viagem` | Sai da meta, com confirmação |

- **Cada um mantém o próprio orçamento.** O que a pessoa guarda fica no perfil dela, em `economias`, e só desconta do valor livre dela. Em `metasCompartilhadas` ficam o nome, o valor, o prazo e quem participa.
- **Cada um escolhe o que mostrar:** só o total guardado (padrão) ou cada valor com a data e um aviso. Gastos, renda e outras metas nunca aparecem para a outra pessoa.
- A meta batida avisa todo mundo. Quem sai leva o que guardou, e a meta continua com quem fica.
- São até 5 pessoas por meta e 20 metas por pessoa. Quem não é amigo nem divide outra meta recebe no máximo um convite por dia da mesma pessoa.
- Convites e avisos dependem de `FEATURE_SHARED_GOALS=true`. Com ela desligada, as metas continuam, mas cada pessoa vê só a própria parte.
- `criar meta de economizar 500 esse mês`, `guardar 500 por mês` e `minha meta` continuam sendo a meta do mês. O que vai para uma meta com nome também conta nela.

## Painel no navegador

| Mensagem | O que acontece |
| --- | --- |
| `painel` ou `abrir painel` | Envia um link pessoal, que vale por 2 horas |
| `fechar painel` | Cancela o link antes disso |

O painel mostra quanto está livre até o salário e para onde vai o resto, as compras para revisar, as parcelas dos próximos seis meses, as metas, as assinaturas e os gastos do mês por categoria. Dá para resolver uma compra repetida, escolher a categoria do que ficou em “Outros” e desfazer, sem voltar à conversa.

- **Os números são os mesmos do WhatsApp.** O painel usa os mesmos cálculos e a mesma fila de gravação. O que é resolvido em um lugar já aparece resolvido no outro.
- **O link é o acesso.** Ele leva um segredo sorteado depois do `#`, parte do endereço que o navegador não envia ao servidor. O banco guarda só o resumo (SHA-256) em `painelAcessos`, com a validade.
- Cada pessoa tem um link por vez: pedir outro cancela o anterior. `sair da conta` e `apagar meus dados` no WhatsApp também cancelam.
- O painel não mostra tag, telefone nem gastos de outra pessoa. Nas metas em dupla, aparece só o que cada uma escolheu mostrar.
- A página não usa cookie nem carrega nada de outros sites. O segredo não vai para o log, mesmo com `LOG_SENSITIVE_DATA=true`.

Para ligar, use `FEATURE_WEB_PANEL=true`. No Railway, o endereço vem do domínio público do serviço (variável [`RAILWAY_PUBLIC_DOMAIN`](https://docs.railway.com/variables/reference)). Em outro lugar, preencha `PANEL_URL`. O `/dashboard` antigo continua funcionando com o `DASHBOARD_TOKEN`.

## Escrever do seu jeito

| Mensagem | O que acontece |
| --- | --- |
| `ajuda` · `ajuda guardar` | Mostra os assuntos ou os comandos de um deles |
| `mercado R$ 50` · `aluguel 1.200` · `50 reais no uber` | Anota o gasto. O valor pode vir com “R$”, com “reais” ou só o número |
| `mercado 50 uber 20` | Anota os dois gastos, mesmo sem vírgula |
| `almocei 35` · `coloquei 50 de gasolina` · `peguei um uber 20` | Anota “almoço”, “gasolina” e “uber” |
| `limite mercado` · `cobrar o Carlos` · `comprei um celular em 10x` | Pergunta só o que falta, e a resposta completa o pedido |
| `transferi 500 para minha conta` · `depositei 300` | Não anota: o dinheiro continua sendo da pessoa |
| `emprestei 50 pro João` · `peguei 50 emprestado` | Pergunta antes de anotar o que saiu. O que entrou não conta como renda, porque vai ser devolvido |
| “recebi 3000 e paguei 900 de aluguel” | Atende os dois pedidos, um de cada vez |
| `R$ 800` | Pergunta de que é o valor, porque pode ser gasto, dinheiro que entrou ou que foi guardado |
| `seguro 12x 150` | Pergunta se R$ 150 é cada parcela ou o total. Com “12x de 150” ou “150 em 12x”, anota direto |
| “tô gastando muito com delivery?” | Compara com os meses anteriores |
| “tô sem grana” · “acabou meu dinheiro” | Acolhe e mostra quanto ainda dá para usar até o salário |
| “tô preocupado com as contas” | Acolhe e mostra o fechamento da semana, para ver a situação como ela está |
| “quero me organizar” · “me ajuda a organizar minhas finanças” | Começa o plano financeiro, perguntando só o que falta |
| “tenho medo de investir” · “é seguro investir?” | Explica por onde se começa com segurança e aponta o perfil de investidor. É informação geral, não recomendação |
| “preciso economizar” · “preciso gastar menos” | Diz quanto é bom guardar ou onde dá para cortar, com os gastos da própria pessoa |
| “dá pra comprar um celular de 1500 em 10x?” | Simula a compra |
| “teto de 400 com lazer” | Cria um aviso para esse limite |
| `o que é CDB?` | Explica o termo em poucas linhas |
| `300 na poupança` · `quero comprar um notebook de 3000` | Sugere guardar ou criar a meta. Só grava depois do SIM |
| `apagar mercado` | Mostra os gastos parecidos e pergunta qual. Só `apagar último` apaga na hora |
| `desfazer` · `volta atrás` | Volta atrás no que a última mensagem anotou ou apagou. Enviado de novo, traz de volta |
| `errei, foi 700` · `errei` | Corrige o valor do que acabou de ser anotado, ou pergunta o que mudou |
| `mudar aluguel para 950` · “a netflix subiu para 55” · “o boleto veio 350” | Muda o valor da conta com esse nome, sem criar um gasto |
| “não paguei a luz” · “não comprei o tênis” | Tira o que foi anotado, ou confirma que a conta continua para pagar |

- Valor por extenso funciona: “cinquenta reais”, “dois mil e quinhentos”, “40 conto”.
- Com dois números na frase, vale o que tem “R$” ou “reais”: em “tênis 42 R$ 300”, o tênis custou R$ 300. Sem isso, o bot separa o preço do que é tamanho, quantidade, endereço ou modelo e, se restar dúvida, pergunta: “São 2 gastos ou um só?”.
- Uma mensagem pode ter até cinco pedidos diferentes. Se um deles precisar de resposta, o bot faz a pergunta e diz o que enviar depois.
- O bot só anota em reais. “20 dólares no steam” recebe a pergunta de quanto deu em reais.
- Uma compra com entrada e parcelas vai em duas mensagens, para o total ficar certo. O bot mostra as duas já escritas.
- `desfazer`, `apagar último` e `errei, foi 700` valem para gasto, conta a pagar, conta fixa, despesa anual, fatura, pagamento de fatura, dinheiro guardado, meta, saldo, salário, cartão e limite. Uma lista enviada na mesma mensagem se desfaz inteira. Depois de três dias, é preciso dizer o nome: `apagar conta boleto`.
- “Na verdade é 350” logo depois de uma pergunta, como `posso comprar um tênis de 300?`, refaz a pergunta com o valor novo e não mexe no último gasto.
- “O mercado foi 60” logo depois de `mercado 50` pode ser o valor certo ou outra compra: o bot pergunta. Se duas contas têm o mesmo nome, ele também pergunta qual mudou.
- O dia, o cartão e o nome de um gasto ainda não mudam pela conversa. O bot avisa e pede para desfazer e contar de novo.
- O que foi avisado a outra pessoa, como uma divisão ou uma cobrança, não volta com `desfazer`: use `cancelar cobrança 1`.
- Quando falta o valor, o dia, a pessoa ou o número de parcelas, o bot pergunta e a resposta completa o pedido.
- `saquei 100` conta como gasto, do mesmo jeito que o saque aparece no extrato. Quem anota cada compra paga em dinheiro pode tirar o saque com `apagar saque`, para não contar duas vezes.
- A foto de um comprovante entra no dia que aparece nela ou, se não houver data, no dia de hoje. Pix recebido e transferência entre contas próprias não viram gasto.
- “Isso mesmo”, “pode lançar” e 👍 valem como sim. Se a resposta não der para entender, o bot repete a pergunta, e `cancelar` encerra.
- Um “sim” enviado depois de outro assunto não executa nada: o bot mostra a pergunta antes. Depois de três mensagens sobre outra coisa, ela deixa de valer.
- Dinheiro que entra não vira gasto: “caiu o 13º, 3000” recebe uma orientação do que fazer com ele.
- Isso tudo funciona sem IA.

## A IA e os números da pessoa

Com `FEATURE_CONVERSATIONAL_AI=true` e o aceite da pessoa, o que as regras não resolvem sozinhas vira conversa com a IA:

1. **Ela consulta, o servidor responde.** Para saber quanto a pessoa gastou, quanto sobra ou como está uma meta, a IA chama uma ferramenta do servidor. Ela não acessa o banco de dados e não faz conta de cabeça: para somar ou tirar percentual, usa a calculadora do servidor.
2. **Ela prepara, a pessoa confirma.** Para anotar um gasto contado no meio de uma conversa (“ontem rolou uma pizza, deu 82,50 pra mim”), a IA prepara a anotação, o servidor mostra a prévia e só grava depois do SIM. O valor só é aceito se a pessoa escreveu aquele número.
3. **Ela escreve do jeito da conversa.** Não há frases prontas: a resposta acompanha como a pessoa escreve. O que ela pediu de forma explícita (`fala mais formal`, `sem emoji`, uma personalidade) segue como informação para a IA.

Antes do envio, o servidor confere cada valor, porcentagem, parcela e prazo do texto. Se algum não veio de uma ferramenta nem da própria pessoa, a IA refaz uma vez; se errar de novo, vai uma resposta mínima só com os dados conferidos. A mesma conferência barra “anotei” sem gravação e qualquer afirmação de Pix, pagamento ou transferência, que o SalvaMoney não faz.

A IA guarda uma memória por pessoa: as últimas mensagens (por até 30 dias), um resumo e o que a pessoa pediu para lembrar. `minha memória` mostra tudo; `apagar memória` e `desligar memória` fazem o que dizem. A arquitetura completa está em `docs/arquitetura-conversa.md`.

## Outros comandos

- `salário líquido 2026 3000 dependentes 0` estima a remuneração CLT mensal para um vínculo em 2026. A simulação mostra INSS e IRRF em separado, com as faixas da [Receita Federal](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/2026) e do [INSS](https://www.gov.br/inss/pt-br/direitos-e-deveres/inscricao-e-contribuicao/tabela-de-contribuicao-mensal/). A renda cadastrada permanece como foi informada.
- `simular economia gastos 2000` compara as mesmas faixas de `quanto devo guardar?` com os gastos que você informar, sem mudar nada. Inclua contas e parcelas uma vez. Também dá para informar a renda na hora: `simular economia 3000 gastos 2000`.
- `definir faixas de economia 10 17 33` troca as três porcentagens da renda que valem como bom, muito bom e excelente. Só mudam para você.
- `parcelei 100 compra em 3x` registra as parcelas em centavos, informa o último mês e mostra quanto ainda sobra até o salário. `minhas parcelas` mostra os lançamentos parcelados para o mês atual e os próximos cinco, incluindo parcelas registradas que já foram pagas.
- `posso comprar celular 1500 em 10x?` diz se a compra cabe, qual mês aperta mais e quanto sobra em cada um. O mês atual usa o mesmo saldo livre de `quanto posso gastar?`. Os outros descontam da renda os gastos de sempre, as parcelas, a reserva das despesas anuais e a meta. Com o vencimento do cartão cadastrado, a primeira parcela entra no mês da fatura certa. Dá para completar com outros dados: `simular compra 1200 em 6x mês que vem gastos 1800 guardando 500 ou à vista 1100`. Aceita até 72 parcelas.
- `acompanhar PETR4` salva um código e `minha lista de ações` abre a lista com a página oficial de empresas da B3. `parar de acompanhar PETR4` remove o código. A lista serve para consultar demonstrações e fatos relevantes.
- `gastos do banco` consulta a conexão cadastrada para aquele titular. [Configuração do Meu Pluggy](pluggy-preview.md).
- Para trazer os gastos sem conectar o banco, mande no WhatsApp o arquivo *CSV* ou *OFX* do extrato ou da fatura, do jeito que o banco exporta e sem legenda. Também dá para colar: `prévia fatura` ou `prévia extrato` numa linha e, embaixo, `data;descricao;valor` com as compras (na fatura, positivas; no extrato, com sinal de menos). A prévia deixa de fora entradas, pagamentos de fatura, aplicações, repetições e possíveis duplicatas por data e valor, e mostra o valor exato do que você anotou arredondado. Compra devolvida na própria fatura não entra; se ela já estava nos seus gastos, o bot pergunta se é para tirar. Confira as linhas e responda *SIM* ou use o código da resposta para confirmar. A prévia fica em memória por 15 minutos. Para voltar atrás: `desfazer importação`. [O que o bot aceita em cada arquivo](inteligencia-financeira.md#importar-documentos).
- `quanto posso gastar saldo 1000 extras 150 guardando 200` salva o saldo de hoje e mostra quanto fica livre até o salário, com a mesma conta de `quanto posso gastar?`. Considere em “extras” as contas que ainda não estão no SalvaMoney.

## Qwen por Ollama

Em uma instância Ollama acessível pelo backend, carregue `qwen3.5:9b`. Configure `OLLAMA_BASE_URL` com a raiz da API nativa, `OLLAMA_MODEL=qwen3.5:9b` e `FEATURE_CONVERSATIONAL_AI=true`. A configuração permite HTTP em loopback e na rede privada do Railway. Por HTTPS, use um endpoint autenticado e configure `OLLAMA_API_KEY` no bot para o proxy que valida essa chave.

Ao habilitar o Ollama, o usuário precisa aceitar a nova configuração de privacidade. A IA recebe perguntas filtradas e pode usar agregados do orçamento, do mês e das metas. A consulta bancária corre fora do modelo. O parser local e as respostas determinísticas continuam disponíveis se o modelo falhar. Áudio e imagem ainda usam a configuração de mídia da Groq.

## PostgreSQL no Railway

Com `STORAGE_BACKEND=postgres` e `DATABASE_URL`, o bot guarda tudo em um Postgres. O [guia para colocar no ar](colocar-no-ar.md#guardar-os-dados-no-railway-em-vez-do-firebase) traz o passo a passo.

- `npm run migrate:postgres` só conta as contas e o tamanho dos dados no Firebase.
- `npm run migrate:postgres -- --apply` copia, confere e grava em uma tabela exclusiva do bot. Se ela já tem dados, nada muda neles: o comando só guarda uma cópia de segurança por 7 dias.
- Os dados ficam em uma linha JSONB, no mesmo formato do Firebase, e as gravações entram uma de cada vez. Serve para um bot pessoal: com 2 mil gastos, gravar levou 18 ms em teste; com 20 mil, 136 ms.
- O site público lê e grava direto no Firebase e não acompanha o Postgres. Nesse modo, as respostas do bot levam ao painel.
