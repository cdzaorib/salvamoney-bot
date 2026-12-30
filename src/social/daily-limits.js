'use strict';

const { userPath } = require('../bot/user-data');

// Quantas vezes por dia cada pessoa pode procurar alguém, errar um código, convidar e trocar de PIN.
// A conta fica no banco, então reiniciar o servidor não zera nada. Sem esse limite, daria para sair
// testando números e códigos até descobrir quem tem conta.
const NODE = 'usoAmizade';
const DAILY = { buscas: 30, convites: 15, erros: 10, pins: 5, recebidos: 10 };

function createDailyLimits({ daily = DAILY, db, firebaseOps, todayIso }) {
  const { get, ref, transaction } = firebaseOps;

  // Gasta uma unidade. Devolve false, sem gastar, quando o limite do dia já foi usado.
  async function spend(tag, kind) {
    const dia = todayIso();
    const { committed } = await transaction(ref(db, `${userPath(tag)}/${NODE}`), (current) => {
      const today = current?.dia === dia ? current : { dia };
      const used = Number(today[kind]) || 0;

      return used >= daily[kind] ? undefined : { ...today, [kind]: used + 1 };
    });

    return committed;
  }

  // O que foi gasto e não aconteceu volta para a conta do dia.
  async function giveBack(tag, kind) {
    const dia = todayIso();

    await transaction(ref(db, `${userPath(tag)}/${NODE}`), (current) =>
      (current?.dia === dia && Number(current[kind]) > 0 ? { ...current, [kind]: Number(current[kind]) - 1 } : current ?? null));
  }

  async function isOver(tag, kind) {
    const current = (await get(ref(db, `${userPath(tag)}/${NODE}`))).val();

    return current?.dia === todayIso() && (Number(current[kind]) || 0) >= daily[kind];
  }

  return { giveBack, isOver, spend };
}

module.exports = { DAILY, createDailyLimits };
