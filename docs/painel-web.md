# SalvaMoney Web — evolução do painel

O app web roda na mesma origem do bot, em `/painel`. O acesso continua sendo
o link pessoal emitido com o comando **painel** no WhatsApp (2 horas, revogável).
A operação de revisão/categorização usa a mesma fila e serviços do bot.

## O que mudou

- Layout mobile-first, tema preto e verde, navegação, cartões de indicadores,
  estados de erro/sem dados, animações com respeito a reduced motion.
- Gastos por categoria e lançamentos do mês (até 500, com filtros e paginação).
  Pendentes são separados de pagos; o total do painel mantém o cálculo existente.
- Parcelas, metas, recorrências e revisão, com confirmação e desfazer do backend.
- Simulador à vista/parcelado em centavos, sem alterar registros ou fingir
  que o saldo projetado é definitivo; não representa o vencimento real da fatura.
- Cinco agentes sob demanda (orçamento, parcelas, metas, recorrências e revisão).
- Manifest e ícones para adicionar à tela inicial. Não há armazenamento offline
  de dados financeiros nem service worker nesta fase.

## Como testar

1. Configure o backend da mesma forma que já está no ar; habilite a feature
   `webPanel` e o endereço público HTTPS do Railway (ou PANEL_URL).
2. Envie `painel` no WhatsApp da sua conta de teste. Abra o link recebido.
3. Confira os valores comparando com o bot e alterne as seções pelo menu.
4. Teste a categorização/revisão, atualização, sair e expiração.
5. Na aba Agentes, use **Analisar agora**. Se a IA conversacional estiver
   configurada e houver consentimento vigente, o gateway existente pode
   redigir a orientação. Caso não, a lógica local produz os fatos e a
   orientação, identificada como análise local. Não há chamadas pagas
   automáticas nem ação financeira executada pelos agentes.
6. Para testar a interface local com dados sintéticos (nenhuma credencial):
   `node --test test/panel-agents.test.js`, `npm run check`, `npm test`.
   Para o smoke test real de navegador, instale Playwright e Chromium e execute
   `node scripts/check-panel-browser.js` (ver instruções no script).
7. No Safari iOS, use adicionar à tela de início; a instalação abre a rota
   neutra e solicita um link novo quando não há sessão. Autenticação permanente
   ainda depende da fase de identidade compartilhada.

## Contrato para Fable / backend

**Esta branch não troca Evolution, Pluggy nem o fluxo do WhatsApp.** Esses
provedores continuam disponíveis enquanto o bot evolui. Não use o site
estático antigo como fonte de autenticação ou banco direto; reutilize o
painel protegido e a sessão do backend.

- `GET /api/painel` — snapshot da conta autenticada por Bearer do painel;
  inclui `transacoes: { itens: [{data,nome,categoria,cents,status}], total }`.
- `POST /api/painel` — ações de revisão/categoria/desfazer já existentes.
- `POST /api/painel/agentes` — body `{ agente: 'orcamento' | 'parcelas' |
  'metas' | 'recorrencias' | 'revisao' }`, retorna título, fatos estruturados,
  análise, modo local/ia e data. A sessão vem exclusivamente do token.
  O servidor passa ao gateway somente agregados sem nomes, identificadores,
  descrições, extratos ou campos livres. O gateway preserva orçamento e
  consentimento atual. As análises são sob demanda, não agendadas.
- `DELETE /api/painel` — revoga acesso.

Ao implementar chat e ações web, exponha um endpoint autenticado por usuário
independente do telefone informado pelo cliente, com idempotência, fila de
domínio, autorização por recurso, consentimento, streaming opcional e
confirmação de ações sensíveis. Use a mesma lógica financeira do WhatsApp;
não chame o processador de mensagens recebendo um número arbitrário do front.
O chat persistente omnichannel, agente programável com scheduler, edição
individual de transações e login independente são as próximas etapas,
dependentes desse contrato seguro. Não apresente botões que finjam esses fluxos.

## Migração de fornecedores e IA

- Meta: https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/
- Banco MCP REST multiusuário: https://mcp.ai/openfinance/guides/mcp-no-seu-produto
- DeepSeek: https://api-docs.deepseek.com/quick_start/pricing/

O novo painel usa o gateway existente, sem chave no navegador. Fable pode
alterar a seleção de modelo sem duplicar o consumo no frontend. Não ative
produção, pagamento, autorização bancária de terceiros ou migração de
provedores sem teste e aprovação. Antes de migrar para DeepSeek, verificar
configuração de modelo, tabela de custo, consentimento, privacidade,
qualidade PT-BR e orçamento.

### Interface de chat preparada para o Fable

O menu Assistente aparece somente se GET /api/painel devolver
`capacidades.chat: true`, o que a rota deriva da presença de `panel.chat`.
O frontend e a fronteira autenticada estão preparados. Falta o Fable fornecer
`panel.chat(session, phone, { mensagem, id }) -> { resposta: string }` no
objeto `botService.panel`. O handler deve vincular as operações à identidade
já validada em session, usar o UUID recebido apenas como chave idempotente
por conta e jamais confiar em telefone/tag vindo do cliente. Revalide a
sessão e o proprietário no limite de cada operação. Não exponha o método
até que o ciclo de confirmação e a continuidade com o WhatsApp estejam
testados. A interface não persiste histórico por conta própria.
