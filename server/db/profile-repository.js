import { loadDb, persist } from './database.js';

/** Studiya brendi (nomi, havolasi, logotipi) — admin uchun ham ishlaydi, shuning uchun foydalanuvchi yozuvidan alohida */
export async function getProfile(userId) {
  const db = await loadDb();
  return db.profiles[userId] || {};
}

export async function saveProfile(userId, profile) {
  const db = await loadDb();
  db.profiles[userId] = profile;
  await persist();
  return profile;
}

export async function removeProfile(userId) {
  const db = await loadDb();
  if (!db.profiles[userId]) return;
  delete db.profiles[userId];
  await persist();
}
