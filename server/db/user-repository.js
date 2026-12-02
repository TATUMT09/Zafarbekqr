import { loadDb, persist } from './database.js';

export async function listUsers() {
  const db = await loadDb();
  return db.users;
}

export async function findUserById(userId) {
  const db = await loadDb();
  return db.users.find((user) => user.id === userId) || null;
}

export async function findUserByEmail(email) {
  const db = await loadDb();
  return db.users.find((user) => user.email === email) || null;
}

/**
 * Hisob butunlay: foydalanuvchi, uning to'lov so'rovlari va balans tarixi bazadan o'chadi.
 * Qaytaradi — o'chirilishi kerak bo'lgan chek fayllari nomlari (data/receipts)
 */
export async function removeUserRecords(userId) {
  const db = await loadDb();
  const receipts = db.topups.filter((topup) => topup.userId === userId && topup.receipt?.name).map((topup) => topup.receipt.name);
  const keep = (list) => list.filter((item) => item.userId !== userId);
  db.users.splice(0, db.users.length, ...db.users.filter((user) => user.id !== userId));
  db.topups.splice(0, db.topups.length, ...keep(db.topups));
  db.transactions.splice(0, db.transactions.length, ...keep(db.transactions));
  await persist();
  return receipts;
}

export async function saveUser(user) {
  const db = await loadDb();
  const index = db.users.findIndex((item) => item.id === user.id);
  if (index === -1) db.users.push(user);
  else db.users[index] = user;
  await persist();
  return user;
}
