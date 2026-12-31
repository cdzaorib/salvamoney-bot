# Banco de dados (PostgreSQL)

Este documento explica como os dados ficam guardados no PostgreSQL, como mudar a estrutura do banco
com segurança e como passar do formato antigo (tudo em uma linha) para o novo (uma linha por conta).

Quase nada aqui roda sozinho. Toda mudança no banco de produção é um comando dado por quem opera, e cada
comando tem um modo de ensaio que confere tudo e não altera nada. A exceção é a cópia de segurança feita
antes de cada versão nova, logo abaixo.

## Cópia de segurança antes de cada versão

O comando que o Railway roda antes de trocar a versão (`npm run migrate:postgres -- --apply`) copia todos os
dados para a tabela `sm_deploy_backups`, no mesmo banco, e confere se a cópia ficou igual. Se a cópia falhar, a
versão nova não entra. Cada cópia é apagada sozinha depois de 7 dias, quando o bot sobe e uma vez por dia.

```bash
npm run db:backup
```

Mostra as cópias que existem. Para voltar os dados de uma delas, primeiro o ensaio, depois de verdade:

```bash
npm run db:backup -- restaurar 3
npm run db:backup -- restaurar 3 --aplicar
```

O que estava no banco vira outra cópia antes da troca, então dá para desfazer. Depois, reinicie o bot.

Limites: a cópia fica no mesmo disco, então não protege contra a perda dele. O que foi gravado depois da cópia se
perde ao restaurar. E quem apagar os próprios dados ainda aparece nas cópias até elas vencerem: depois de
restaurar uma, apague de novo as contas que pediram a exclusão nesse intervalo.

## Os dois formatos

O bot enxerga o banco como uma árvore de caminhos (`users/5511…`, `grupos/SALVAMONEY/usuarios/123456/gastos/…`).
Essa árvore pode ficar guardada de dois jeitos:

| | Linha única (`salvamoney_rtdb`) | Documentos (`sm_documents`) |
|---|---|---|
| O que é | O banco inteiro em um JSON só | Uma linha por conta, por sessão, por vínculo |
| Gravar um gasto | Trava e reescreve o banco inteiro | Trava e reescreve só o documento daquela conta |
| Duas pessoas gravando ao mesmo tempo | Uma espera a outra | Não se esperam |
| Ler um dado de uma conta | O PostgreSQL abre o JSON inteiro | Abre só o documento da conta |
| Quando faz sentido | Poucas contas | A partir de algumas centenas de contas, ou quando as respostas começarem a demorar |

Com poucas contas a diferença não aparece. Ela cresce junto com o banco: na linha única, cada mensagem
recebida reescreve todos os dados de todo mundo.

O formato de documentos é uma **camada de compatibilidade**: o código do bot não mudou, só o lugar
onde a árvore fica guardada. As tabelas relacionais por assunto (contas, transações em centavos) são
a etapa seguinte e estão descritas no fim deste documento.

### Como a árvore vira linhas

- `grupos/{grupo}/usuarios/{conta}` → uma linha por conta, com a coluna `owner` preenchida.
- `grupos/{grupo}/{outra chave}` → uma linha por chave.
- `plataforma/{coleção}/{id}` → uma linha por sessão de aparelho, pareamento, código.
- qualquer outra coleção, `{coleção}/{id}` → uma linha por item (`users/{telefone}`, `bot_sessions/{telefone}`, `shareTags/{código}`…).

Três regras valem sempre e são conferidas nos testes: nenhuma linha fica dentro de outra; um objeto
acima do nível dos documentos não vira linha (ele é a soma das linhas de baixo); um valor simples ou
uma lista acima desse nível fica em uma linha própria.

## Quem decide o formato

O próprio banco, na tabela `sm_storage_state`. **Não existe variável de ambiente para isso**, de
propósito: uma variável errada faria o bot subir lendo um lugar vazio ou desatualizado.

Há também uma trava dentro do banco: quem tentar gravar no formato que não vale mais recebe um erro
(código `SM001`) em vez de gravar em um lugar que ninguém lê. Quando o bot recebe esse erro, ele
troca de formato sozinho e refaz a gravação. Isso foi testado com o bot no ar durante a troca.

## Migrações

Mudanças na estrutura do banco são arquivos SQL numerados na pasta `migrations/`. Cada um roda uma
vez, em uma transação: se falhar no meio, é desfeito por inteiro.

```bash
npm run db:migrate
```

Mostra o que já rodou e o que falta. Não altera nada.

```bash
npm run db:migrate -- --aplicar
```

Roda o que falta.

Regras que o próprio programa impõe:

- Só andam para a frente. Voltar atrás é outra migração, escrita e revisada como as demais.
- Um arquivo já aplicado não pode ser editado nem apagado: o programa compara o conteúdo e para.
- Uma migração que apaga dados ou estrutura (`DROP`, `TRUNCATE`, `DELETE FROM`) só roda se o arquivo
  tiver a marca `-- destrutiva: autorizada` **e** a chamada tiver `--permitir-destrutiva`. Nenhuma das
  migrações atuais apaga nada.
