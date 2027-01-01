# Aplicativo (Android, iPhone e navegador)

O aplicativo fica na pasta [`mobile/`](../mobile). É um código só, em TypeScript, feito com React
Native e Expo (SDK 58), que vira três coisas: aplicativo de Android, aplicativo de iPhone e site.

Ele usa **a mesma conta do WhatsApp**. Não tem banco de dados próprio e não faz conta com dinheiro:
todo número vem pronto do servidor, pela [API v1](api.md), que por sua vez chama os mesmos serviços
que atendem o WhatsApp. Por isso um gasto anotado em um lugar aparece no outro.

## Situação, em uma frase

Escrito, testado por testes automáticos e ensaiado **no navegador** contra o servidor de verdade.
**Nunca rodou em um celular nem em um emulador**, não foi publicado em loja nenhuma, e nenhuma build
de aplicativo foi gerada.

## O que o aplicativo faz hoje

| Tela | O que tem |
|---|---|
| **Entrar** | Gera um código, a pessoa manda o código para o SalvaMoney no próprio WhatsApp e responde *sim*. Não existe campo de telefone nem de senha. Botão para ver a demonstração |
| **Início** | Casos para conferir (por exemplo, um gasto que parece repetido), com botões para resolver e para desfazer. Quanto está livre até o próximo pagamento. Previsão até o pagamento, com a natureza de cada número (visto no banco, informado por você, calculado, estimativa). Gastos do mês por categoria. Lugares sem categoria, com escolha da categoria. Parcelas a vencer. Gastos que se repetem. Metas |
| **Gastos** | Lançamentos por mês (até 24 meses para trás), com o total que o servidor calculou. No navegador, baixa a planilha do mês em CSV |
| **Conversa** | Mensagens de texto com o mesmo assistente do WhatsApp. Ao abrir, mostra a **conversa recente** que o servidor guarda (o que foi dito no WhatsApp e no aplicativo), e a conversa continua dali. Se a rede cair, a mensagem fica marcada e *Tentar de novo* não anota o gasto duas vezes. Se o servidor avisar que a tentativa anterior não terminou, a mensagem continua como não enviada, com o pedido de conferir em Gastos antes de repetir |
| **Conta** | Nome, final do número do WhatsApp, plano e uso do mês (só quando os planos estão ligados), aparelhos conectados com opção de remover, acesso de outros programas (só quando essa opção está ligada no servidor), atividade da conta, tema claro ou escuro, sair |

Todas as telas têm estado de carregando, de vazio e de erro, tema claro e escuro, e funcionam em tela
de celular e em tela larga.

### A conversa entre o WhatsApp e o aplicativo

A conta é uma só, e a conversa também. O servidor guarda a conversa recente para o assistente ter
contexto (ver [arquitetura da conversa](arquitetura-conversa.md)), e o aplicativo passou a mostrá-la:

- **Ao abrir**, a tela Conversa mostra o que foi dito por último, no WhatsApp ou no aplicativo, e um
  aviso dizendo o que é aquilo e como apagar (*apagar memória*).
- **Ao escrever no aplicativo**, a conversa continua dali, e o assistente relê tudo quando a pessoa
  volta ao WhatsApp. Nada é enviado de um canal para o outro.
- **Ao voltar para o aplicativo** (depois de usar o WhatsApp, por exemplo), ele busca a conversa de
  novo. Se a pessoa não escreveu nada no aplicativo desde a última busca, a tela é atualizada na
  hora. Se escreveu e ficou menos de cinco minutos fora, a tela fica como está, para as respostas
  que ela acabou de receber não perderem o formato. Se ficou cinco minutos ou mais fora, a tela
  passa a mostrar a conversa do servidor, com os dois canais. Enquanto uma mensagem está sendo
  enviada ou espera nova tentativa, nada é trocado.
- **Ao apagar ou desligar a memória** (pelo aplicativo ou pelo WhatsApp), a conversa guardada sai da
  tela: na hora, se o pedido foi feito no aplicativo; na próxima volta ao aplicativo, se foi feito
  no WhatsApp.

