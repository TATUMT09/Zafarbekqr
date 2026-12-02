import { loadDb, maxAlbumNumber, persist } from './database.js';

export async function listAlbums() {
  const db = await loadDb();
  return db.albums;
}

export async function findAlbum(albumId) {
  const db = await loadDb();
  return db.albums.find((album) => album.id === albumId) || null;
}

export async function saveAlbum(album) {
  const db = await loadDb();
  // Savatga tushgan albom (masalan, hamkasbi o'chirayotgan paytda yuklash tugadi) faol ro'yxatga qaytib,
  // ikki nusxa bo'lib qolmasin — o'zgarish savatdagi nusxada saqlanadi, admin tiklasa hammasi qaytadi
  if (album.trash) {
    await persist();
    return album;
  }
  const index = db.albums.findIndex((item) => item.id === album.id);
  if (index === -1) db.albums.unshift(album);
  else db.albums[index] = album;
  await persist();
  return album;
}

export async function deleteAlbum(albumId) {
  const db = await loadDb();
  db.albums = db.albums.filter((album) => album.id !== albumId);
  await persist();
}

/**
 * Keyingi albom raqami — hech qachon takrorlanmaydi: savatdan butunlay o'chirilgan albomning raqami ham yangisiga
 * berilmaydi (chop etilgan QR dagi "№ 1015" bo'yicha doim bitta albom topiladi). Hisoblagich faqat o'sadi va albom
 * bilan bir yozuvda saqlanadi; bir vaqtda kelgan ikki so'rov ham bitta raqam olmaydi (baza xotirada umumiy)
 */
export async function nextAlbumNumber() {
  const db = await loadDb();
  db.counters ??= {};
  const next = Math.max(maxAlbumNumber(db.albums), maxAlbumNumber(db.trash.albums), db.counters.albumNumber || 0) + 1;
  db.counters.albumNumber = next;
  return next;
}

/* ---------- O'chirilganlar (savat): egasiga ko'rinmaydi, admin tiklaydi ---------- */

export async function listTrashedAlbums() {
  const db = await loadDb();
  return db.trash.albums;
}

export async function findTrashedAlbum(albumId) {
  const db = await loadDb();
  return db.trash.albums.find((album) => album.id === albumId) || null;
}

/** Albom ro'yxatdan savatga ko'chadi; fayllari joyida qoladi. trash — { deletedAt, deletedBy, reason } */
export async function moveAlbumToTrash(albumId, trash) {
  const db = await loadDb();
  const album = db.albums.find((item) => item.id === albumId);
  if (!album) return null;
  db.albums = db.albums.filter((item) => item.id !== albumId);
  album.trash = trash;
  db.trash.albums.unshift(album);
  await persist();
  return album;
}

export async function restoreAlbumFromTrash(albumId) {
  const db = await loadDb();
  const album = db.trash.albums.find((item) => item.id === albumId);
  if (!album) return null;
  db.trash.albums = db.trash.albums.filter((item) => item.id !== albumId);
  delete album.trash;
  db.albums.unshift(album);
  await persist();
  return album;
}

/** Savatdagi albomning o'zgarishini saqlash (saveAlbum uni faol ro'yxatga qaytarib qo'ymasin) */
export async function saveTrash() {
  await persist();
}

export async function deleteTrashedAlbum(albumId) {
  const db = await loadDb();
  db.trash.albums = db.trash.albums.filter((album) => album.id !== albumId);
  await persist();
}
