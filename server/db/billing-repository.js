import { loadDb, persist } from './database.js';

export async function getSettings() {
  const db = await loadDb();
  return db.settings;
}

export async function saveSettings(settings) {
  const db = await loadDb();
  db.settings = settings;
  await persist();
  return settings;
}

export async function listTransactions({ userId } = {}) {
  const db = await loadDb();
  return userId ? db.transactions.filter((item) => item.userId === userId) : db.transactions;
}

/** Yozuv bazaga qo'shiladi, lekin saqlash chaqiruvchida — balans va albom bilan bitta yozuvda saqlansin */
export async function pushTransaction(transaction) {
  const db = await loadDb();
  db.transactions.unshift(transaction);
  return transaction;
}

export async function listTopups() {
  const db = await loadDb();
  return db.topups;
}

export async function findTopup(topupId) {
  const db = await loadDb();
  return db.topups.find((topup) => topup.id === topupId) || null;
}

export async function pushTopup(topup) {
  const db = await loadDb();
  db.topups.unshift(topup);
  await persist();
  return topup;
}

export { persist };
