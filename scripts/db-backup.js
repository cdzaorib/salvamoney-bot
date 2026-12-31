'use strict';

require('dotenv').config();

const { KEEP_DAYS, listBackups, restoreBackup, takeBackup } = require('../src/db/deploy-backup');
const { errorSummary } = require('../src/error-summary');
const { createPool } = require('../src/postgres-db');

// As cópias de segurança dentro do banco.
//   npm run db:backup                            → mostra as cópias que existem
//   npm run db:backup -- fazer                   → faz uma cópia agora
//   npm run db:backup -- restaurar 3             → ensaio: volta os dados da cópia 3, confere e desfaz
//   npm run db:backup -- restaurar 3 --aplicar   → volta de verdade
const kb = (bytes) => `${Math.ceil(bytes / 1024)} KB`;

async function main([command = 'listar', ...args]) {
  if (!process.env.DATABASE_URL) {
    throw new Error('Configure DATABASE_URL.');
  }

  const pool = createPool(process.env.DATABASE_URL);

  try {
    if (command === 'listar') {
      const backups = await listBackups(pool);

      backups.forEach(({ bytes, id, takenAt }) => console.log(`Cópia ${id}: ${takenAt.toISOString()}, ${kb(bytes)}.`));
      console.log(backups.length ? `Cada cópia é apagada depois de ${KEEP_DAYS} dias.` : 'Nenhuma cópia guardada.');
    } else if (command === 'fazer') {
      const { bytes, id } = await takeBackup(pool);

      console.log(`Cópia ${id} feita e conferida: ${kb(bytes)}.`);
    } else if (command === 'restaurar' && /^\d+$/.test(args[0] || '')) {
      const apply = args.includes('--aplicar') || args.includes('--apply');
      const { before } = await restoreBackup(pool, Number(args[0]), { apply });

      console.log(apply
        ? `Os dados voltaram ao que eram na cópia ${args[0]}. O que estava no banco ficou na cópia ${before}. Reinicie o bot.`
        : 'Ensaio concluído e conferido. Nada foi alterado. Para valer, repita com --aplicar.');
    } else {
      throw new Error('Use: listar, fazer ou restaurar <número da cópia>.');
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