Limites, para não prometer o que não existe:

- É a conversa **recente**, não o histórico: últimas 24 mensagens dos últimos 30 dias.
- É uma **cópia**: cada mensagem com até 2.000 caracteres, e com documentos, e-mails e números longos
  escondidos.
- Só existe para quem aceitou a IA e está com a memória ligada, e só quando o assistente está ligado
  no servidor. Fora disso, a tela diz que a conversa não fica guardada, e conversar funciona igual.
- A tela não diz em qual canal cada mensagem foi dita. O servidor já informa isso (`channel`).
- Com o aplicativo aberto na frente, o que for dito no WhatsApp só aparece quando a pessoa sair do
  aplicativo e voltar. **Isto é da tela, e não do servidor:** ele já avisa na hora o que mudou
  (`GET /sync`) e dá a cada mensagem um identificador que não muda, para a tela juntar as duas conversas sem repetir
  e sem os cinco minutos de espera. O que a tela precisa fazer está no
  [guia do painel](web-integration.md#12-manter-a-tela-atualizada).
- Se a pessoa escrever no aplicativo antes de a conversa recente chegar (rede lenta), ela não é
  mostrada naquela hora, para a mensagem não aparecer duas vezes. Aparece na volta seguinte.

### Acesso de outros programas

Aparece na tela Conta quando o servidor está com `FEATURE_PUBLIC_API=true`. É onde a pessoa cria uma
**chave de acesso** para outro programa (um assistente de IA, uma planilha) **ler** os dados dela:

- escolhe um nome, o que a chave pode ler e por quanto tempo vale (30 dias, 90 dias ou 1 ano);
- o segredo aparece **uma vez**, com o aviso para copiar e nunca colar em conversa, e-mail ou imagem
  da tela. Ele fica só na memória da tela: não vai para o cofre do aparelho nem para o armazenamento
  do navegador, e some com *Já guardei* ou ao recarregar;
- a lista mostra o que cada chave pode, até quando vale e o último uso;
- revogar pede confirmação e vale na hora;
- com cinco chaves valendo, o botão de criar dá lugar a um aviso.

O texto com o que cada chave pode ler vem do servidor, não do aplicativo. Não há botão de copiar: o
segredo é um texto selecionável (um botão exigiria mais uma biblioteca). Na demonstração o cartão
não aparece. O que a chave alcança e os contratos estão em [`api-publica.md`](api-publica.md).

### Demonstração

Quem ainda não tem conta pode ver as telas com dados **inventados**. Na demonstração:

- toda tela mostra o aviso "Demonstração: todos os números desta tela são inventados";
- todo nome de gasto, conta e meta termina com "(exemplo)";
- o aplicativo não faz nenhum pedido ao servidor;
- a conversa responde que é uma demonstração, em vez de fingir que anotou alguma coisa;
- nada que mudaria uma conta (resolver um caso, escolher categoria, exportar) está disponível.

## O que o aplicativo ainda não faz

O pedido original lista bem mais telas do que as que existem. O critério foi este: **só existe tela
para o que a API consegue responder de verdade.** Uma tela de cartões, de investimentos ou de agentes
desenhada agora mostraria dados inventados ou botões que não fazem nada, que é exatamente o que o
pedido proíbe. Cada item abaixo precisa primeiro de uma rota nova na API (a regra de negócio já existe
no servidor, atendendo o WhatsApp) e depois da tela.

| Pedido | Situação | Como fazer hoje |
|---|---|---|
| Saldo bancário e saldo informado lado a lado | Não feito. A previsão já diz a natureza de cada número | Pela conversa |
| Receitas, evolução do patrimônio, alertas | Não feito | Pela conversa |
| Contas e bancos (conectar, revogar) | Não feito | Pelo WhatsApp |
| Cartões e faturas | Não feito | Pela conversa |
| Parcelas | Só leitura, no Início | Pela conversa |
| Despesas recorrentes | Só leitura, no Início | Pela conversa |
| Metas | Só leitura, no Início | Pela conversa |
| Simulador, investimentos | Não feito | Pela conversa |
| Agentes e notificações | Não feito. Não há notificação no celular (push) | Avisos pelo WhatsApp |
| Finanças compartilhadas (amigos, divisões) | Sem tela. As rotas existem: [`web-integration.md`](web-integration.md) | Pela conversa |
| Privacidade e memória (ver, corrigir, apagar) | Não feito | Pela conversa |
| Assinatura | Só mostra o plano e o uso. Não há botão de compra, porque não existe cobrança | Não se aplica |
| Editar ou apagar um lançamento na lista | Não feito | Pela conversa (*apagar último*, por exemplo) |
| Áudio, foto e documento na conversa | Não feito. Só texto | Pelo WhatsApp |
| Histórico completo da conversa | Parcial. O aplicativo mostra a conversa **recente** guardada pelo servidor (últimas 24 mensagens, 30 dias, cópia resumida). Não há histórico completo, busca nem conversa antiga | Não se aplica: o servidor não guarda mais do que isso, de propósito |
| Resposta aparecendo aos poucos (streaming) | Não feito | Não se aplica |
| Gráficos e simulações dentro da conversa | Não feito. O Início tem barras por categoria | Não se aplica |
| Abrir o lançamento citado pelo assistente | Não feito | Não se aplica |
| Planilha no celular | Não feito. Só no navegador | Abrir o site no celular |
| Criar conta sem WhatsApp | Não feito. Precisaria de e-mail ou SMS, ou seja, de um serviço contratado | Criar a conta pelo WhatsApp |

## Como a pessoa entra

1. O aplicativo pede um código ao servidor e mostra na tela (vale alguns minutos).
2. A pessoa manda esse código para o SalvaMoney no WhatsApp dela.
3. O WhatsApp pergunta se foi ela que abriu o aplicativo, dizendo o nome do aparelho.
4. Se ela responde *sim*, o aplicativo entra sozinho. Se responde *não*, ou se o código vence, ninguém
   entra.

O telefone nunca é digitado no aplicativo. A prova de que a conta é da pessoa é a mensagem saída do
WhatsApp dela. Pelo WhatsApp também dá para ver e desligar os aparelhos: *meus aparelhos*,
*desconectar aparelho 1*, *desconectar todos os aparelhos*.

## Rodar no computador

Precisa de Node 22.13 ou mais novo. É uma exigência do Expo 58: o servidor roda com Node 20, o
aplicativo não.

```bash
cd mobile
```

```bash
npm ci
```

```bash
cp .env.example .env
```

No `.env`, preencha `EXPO_PUBLIC_API_URL` com o endereço do servidor. Depois:

| Para | Comando | Observação |
|---|---|---|
| Abrir no navegador | `npx expo start --web` | Foi assim que o aplicativo foi ensaiado |
| Abrir no celular | `npx expo start --go` | Lê o QR code com o aplicativo Expo Go. **Não testado** |
| Conferir os tipos | `npm run typecheck` | |
| Rodar os testes | `npm test` | |

O servidor precisa estar com a API ligada:

| Variável do servidor | Para quê |
|---|---|
| `FEATURE_APP_API=true` | Liga a API v1. Vem desligada |
| `API_ALLOWED_ORIGINS` | Só para o site: o endereço dele (por exemplo `https://app.seudominio.com.br`). Aplicativo de celular não precisa |
| `APP_WEB_URL` | Só para o site: o mesmo endereço, com https. É o que o bot manda com o PIN |
| `BOT_WHATSAPP_NUMBER` | O número do bot, para o botão "Abrir o WhatsApp com o código". Sem ele o botão não aparece e a pessoa copia o código |

### O endereço do servidor

`EXPO_PUBLIC_API_URL` é lido na hora de montar o aplicativo e fica gravado dentro dele.

- Tem de começar com `https://`.
- `http://` só é aceito para o próprio computador (`localhost`, `127.0.0.1`) e, em modo de
  desenvolvimento, para endereços da rede de casa. Em uma versão publicada, `http://` é recusado.
- Vazio ou inválido: o aplicativo não tenta falar com servidor nenhum e oferece só a demonstração.
- **Não é segredo.** Tudo o que começa com `EXPO_PUBLIC_` pode ser lido por qualquer pessoa que tenha
  o aplicativo. Nenhuma chave, senha ou token pode ir ali. O aplicativo não tem nenhum.

## Versão para navegador

```bash
npm run export:web
```

Gera a pasta `mobile/dist/` (cerca de 1,4 MB) com arquivos prontos, que qualquer hospedagem de site
estático serve. Três cuidados:

1. **Toda rota devolve o `index.html`.** É um aplicativo de página única: `/gastos` e `/conta` não
   são arquivos.
2. **O endereço do site entra em `API_ALLOWED_ORIGINS` no servidor.** Sem isso o navegador bloqueia as
   respostas.
3. **Cabeçalhos de segurança.** O ensaio rodou com os cabeçalhos abaixo e nada foi bloqueado. Troque o
   endereço em `connect-src` pelo do seu servidor.

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src https://ENDERECO-DO-SERVIDOR; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

Nenhuma hospedagem foi escolhida nem contratada.

## Aplicativo de celular: o que está preparado e o que falta

Preparado e conferido sem gerar build:

- O pacote de código do Android e o do iPhone montam sem erro.
- Os projetos nativos de Android e de iPhone são gerados sem erro a partir da configuração
  (`npx expo prebuild`, em uma cópia descartável).
- [`mobile/eas.json`](../mobile/eas.json) tem três perfis de build, validados com o leitor oficial da
  ferramenta de builds do Expo:

| Perfil | Para quê |
|---|---|
| `development` | Build de desenvolvimento: instala no celular e carrega o código do computador |
| `preview` | Aplicativo instalável sem loja (no Android, um arquivo APK), para testar com poucas pessoas |
| `production` | O que vai para as lojas. O número da versão sobe sozinho |

**Nenhuma build foi gerada**, porque isso exige uma conta no Expo e, para iPhone, uma conta paga na
Apple. O que falta, na ordem:

1. **Testar em um celular de verdade.** É o passo mais importante e ainda não aconteceu.
2. **Ícone e tela de abertura.** O projeto está sem imagens próprias: o ícone seria o genérico do
   Expo e a abertura é uma tela verde lisa.
3. **Identificadores do aplicativo** (`android.package` e `ios.bundleIdentifier` em
   [`mobile/app.json`](../mobile/app.json)), no formato `br.com.suaempresa.salvamoney`. Depois de
   publicado, **não dá para trocar**. Por isso ficaram em branco.
4. **Conta no Expo** e os comandos abaixo. O plano gratuito tem limite de builds por mês (não
   conferido).
5. **Endereço do servidor em cada perfil.** Defina `EXPO_PUBLIC_API_URL` nas variáveis do projeto no
   Expo ou no campo `env` do perfil. Sem ele a build abre só com a demonstração.

```bash
npm install --global eas-cli
```

```bash
eas login
```

```bash
eas init
```

```bash
eas build --profile preview --platform android
```

### Publicação nas lojas (futuro, só com a sua autorização)

| Passo | Android | iPhone |
|---|---|---|
| Conta de desenvolvedor | Google Play Console, taxa única de cadastro | Apple Developer Program, anuidade |
| Gerar | `eas build --profile production --platform android` | `eas build --profile production --platform ios` |
| Enviar | `eas submit --platform android` | `eas submit --platform ios` |
| Antes de enviar | Política de privacidade em endereço público, formulário de segurança dos dados, classificação etária, capturas de tela | Política de privacidade, rótulos de privacidade, capturas de tela, conta de teste para a revisão |
| Revisão | Feita pela loja. Aplicativos de finanças costumam passar por exigências extras | Idem |

Valores das taxas não foram conferidos agora. Nada disso foi contratado.

## Segurança

| Assunto | Como está |
|---|---|
| Chave da sessão no celular | No cofre do sistema (Keychain no iPhone, Keystore no Android), pelo `expo-secure-store` |
| Chave da sessão no navegador | No `sessionStorage`: vale só para aquela aba e some ao fechá-la. Não há cookie. Um script malicioso dentro da página conseguiria lê-la, por isso o site não carrega script de terceiros e deve ser servido com os cabeçalhos acima |
| Sessão encerrada | Se o servidor recusa a chave, o aplicativo apaga a chave guardada e volta para a entrada. *Sair* avisa o servidor e apaga a chave mesmo sem rede |
| Endereço do servidor | Só `https://` em versão publicada (ver acima). O iPhone e o Android também recusam `http://` por conta própria em builds de loja |
| Textos de erro | Vêm de uma tabela fixa dentro do aplicativo. O texto de erro devolvido pelo servidor nunca é mostrado |
| Link do WhatsApp | Só vira botão se começar com `https://wa.me/` |
| Dinheiro | Sempre em centavos inteiros, vindos do servidor. O aplicativo formata, mas não soma nem estima |
| Conversa | Uma mensagem por vez. A nova tentativa reusa o mesmo identificador, e o servidor não processa duas vezes |
| Conversa recente | Vem do servidor, só a da conta da sessão, já com documentos, e-mails e números longos escondidos. Fica só na tela: sai ao trocar de conta, ao sair e na demonstração. Mensagem antiga não tem *Tentar de novo* (reenviar repetiria o gasto) |
| Ações do Início | Uma por vez. A tela mostra o painel que o servidor devolveu depois da ação |
| Permissões no Android | Só internet e vibração. Leitura e gravação de arquivos e "sobrepor outros aplicativos" foram retiradas |
| Cópia de segurança do Android | Desligada (`allowBackup: false`): nada do aplicativo vai para a nuvem do aparelho |
| Segredos | Nenhum no aplicativo. Chaves de banco, de IA e do WhatsApp ficam só no servidor |
| Demonstração | Não fala com servidor nenhum |
| Chave de acesso de outro programa | O segredo é conferido pelo formato antes de ser mostrado, aparece uma vez e não é guardado em lugar nenhum do aparelho |

Limites conhecidos:

- A conversa não é guardada no aparelho, mas fica na memória enquanto o aplicativo está aberto. A
  conversa recente que aparece ao abrir vem do servidor, a cada vez, e também não é gravada no aparelho.
- Não há bloqueio por biometria nem por senha do aparelho para abrir o aplicativo.
- Não há fixação de certificado (certificate pinning).
- A retirada da permissão "sobrepor outros aplicativos" foi conferida no projeto gerado, não em uma
  build instalada.

Isto são controles técnicos. Não é garantia de ausência de falhas nem de conformidade com a LGPD.

## Onde fica cada coisa

| Pasta ou arquivo | Conteúdo |
|---|---|
| `mobile/src/app/` | As telas com endereço: Início, Gastos, Conversa, Conta, e a moldura que decide entre entrada e abas |
| `mobile/src/screens/login.tsx` | A entrada por código |
| `mobile/src/components/` | Peças de tela reaproveitadas, as abas e o cartão de chaves de acesso |
| `mobile/src/lib/api.ts` | O único lugar que fala com o servidor |
| `mobile/src/lib/types.ts` | O formato dos dados da API e a interface que o cliente de verdade e a demonstração cumprem |
| `mobile/src/lib/demo.ts` | Os dados inventados da demonstração |
| `mobile/src/lib/session.tsx` | Estado de quem está conectado e guarda da chave |
| `mobile/src/lib/storage.ts` e `storage.web.ts` | Onde a chave é guardada, no celular e no navegador |
| `mobile/src/lib/config.ts` | A regra do endereço do servidor |
| `mobile/src/lib/format.ts` | Formatação de dinheiro e datas |
| `mobile/__tests__/` | Testes |

## Testes feitos

| O quê | Resultado |
|---|---|
| Tipos (`npm run typecheck`) | Sem erros |
| Testes automáticos (`npm test`) | 110 de 110. Rodam também no GitHub a cada envio |
| Quebras propositais | 37 defeitos introduzidos de propósito, um por vez (dinheiro somado na tela, chave não apagada, endereço sem criptografia aceito, ação enviada duas vezes, aviso de demonstração sumindo, chave de acesso revogada no primeiro toque, segredo que não some e outros). Os testes pegaram os 37 |
| Quebras propositais da conversa recente | 45 defeitos, um por vez, no servidor e no aplicativo (conversa de outra conta, conversa de quem não aceitou a IA, mensagem repetida na tela, mensagem antiga reenviada, conversa de uma sessão aparecendo na seguinte, conversa apagada que continua na tela e outros). Os testes pegaram os 45 |
| Ensaio da conversa entre os canais no navegador | 21 de 21 verificações, com o servidor de verdade (PostgreSQL local), um WhatsApp de mentira e um **modelo de IA de mentira**, local, que responde sempre a mesma frase. Cobre: aceitar a IA, conversar no WhatsApp, ver a conversa no aplicativo com e-mail e documento escondidos, continuar no aplicativo, o modelo reler no WhatsApp o que foi dito no aplicativo, as voltas ao aplicativo (rápida e depois de seis minutos), memória desligada, religada e apagada, e o total do mês igual nos dois canais. Nenhum modelo de verdade foi chamado |
| Ensaio do cartão de chaves no navegador | 19 de 19 verificações, com o servidor de verdade: criar pela tela, ler com a chave pela API e pelo servidor MCP, ver o uso na atividade, revogar e conferir que a chave parou de funcionar |
| Ensaio no navegador | 45 de 45 verificações, com o servidor de verdade em modo de produção, PostgreSQL local e um WhatsApp de mentira. Cobre demonstração, entrada pelo WhatsApp, recusa, conversa, falha de rede e nova tentativa, gasto do WhatsApp aparecendo no aplicativo e o contrário, categoria escolhida no aplicativo valendo no WhatsApp, resolver e desfazer um caso, planilha, aparelhos, tema, sair e desconexão pelo WhatsApp |
| Site | Montado e servido com os cabeçalhos de segurança, sem nenhum bloqueio |
| Pacotes de Android e iPhone | Montam sem erro |
| Projetos nativos | Gerados sem erro. Permissões, cópia de segurança e nome conferidos no resultado |
| Configuração de builds | Validada com o leitor oficial |

O ensaio no navegador e as quebras propositais foram rodados à mão, por roteiros que não fazem parte
do repositório. Os testes automáticos fazem.

**Não foi testado:** celular ou emulador, Expo Go, build instalada, leitor de tela, o site em
produção, o servidor do Railway, e qualquer conversa com IA de verdade.

## Avisos de dependências

O `npm audit` aponta 24 avisos, nenhum crítico:

- **20 moderados** em duas bibliotecas de procura de arquivos (`glob`, `minimatch`) usadas pelas
  ferramentas de montagem do Expo. Elas rodam no computador de quem monta o aplicativo, não no
  celular da pessoa. O único conserto oferecido é voltar seis versões do Expo, o que quebraria o
  projeto. Não aplicado.
- **4 altos** em uma biblioteca de leitura de HTML (`parse5`) usada só pelas ferramentas de teste. Não
  vai para o aplicativo. O conserto automático não mudou nada. Fica para a próxima atualização do Expo.

## Custos

O aplicativo não cria gasto novo. A conversa usa a mesma IA do WhatsApp, com os mesmos tetos. Custos
que só aparecem depois de uma decisão sua: hospedagem do site (existem opções gratuitas), builds no
Expo além do limite gratuito, e as taxas das lojas.
