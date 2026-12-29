'use strict';

// Rotina periódica da conexão bancária: sincroniza conexões vencidas, entrega
// avisos guardados fora do horário e refaz exclusões pendentes no Pluggy.
function createBankSyncScheduler({
  bankService,
  enabled = false,
  intervalMs = 15 * 60 * 1000,
  logger = console,
}) {
  let running = false;
  let timer = null;

  async function runOnce() {
    if (!enabled || running || !bankService) {
      return { skipped: true };
    }

    running = true;

    try {
      return await bankService.runMaintenance();
    } catch (_) {
      logger.error?.('[banco] falha na rotina de sincronização.');

      return { failed: 1 };
    } finally {
      running = false;
    }
  }

  function start() {
    if (!enabled || timer) {
      return;
    }

    void runOnce();
    timer = setInterval(() => {
      void runOnce();
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    runOnce,
    start,
    stop,
  };
}

module.exports = {
  createBankSyncScheduler,
};
