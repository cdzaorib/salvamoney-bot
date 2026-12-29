'use strict';

require('dotenv').config();

const { init, inspect, join, split } = require('../src/db/layout');
const { errorSummary } = require('../src/error-summary');
const { createPool } = require('../src/postgres-db');

// O formato dos dados no PostgreSQL: uma linha única ou um documento por conta.
//   npm run db:layout                          → mostra o formato atual, sem mudar nada
//   npm run db:layout -- dividir               → ensaio: divide, confere e desfaz
//   npm run db:layout -- dividir --aplicar     → divide de verdade (a linha única fica como cópia)
//   npm run db:layout -- juntar --aplicar      → caminho de volta
//   npm run db:layout -- iniciar --aplicar     → banco novo e vazio, direto no formato de documentos
const kb = (bytes) => `${Math.ceil(bytes / 1024)} KB`;

async function main([command = 'estado', ...args]) {
  const apply = args.includes('--aplicar') || args.includes('--apply');

  if (!process.env.DATABASE_URL) {
    throw new Error('Configure DATABASE_URL.');
  }

  const pool = createPool(process.env.DATABASE_URL);

  try {
    if (command === 'estado') {
      const { documents, layout, migrated, single } = await inspect(pool);

      console.log(`Formato em uso: ${layout === 'documents' ? 'documentos (uma linha por conta)' : 'linha única'}.`);
      console.log(single ? `Linha única: ${kb(single.bytes)}.` : 'Linha única: vazia.');
      console.log(documents
        ? `Documentos: ${documents.total} (${documents.accounts} contas), ${kb(documents.bytes)} no total, o maior com ${kb(documents.largestBytes)}.`
        : 'Documentos: as tabelas ainda não existem.');

      if (!migrated) {
        console.log('As migrações ainda não rodaram neste banco: npm run db:migrate -- --aplicar');
      }

      return;
    }

    const operations = {
      dividir: () => split(pool, { apply, replaceStale: args.includes('--substituir-copia-antiga') }),
      iniciar: () => init(pool, { apply }),
      juntar: () => join(pool, { apply }),
    };

    if (!operations[command]) {
      throw new Error('Use: estado, dividir, juntar ou iniciar.');
    }

    const result = await operations[command]();

    if (result.already) {
      console.log('Nada a fazer: os dados já estão nesse formato.');
    } else if (!apply) {
      console.log(`Ensaio concluído e conferido${result.documents === undefined ? '' : ` (${result.documents} documentos)`}. Nada foi alterado. Para valer, repita com --aplicar.`);
    } else {
      console.log(`Pronto${result.documents === undefined ? '' : `: ${result.documents} documentos`}. O bot passa a usar o formato novo na próxima gravação; reinicie o serviço para não esperar por ela.`);
    }
  } finally {
    await pool.end();
  }
}

main(process.argv.slice(2)).then(() => process.exit(0), (error) => {
  console.error('Não foi possível concluir. Nada foi alterado.');
  // As mensagens daqui são do próprio programa ou do PostgreSQL, sem dados de ninguém.
  console.error('Motivo:', error?.message || '(sem mensagem)', errorSummary(error).code || '');
  process.exit(1);
});
