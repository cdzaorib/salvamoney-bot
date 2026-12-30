# Planos, limites de uso e métricas

Esta parte prepara o SalvaMoney para ser vendido, **sem cobrar ninguém**. Há um catálogo de planos,
limites que o servidor aplica de verdade, uma contagem de uso por conta e números agregados para
quem opera o produto.

O que **não** existe: pagamento, cobrança, assinatura, nota fiscal. Os preços são referência para
testar a ideia. Um plano só muda quando o operador pede.

**Os planos vêm desligados.** Enquanto `PLANS_ENABLED` não for `true`, nada muda para ninguém.

## O catálogo

São hipóteses de produto, reunidas em um arquivo só ([`src/platform/plans.js`](../src/platform/plans.js))
para serem testadas e trocadas.

| Plano | Preço de referência | Bancos conectados | Exportações em planilha por mês | IA: chamadas por dia | IA: teto de custo por mês |
|---|---|---|---|---|---|
| Grátis | R$ 0 | 0 | 2 | 40 | R$ 1 |
| Plus | R$ 19,90 | 0 | 30 | 300 | R$ 6 |
| Premium | R$ 39,90 | 1 | 100 | 600 | R$ 12 |

Regra do catálogo: **só entra um limite que o servidor aplica**. Prometer na tabela o que o código
não cumpre seria vender o que não existe. Por isso a tabela é curta.

### O que nenhum plano limita

Anotar gastos, comandos, resumos, relatórios, alertas, importação de fatura e de extrato, divisão
com amigos, metas, painel. E, por princípio, o que é direito de quem é dono dos dados: a cópia
completa (*exportar meus dados*), apagar a conta, desligar a IA e apagar a memória.

### Como cada limite funciona

| Limite | O que acontece no limite | Onde |
|---|---|---|
| **IA** (chamadas e tokens por dia, custo por mês) | A conversa livre para e a pessoa recebe um aviso claro. Os comandos continuam funcionando. O modelo não é chamado | `src/ai/usage-limits.js` |
| **Bancos** | Vale para conexões **novas**. As que já existem continuam sendo lidas e podem ser renovadas ou desconectadas. O limite é conferido de novo na hora de registrar a conexão | `src/bot/bank-link-service.js` |
| **Exportações em planilha** | A rota responde `403 plan_limit`, com o limite e o que foi usado. A contagem é atômica: dois pedidos ao mesmo tempo não passam do limite. Zera a cada mês | `src/platform/entitlements.js` |

Uma conta sem plano atribuído usa o plano padrão (`PLANS_DEFAULT`). Um plano gravado que saiu do
catálogo também vale como o padrão, nunca como plano sem limite.

### Ajustar preços e limites

Pela variável `PLANS_JSON`, sem mexer no código. Só muda o que for citado:

```
PLANS_JSON={"plus":{"precoCentavos":2490,"limites":{"exportacoesPorMes":50,"ia":{"dailyCalls":400}}}}
```

Nome de plano ou de campo desconhecido, número negativo ou quebrado: o servidor **não sobe** e diz o
porquê. Um erro de digitação não vira plano sem limite.

## Como ligar sem tirar nada de quem já usa

1. Defina `ADMIN_TOKEN` com pelo menos 32 caracteres. Para gerar:

   ```bash
   openssl rand -hex 32
   ```

2. Abra `/admin` no endereço do servidor, entre com essa senha e atribua os planos de quem já usa.
   Dá para atribuir com os planos ainda desligados; eles só passam a valer quando forem ligados.
3. Ligue com o padrão mais alto, para ninguém perder nada no primeiro dia:

   ```
   PLANS_ENABLED=true
   PLANS_DEFAULT=premium
   ```

4. Quando estiver seguro, baixe `PLANS_DEFAULT` para `gratis`.

Atenção a dois pontos:

- Com `PLANS_DEFAULT=gratis`, **você também cai no Grátis** enquanto não atribuir um plano à sua
  própria conta, e o Grátis não conecta banco.
- O teto de IA **do sistema inteiro** (`AI_MONTHLY_BUDGET_BRL`, R$ 60 por padrão) continua valendo
  por cima dos planos. Com muitas contas, ele acaba antes dos tetos individuais e a conversa livre
  para para todo mundo até o mês seguinte. Ao vender planos, esse teto precisa ser revisto.

## O operador

### A tela

`/admin` existe só quando `ADMIN_TOKEN` está configurado. Mostra:

- contas ativas, contas novas, mensagens, respostas da IA, importações e exportações, no total e por dia;
- o gasto estimado de IA do sistema no mês contra o teto;
- o catálogo e quantas contas têm cada plano atribuído;
- um formulário para trocar o plano de uma conta pelo número de WhatsApp.

A página não traz dado nenhum sem a senha. A senha fica só na memória da aba: ao recarregar, é
pedida de novo. Foi aberta em um navegador de verdade, nos temas claro e escuro e em largura de
celular, com o servidor rodando localmente.

### As rotas

Todas pedem `Authorization: Bearer <ADMIN_TOKEN>`.

