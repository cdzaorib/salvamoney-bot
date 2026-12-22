# Assistente financeiro no WhatsApp

## Fechamento da semana e quanto sobra até o salário

| Mensagem | O que acontece |
| --- | --- |
| `fechamento semanal` | Quanto está livre até o salário, o que vence até lá, os gastos da semana e as possíveis duplicatas |
| `ativar fechamento semanal` | Recebe a mensagem todo domingo às 20h. `configurar fechamento semanal sexta 19h` muda o dia e a hora |
| `quanto posso gastar?` | Só a parte do dinheiro livre |
| `posso gastar 300?` ou `posso comprar um tênis de 300?` | Diz se cabe, com as contas já separadas |
| `meu saldo é 1000` | Informa o saldo de hoje para quem não conectou o banco |

O valor livre parte do melhor dado disponível, nesta ordem:

1. **Saldo do banco** conectado, sem poupança e investimentos.
2. **Saldo informado**, válido por sete dias ou até o próximo salário. Os gastos anotados depois dele já são descontados.
3. **Renda cadastrada** menos o que foi gasto desde o último pagamento. É uma estimativa, e a mensagem diz isso.

Desse valor saem a fatura do cartão que vence antes do salário, as contas fixas que ainda não foram pagas, as parcelas, as cobranças de amigos aceitas e o que falta para a meta do mês. A compra no cartão conta na semana em que foi feita; no saldo, ela só pesa quando a fatura vence. Assim, compra e fatura não são descontadas duas vezes.

Com o banco conectado, o bot também avisa quando uma conta fixa venceu e o pagamento não apareceu, e espera o salário por até cinco dias se ele atrasar.

## Outros comandos

- `salário líquido 2026 3000 dependentes 0` estima a remuneração CLT mensal para um vínculo em 2026. A simulação mostra INSS e IRRF em separado, com as faixas da [Receita Federal](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/2026) e do [INSS](https://www.gov.br/inss/pt-br/direitos-e-deveres/inscricao-e-contribuicao/tabela-de-contribuicao-mensal/). A renda cadastrada permanece como foi informada.
- `recebo 3000 todo dia 5` cadastra a renda líquida. Em seguida, `simular economia gastos 2000` sugere guardar R$ 300, R$ 500 ou R$ 1.000 (30%, 50% e 100% da sobra). Informe os gastos já comprometidos, com contas e parcelas incluídas uma vez. Também dá para informar a renda na hora com `simular economia 3000 gastos 2000`.
- `definir faixas de economia 10 17 33` salva três percentuais da renda líquida por usuário. A simulação informa se cada faixa cabe e quanto falta para alcançá-la.
- `parcelei 100 compra em 3x` registra as parcelas em centavos, informa o último mês e confere o impacto sobre uma meta cadastrada. `minhas parcelas` mostra os lançamentos parcelados para o mês atual e os próximos cinco, incluindo parcelas registradas que já foram pagas.
- `simular compra 1200 em 6x gastos 1800 guardando 500 ou à vista 1100` compara o custo total e a folga mês a mês. Inclua gastos habituais sem as parcelas já cadastradas, que já entram na projeção. Sem `gastos`, o bot usa a média de dois ou três meses fechados com lançamentos. Sem `guardando`, usa a meta cadastrada em cada mês. Acrescente `mês que vem` após `6x` para deslocar a primeira parcela. O orçamento cadastrado vira um segundo limite da simulação.
- `acompanhar PETR4` salva um código e `minha lista de ações` abre a lista com a página oficial de empresas da B3. `parar de acompanhar PETR4` remove o código. A lista serve para consultar demonstrações e fatos relevantes.
- `gastos do banco` consulta a conexão cadastrada para aquele titular. [Configuração do Meu Pluggy](pluggy-preview.md).
- `prévia fatura` aceita um CSV UTF-8 anexado com essa legenda, quando o webhook da Evolution entrega o Base64, ou colado abaixo do comando. Use `data;descricao;valor` com compras positivas. A prévia exclui créditos, pagamentos, repetições e possíveis duplicatas por data e valor. Confira as linhas e use o código da resposta para confirmar. A prévia fica em memória por 15 minutos.
- `quanto posso gastar saldo 1000 extras 150 guardando 200` calcula a folga a partir do saldo informado hoje e do próximo dia de pagamento cadastrado. Considere em “extras” as contas que ainda não estão no SalvaMoney.

## Qwen por Ollama

Em uma instância Ollama acessível pelo backend, carregue `qwen3.5:9b`. Configure `OLLAMA_BASE_URL` com a raiz da API nativa, `OLLAMA_MODEL=qwen3.5:9b` e `FEATURE_CONVERSATIONAL_AI=true`. A configuração permite HTTP em loopback e na rede privada do Railway. Por HTTPS, use um endpoint autenticado e configure `OLLAMA_API_KEY` no bot para o proxy que valida essa chave.

Ao habilitar o Ollama, o usuário precisa aceitar a nova configuração de privacidade. A IA recebe perguntas filtradas e pode usar agregados do orçamento, do mês e das metas. A consulta bancária corre fora do modelo. O parser local e as respostas determinísticas continuam disponíveis se o modelo falhar. Áudio e imagem ainda usam a configuração de mídia da Groq.

## PostgreSQL no Railway

Use primeiro um ambiente de teste. A aplicação pode usar `STORAGE_BACKEND=postgres` e uma conexão por rede privada definida em `DATABASE_URL`. Em um ambiente com um serviço chamado `Postgres`, a referência é `${{Postgres.DATABASE_URL}}`. A compatibilidade usa uma linha JSONB com o formato existente e serializa as gravações. Isso facilita a transição de um bot pessoal sem alterar o formato dos gastos e das sessões.

`npm run migrate:postgres` conta as chaves de primeiro nível na origem. `npm run migrate:postgres -- --apply` copia para uma tabela exclusiva do bot, confere o conteúdo e preserva um destino que já tenha conteúdo diferente. Use credenciais do Firebase e do Postgres nas variáveis do ambiente de execução.

O site público atual usa o Firebase diretamente para ler e gravar. Migre primeiro o site para uma API autenticada do SalvaMoney e valide os dois clientes com dados de teste. No corte, pause os processos que gravam no Firebase, confira a cópia no Postgres, teste os fluxos e só então libere as gravações no Postgres. Guarde a origem como backup. Depois do primeiro lançamento em Postgres, qualquer retorno ao Firebase exige conciliar os lançamentos feitos no novo banco.
