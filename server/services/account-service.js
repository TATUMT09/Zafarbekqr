import fs from 'node:fs/promises';
import path from 'node:path';
import { RECEIPTS_DIR } from '../config.js';
import * as albumRepository from '../db/album-repository.js';
import * as userRepository from '../db/user-repository.js';
import { HttpError } from '../utils/http-error.js';
import * as albumService from './album-service.js';
import { checkPassword } from './auth-service.js';
import { listTopups } from './billing-service.js';
import { removeBrand } from './profile-service.js';
import { removeAlbumStats } from './stats-service.js';
import { cancelVideoJobs } from './video-processor.js';

/**
 * Hisobni o'chirish (Stories AR'dagi "Удалить аккаунт"). Fotograf uchun hammasi yo'qoladi: kira olmaydi, albomlari
 * QR orqali ochilmaydi, email bo'shaydi (shu manzil bilan qayta ro'yxatdan o'tish mumkin). Lekin albomlar savatga
 * tushadi va asl ma'lumotlar saqlanadi — adashib o'chirilgan bo'lsa, admin TRASH_DAYS kun ichida hammasini tiklaydi.
 * Admin ham fotografni shu yo'l bilan o'chiradi (parolsiz)
 */
export async function deleteAccount(user, { password, byAdmin = false } = {}) {
  if (user.role === 'admin') throw new HttpError(400, 'Bosh admin hisobini o\'chirib bo\'lmaydi');
  if (user.deletedAt) throw new HttpError(409, 'Hisob allaqachon o\'chirilgan');
  if (!byAdmin) {
    if (!(await checkPassword(user, password))) throw new HttpError(400, 'Parol noto\'g\'ri');
    const pending = await listTopups({ userId: user.id, status: 'pending' });
    if (pending.length) throw new HttpError(409, 'Kutilayotgan to\'lov so\'rovingiz bor. Avval admin uni ko\'rib chiqsin');
  }

  // Avval hisob yopiladi — bitta hisobda ishlayotgan boshqa qurilmalar darhol chiqariladi va shu orada yangi albom
  // yarata olmaydi. Keyin albomlar savatga tushadi
  user.deletedInfo = {
    email: user.email, name: user.name, phone: user.phone || '', passwordHash: user.passwordHash, wasBlocked: Boolean(user.blocked),
  };
  Object.assign(user, {
    email: `deleted-${user.id}@deleted.local`,
    name: 'O\'chirilgan hisob',
    phone: '',
    passwordHash: '',
    blocked: true,
    deletedAt: new Date().toISOString(),
    deletedBy: byAdmin ? 'admin' : user.id,
    tokenVersion: (user.tokenVersion ?? 0) + 1,
  });
  await userRepository.saveUser(user);
  const albums = (await albumRepository.listAlbums()).filter((album) => album.ownerId === user.id);
  for (const album of albums) {
    await cancelVideoJobs({ albumId: album.id });
    await albumService.trashAlbum(album.id, { deletedBy: byAdmin ? 'admin' : user.id, reason: 'account' }).catch((error) => {
      // Shu orada albomni boshqasi o'chirgan bo'lsa — u allaqachon savatda
      if (error.status !== 404) throw error;
    });
  }
  return { albums: albums.length };
}

/** Admin o'chirilgan hisobni albomlari bilan tiklaydi. Fotograf eski paroli bilan kira oladi */
export async function restoreAccount(user) {
  if (!user.deletedAt) throw new HttpError(400, 'Bu hisob o\'chirilmagan');
  const info = user.deletedInfo;
  if (!info) throw new HttpError(410, 'Bu hisobning saqlash muddati o\'tgan — tiklab bo\'lmaydi');
  const taken = await userRepository.findUserByEmail(info.email);
  if (taken && taken.id !== user.id) {
    throw new HttpError(409, `${info.email} manzili bilan yangi hisob ochilgan — bu hisobni tiklab bo'lmaydi`);
  }
  Object.assign(user, {
    email: info.email, name: info.name, phone: info.phone, passwordHash: info.passwordHash, blocked: info.wasBlocked,
    tokenVersion: (user.tokenVersion ?? 0) + 1,
  });
  delete user.deletedAt;
  delete user.deletedBy;
  delete user.deletedInfo;
  await userRepository.saveUser(user);
  // Hisob bilan birga o'chgan albomlar qaytadi (fotograf oldinroq o'zi o'chirganlari savatda qoladi)
  const trashed = (await albumRepository.listTrashedAlbums()).filter((album) => album.ownerId === user.id && album.trash?.reason === 'account');
  const restored = [];
  for (const album of trashed) restored.push(await albumService.restoreAlbum(album.id));
  return { user, albums: restored };
}

/**
 * Butunlay o'chirish (admin, foydalanuvchi talabi 2026-10-28: "butunlay yo'q bo'lib ketsin"): hisob, barcha albomlari
 * fayllari bilan (savatdagilari ham), statistikasi, to'lov so'rovlari va cheklari, balans tarixi. Tiklab bo'lmaydi,
 * email bo'shaydi
 */
export async function purgeAccount(user) {
  if (user.role === 'admin') throw new HttpError(400, 'Bosh admin hisobini o\'chirib bo\'lmaydi');
  // Avval hisob yopiladi — kirib turgan qurilmalari darhol chiqariladi, albomlari QR da ochilmaydi
  if (!user.deletedAt) await deleteAccount(user, { byAdmin: true });
  const albums = [...await albumRepository.listTrashedAlbums(), ...await albumRepository.listAlbums()]
    .filter((album) => album.ownerId === user.id);
  for (const album of albums) {
    await cancelVideoJobs({ albumId: album.id });
    await albumService.purgeAlbum(album.id);
    await removeAlbumStats(album.id);
  }
  await removeBrand(user.id);
  const receipts = await userRepository.removeUserRecords(user.id);
  await Promise.all(receipts.map((name) => fs.rm(path.join(RECEIPTS_DIR, path.basename(name)), { force: true })
    .catch((error) => console.error('Chekni o\'chirib bo\'lmadi:', name, error.message))));
  return { albums: albums.length };
}

/** Saqlash muddati o'tgan o'chirilgan hisoblar: asl ma'lumotlar va brend butunlay o'chiriladi (tiklab bo'lmaydi) */
export async function purgeExpiredAccounts(days) {
  const limit = Date.now() - days * 24 * 60 * 60 * 1000;
  let purged = 0;
  for (const user of await userRepository.listUsers()) {
    if (!user.deletedAt || !user.deletedInfo || new Date(user.deletedAt).getTime() >= limit) continue;
    delete user.deletedInfo;
    await userRepository.saveUser(user);
    await removeBrand(user.id);
    purged += 1;
  }
  return purged;
}