| Rota | O que faz |
|---|---|
| `GET /api/admin/metrics?days=30` | Contagens por dia (1 a 90 dias), gasto de IA do sistema e planos |
| `GET /api/admin/plans` | Catálogo, plano padrão e quantas contas têm cada plano atribuído |
| `PUT /api/admin/accounts/plan` | Troca o plano de uma conta. Corpo: `{"phone":"5511999998888","plan":"plus"}` |

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" "https://SEU-SERVIDOR/api/admin/metrics?days=30"
```

### O que o operador não alcança

Nenhuma rota lista contas, gastos, saldos, conversas ou memórias. Não há rota que leia o plano de
uma conta pelo número. A troca de plano devolve só o plano, e fica registrada na **atividade da
própria conta** (`plano_alterado`, canal `operador`), onde a pessoa pode ver.

Limites desta versão:

- Uma senha só para todos os operadores. Não há registro de qual pessoa fez a troca.
- A troca de plano não avisa a pessoa pelo WhatsApp. Aparece na atividade da conta.
- O limite de tentativas de senha fica na memória do servidor: vale para um servidor só e zera ao
  reiniciar.
- A troca de plano confirma que o número tem conta. Quem tem a senha do operador consegue descobrir
  se um número é cliente.

## As métricas

Só **contagens**. Não entra valor de gasto, descrição, nome, telefone nem o código da conta.

| Contagem | Quando sobe |
|---|---|
| Contas ativas | Uma vez por dia por conta que mandou mensagem (WhatsApp ou aplicativo) |
| Contas novas | Conta criada |
| Mensagens | Mensagem processada |
| Respostas da IA | Resposta escrita pelo modelo (aviso de limite não conta) |
| Importações | Fatura ou extrato confirmado |
| Exportações | Planilha entregue pela API |

Para não contar a mesma conta duas vezes no dia, guarda-se um **resumo irreversível** dela, feito
com um segredo do servidor. Quem só tem o banco de dados não consegue refazer a conta a partir dele.

As contagens ficam na memória e vão para o banco uma vez por minuto: se o servidor cair, perde-se
até um minuto de contagem. Ficam guardadas por 90 dias.

## O que falta para cobrar de verdade

Nada disto foi feito, e nada será feito sem autorização:

1. **Escolher e contratar um meio de pagamento.** A integração entra em um ponto só: o retorno do
   pagamento chama a mesma troca de plano que o operador usa hoje.
2. **Nota fiscal**, política de cancelamento e de reembolso.
3. **Termos de uso e política de privacidade** escritos por quem responde por eles.
4. **Tela de assinatura** no aplicativo. As lojas de aplicativos costumam exigir o sistema de
   pagamento delas para assinatura digital vendida dentro do aplicativo, com taxa própria. Conferir
   a regra atual antes de desenhar a tela.
5. **Aviso de preço e de limite** na conversa. Hoje o bot não oferece plano pago a ninguém: oferecer
   o que não dá para comprar seria enganar.

## A conta de cada plano

Estimativas, não medições. Não incluem imposto, taxa do meio de pagamento, servidor nem o que a
Meta cobra pela API oficial do WhatsApp.

| Plano | Receita | Custo máximo de IA | Custo de banco | Sobra no pior caso |
|---|---|---|---|---|
| Grátis | R$ 0 | R$ 1 | 0 | −R$ 1 por conta ativa |
| Plus | R$ 19,90 | R$ 6 | 0 | R$ 13,90 |
| Premium | R$ 39,90 | R$ 12 | cerca de R$ 20 por conexão (referência do Banco MCP: R$ 199,90 por dez) | cerca de R$ 7,90 |

O que essa conta mostra:

- **O Premium a R$ 39,90 com um banco incluído fica apertado.** Se a pessoa usar a IA até o teto, a
  sobra antes de imposto e taxas é de cerca de R$ 8. Alternativas: subir o preço, baixar o teto de
  IA do Premium, ou vender a conexão com banco como adicional. É decisão de produto; o catálogo
  aceita qualquer uma das três por configuração.
- **O Grátis custa dinheiro.** Mil contas grátis usando a IA até o teto custariam R$ 1.000 por mês.
  O teto do sistema (`AI_MONTHLY_BUDGET_BRL`) é o que impede esse cenário hoje.
- O custo real de IA depende do modelo escolhido e só será conhecido depois de uma avaliação com um
  provedor de verdade. Ver [`provedores-de-ia.md`](provedores-de-ia.md).

## Variáveis

| Variável | Padrão | Para quê |
|---|---|---|
| `PLANS_ENABLED` | desligado | `true` liga os limites por plano. Em qualquer ambiente, só liga com `true` |
| `PLANS_DEFAULT` | `gratis` | Plano de quem não tem um atribuído |
| `PLANS_JSON` | vazio | Ajustes de preço e limites |
| `ADMIN_TOKEN` | vazio | Senha do operador, com 32 caracteres ou mais. Vazia, a tela e as rotas não existem |

## Testes

[`test/plans.test.js`](../test/plans.test.js) cobre: catálogo e validação, planos desligados, plano
padrão, cota com pedidos simultâneos e virada de mês, limite de bancos (inclusive plano que cai com
banco já conectado), teto de IA por plano, métricas sem dado pessoal, rotas e tela do operador, e a
limpeza ao excluir a conta.
