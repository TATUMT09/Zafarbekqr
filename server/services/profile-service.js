import fs from 'node:fs/promises';
import path from 'node:path';
import { UPLOADS_DIR } from '../config.js';
import * as profileRepository from '../db/profile-repository.js';
import * as userRepository from '../db/user-repository.js';
import { HttpError } from '../utils/http-error.js';
import { cleanText } from '../utils/links.js';

/*
 * Fotograf profili: ismi va telefoni. Fotograf o'z brendini (studiya nomi, havolasi, logotipi) qo'ya olmaydi
 * (foydalanuvchi talabi, 2026-10-28): QR da ham, mijoz sahifasida ham faqat tizim brendi NEXTLABEL.
 * Oldin saqlangan brend yozuvlari bazada qolsa ham hech qayerda ko'rsatilmaydi; hisob o'chirilganda tozalanadi
 */

async function removeFile(relativePath) {
  if (!relativePath) return;
  await fs.rm(path.join(UPLOADS_DIR, relativePath), { force: true })
    .catch((error) => console.error('Faylni o\'chirib bo\'lmadi:', relativePath, error.message));
}

async function freshUser(user) {
  return user.role === 'admin' ? user : (await userRepository.findUserById(user.id)) || user;
}

export async function getProfileView(user) {
  const account = await freshUser(user);
  return {
    name: account.name,
    email: account.email,
    phone: account.phone || '',
    role: account.role,
    // Admin ismi va logini serverdagi .env da — kabinetdan o'zgarmaydi; parolini esa paneldan almashtiradi (kamida 10 belgi)
    canEditAccount: account.role !== 'admin',
    isAdmin: account.role === 'admin',
  };
}

/** Faqat ism va telefon; studioName, studioLink yuborilsa ham e'tiborga olinmaydi */
export async function updateProfile(user, { name, phone }) {
  if (user.role !== 'admin' && (name !== undefined || phone !== undefined)) {
    const account = await freshUser(user);
    if (name !== undefined) {
      const cleanName = cleanText(name, 100);
      if (!cleanName) throw new HttpError(400, 'Ismingizni kiriting');
      account.name = cleanName;
    }
    if (phone !== undefined) account.phone = cleanText(phone, 30);
    await userRepository.saveUser(account);
  }
  return getProfileView(user);
}

/** Hisob o'chirilganda: oldin saqlangan brend yozuvi va (yuklangan bo'lsa) eski logotip fayli */
export async function removeBrand(userId) {
  const brand = await profileRepository.getProfile(userId);
  await profileRepository.removeProfile(userId);
  await removeFile(brand.logo);
}
