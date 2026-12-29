'use strict';

const { hasValidAccessSession, sessionTag } = require('../bot/user-data');

// Cada titular informa as próprias credenciais: o par telefone + tag precisa bater
// para que uma pessoa nunca veja o extrato de outra.
function parseConnections(value) {
  if (!value) return {};
  const connections = JSON.parse(value);
  const ids = new Set();

  if (!connections || typeof connections !== 'object' || Array.isArray(connections)) {
    throw new Error('PLUGGY_PERSONAL_CONNECTIONS deve ser um objeto JSON.');
  }

  const normalized = {};
  for (const [phone, connection] of Object.entries(connections)) {
    const itemIds = connection?.itemIds ?? [connection?.itemId];
    if (!/^\d{10,15}$/.test(phone) || !/^\d{6}$/.test(connection?.tag) ||
      !['clientId', 'clientSecret'].every((key) => typeof connection[key] === 'string' && connection[key].trim()) ||
      (connection.itemIds !== undefined && connection.itemId !== undefined) ||
      !Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 5 ||
      itemIds.some((id) => typeof id !== 'string' || !id.trim() || ids.has(id.trim())) ||
      new Set(itemIds.map((id) => id.trim())).size !== itemIds.length) {
      throw new Error('Revise os titulares, chaves e conexões de PLUGGY_PERSONAL_CONNECTIONS.');
    }
    const cleanIds = itemIds.map((id) => id.trim());
    cleanIds.forEach((id) => ids.add(id));
    normalized[phone] = { ...connection, itemIds: cleanIds };
  }
  return normalized;
}

function findConnection(connections, phone, session) {
  const ownerPhone = String(phone || '').replace(/\D/g, '');
  const connection = Object.hasOwn(connections, ownerPhone) ? connections[ownerPhone] : null;

  return connection && hasValidAccessSession(session) && connection.tag === sessionTag(session)
    ? connection
    : null;
}

module.exports = {
  findConnection,
  parseConnections,
};
