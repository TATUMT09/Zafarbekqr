import { loadDb, persist } from './database.js';

/**
 * Bosh admin kirishi: paneldan o'zgartirilgan parol xeshi, token versiyasi (parol almashsa eski kirishlar bekor bo'ladi)
 * va "parolni almashtirish shart" belgisi. Parol paneldan o'zgartirilmagan bo'lsa — .env dagi ADMIN_PASSWORD ishlaydi
 */
export async function getAdminAuth() {
  const db = await loadDb();
  db.adminAuth ??= { tokenVersion: 0 };
  return db.adminAuth;
}

export async function saveAdminAuth() {
  await persist();
}