- Dois processos subindo juntos não aplicam a mesma migração duas vezes.

As migrações atuais:

| Arquivo | O que faz |
|---|---|
| `0001_base.sql` | Cria a tabela da linha única, se ainda não existir. Em produção ela já existe e não é tocada. |
| `0002_documentos.sql` | Cria as tabelas do formato de documentos, a tabela que diz o formato em uso e a trava entre os formatos. Não move dado nenhum. |

## Passar para o formato de documentos

Antes de começar, faça uma cópia de segurança do banco no painel do Railway. Escolha um horário de
pouco uso: durante a cópia (segundos, em um banco pequeno) o bot espera para gravar.

1. Aplicar as migrações. O bot pode continuar no ar.

```bash
npm run db:migrate -- --aplicar
```

2. Ensaiar. Divide, confere que o resultado é igual à origem e desfaz.

```bash
npm run db:layout -- dividir
```

3. Fazer de verdade.

```bash
npm run db:layout -- dividir --aplicar
```

4. Reiniciar o serviço do bot. Ele troca sozinho na primeira gravação recusada, mas até lá pode ler
   dados parados; reiniciar evita essa janela. No log de início aparece
   `PostgreSQL no formato: documentos (uma linha por conta)`.

A qualquer momento, para ver em que formato o banco está, quantos documentos existem e o tamanho deles:

```bash
npm run db:layout
```

Depois da divisão, a linha única continua no banco, intacta e parada, como cópia do momento da troca.
Ela só sai com uma migração destrutiva, que depende de autorização expressa.

### Voltar atrás

```bash
npm run db:layout -- juntar --aplicar
```

Remonta a linha única a partir dos documentos, guardando antes a linha antiga na tabela
`salvamoney_rtdb_backup`. Sem `--aplicar`, é ensaio. O bot volta sozinho para a linha única.

### Banco novo, sem dados

Para uma instalação que nunca usou o Firebase:

```bash
npm run db:layout -- iniciar --aplicar
```

Marca o banco vazio como "documentos". O comando recusa se já existir qualquer dado.

## O que foi verificado e o que não foi

Verificado em um PostgreSQL 16 local, com os testes de `test/db-migrator.test.js` e `test/postgres-docs-db.test.js`:

- 660 operações aleatórias (gravar, atualizar, apagar, transação) aplicadas ao mesmo tempo nos dois
  formatos, com leituras comparadas depois de cada uma: respostas idênticas.
- Gravações simultâneas na mesma conta não se perdem; confirmação única entre tentativas concorrentes;
  contador somado por 40 gravações ao mesmo tempo.
- Gravar na conta de uma pessoa não espera uma gravação em andamento na conta de outra.
- Dividir, juntar e dividir de novo, com conferência do conteúdo; o ensaio não altera nada.
- O bot inteiro (conta, gasto, resumo, entrada pelo aplicativo, exclusão de conta) rodando sobre o
  formato de documentos, e o servidor real recebendo mensagens e chamadas da API sobre ele.

Não verificado: o banco do Railway. Lá os comandos ainda não foram executados, e o tempo real da
divisão depende do tamanho dos dados de produção.

Esses testes só rodam quando existe um PostgreSQL de teste indicado em `SALVAMONEY_TEST_DATABASE_URL`;
sem a variável, eles aparecem como pulados.

## Decisões e alternativas descartadas

**Isolamento por conta no banco (RLS).** Considerado e adiado. Hoje um único processo fala com o
banco, com um único usuário de banco, e várias funções cruzam contas de propósito (amigos, divisão de
contas, lembretes). Regras de linha por conta seriam ignoradas (o usuário padrão do Railway é
administrador e passa por cima delas) ou quebrariam essas funções. O isolamento continua sendo feito
no código, onde cada pedido só enxerga a conta da própria sessão, e é coberto por testes. A coluna
`owner` já existe para quando houver um usuário de banco restrito por pedido.

**Reescrever tudo em tabelas relacionais de uma vez.** Descartado: o bot tem mais de mil testes sobre
a árvore de caminhos, e trocar a base de todos os serviços no mesmo passo seria uma reescrita, com
risco alto e sem ganho imediato para quem usa.

**Gravar nos dois lugares ao mesmo tempo (árvore e tabelas).** Descartado: duas fontes da verdade
divergem na primeira falha parcial.

**Variável de ambiente para escolher o formato.** Descartada pelo motivo já dito: o erro de
configuração viraria perda de dados.

## Próxima etapa: tabelas por assunto

O caminho previsto, um assunto por vez, cada um com sua migração, sua cópia conferida e seu teste:

1. Contas e canais (`contas`, `canais`), com chave estrangeira entre elas.
2. Transações com valor em centavos inteiros, data e categoria, ligadas à conta, com índice por conta e mês.
3. Só então trocar a leitura dos serviços daquele assunto para a tabela, e depois a escrita.

Enquanto um assunto não é movido, ele continua na árvore. Nada disso foi implementado ainda.
