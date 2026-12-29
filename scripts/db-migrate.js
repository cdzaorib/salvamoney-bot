'use strict';

require('dotenv').config();

const { createMigrator } = require('../src/db/migrator');
const { errorSummary } = require('../src/error-summary');
const { createPool } = require('../src/postgres-db');

// Migrações do PostgreSQL. Sem opção nenhuma, só mostra o que já rodou e o que falta.
//   npm run db:migrate                 → estado
//   npm run db:migrate -- --aplicar    → roda o que falta
async function main(args) {
  const apply = args.includes('--aplicar') || args.includes('--apply');

  if (!process.env.DATABASE_URL) {
    throw new Error('Configure DATABASE_URL.');
  }

  const pool = createPool(process.env.DATABASE_URL);

  try {
    const migrator = createMigrator({ pool });
    const { applied, pending } = await migrator.status();

    console.log(`Migrações aplicadas: ${applied.length}. Pendentes: ${pending.length}.`);
    pending.forEach(({ destructive, name, version }) => console.log(`  pendente ${String(version).padStart(4, '0')} ${name}${destructive ? '  ⚠️ apaga dados ou estrutura' : ''}`));

    if (!apply) {
      if (pending.length) {
        console.log('Nada foi alterado. Para aplicar: npm run db:migrate -- --aplicar');
      }

      return;
    }

    const ran = await migrator.up({ allowDestructive: args.includes('--permitir-destrutiva') });

    console.log(ran.length ? `Pronto: ${ran.length} migração(ões) aplicada(s).` : 'Nada a fazer: o banco já está em dia.');
  } finally {
    await pool.end();
  }
}

main(process.argv.slice(2)).then(() => process.exit(0), (error) => {
  console.error('Não foi possível concluir. O banco ficou como estava antes da migração que falhou.');
  // As mensagens daqui são do próprio programa ou do PostgreSQL, sem dados de ninguém.
  console.error('Motivo:', error?.message || '(sem mensagem)', errorSummary(error).code || '');
  process.exit(1);
});
