import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_FILE } from '../config.js';

/*
 * Oddiy JSON-fayl ombori. Albom va foydalanuvchilar soni minglab bo'lsa ham yetarli,
 * va Windows'da native modul (sqlite) kompilyatsiya qilish muammosi yo'q.
 * Hamma to'plamlar bitta faylda — balans va albom bir yozuvda birga saqlanadi (yarim yozilgan to'lov bo'lmaydi).
 */

// Bu ID ga ega albomlar egasi — bosh admin (ADMIN_PASSWORD bilan kiradigan)
export const ADMIN_ID = 'admin';

let cache = null;

/** Ko'p foydalanuvchili tizimdan oldingi albomlar adminniki bo'ladi va to'lovsiz aktiv qoladi */
function migrateAlbum(album) {
  album.ownerId ??= ADMIN_ID;
  album.billing ??= { state: 'active', activatedAt: album.createdAt, free: true };
  return album;
}

// Albom raqami (QR o'rtasidagi N tagida "1001") — mijoz qo'ng'iroq qilganda admin albomni shu raqam bilan topadi
export const FIRST_ALBUM_NUMBER = 1001;

/** Eng katta albom raqami (spread emas — juda ko'p albomda ham "Maximum call stack" bo'lmaydi) */
export function maxAlbumNumber(albums) {
  return albums.reduce((max, album) => Math.max(max, album.number || 0), FIRST_ALBUM_NUMBER - 1);
}

/** Raqami yo'q (eski) albomlarga yaratilgan tartibida raqam beriladi */
function numberAlbums(albums) {
  let next = maxAlbumNumber(albums) + 1;
  albums
    .filter((album) => !album.number)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .forEach((album) => { album.number = next++; });
}

function withDefaults(data) {
  // messages — admin xabarlari fotograflarga (bittasiga yoki hammaga)
  const db = { albums: [], users: [], transactions: [], topups: [], settings: {}, profiles: {}, messages: [], ...data };
  // O'chirilgan albomlar: egasiga ko'rinmaydi, admin tiklay oladi, muddati o'tgach butunlay o'chadi
  db.trash ??= { albums: [] };
  db.albums.forEach(migrateAlbum);
  numberAlbums([...db.albums, ...db.trash.albums]);
  return db;
}

// Bir vaqtda kelgan birinchi so'rovlar bazani ikki marta o'qib, bir-birining o'zgarishini yo'qotmasin — bitta va'da
let loading = null;

export function loadDb() {
  if (cache) return Promise.resolve(cache);
  loading ??= (async () => {
    try {
      cache = withDefaults(JSON.parse(await fs.readFile(DATA_FILE, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error('Bazani o\'qishda xatolik:', DATA_FILE, error.message);
        loading = null;
        throw error;
      }
      cache = withDefaults({});
    }
    return cache;
  })();
  return loading;
}

async function writeSnapshot(snapshot) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  // Avval vaqtinchalik faylga, diskka to'liq tushirib (fsync), keyin almashtiramiz — tok o'chsa ham asosiy fayl buzilmaydi
  const tempFile = `${DATA_FILE}.tmp`;
  const handle = await fs.open(tempFile, 'w');
  try {
    await handle.writeFile(snapshot);
    await handle.sync();
  } finally {
    await handle.close();
  }
  // Windows'da fayl bir lahza band bo'lsa (antivirus, muharrir kuzatuvchisi) almashtirish rad etiladi — biroz kutib
  // qayta urinamiz. Linux serverda bu holat deyarli bo'lmaydi
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rename(tempFile, DATA_FILE);
      return;
    } catch (error) {
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      await new Promise((resolve) => { setTimeout(resolve, attempt * 50); });
    }
  }
}

// Yozilishini kutayotganlar. Yozuv davomida kelgan o'zgarishlar keyingi BITTA yozuvga qo'shiladi:
// 100 ta so'rov birdan kelsa ham baza 100 marta emas, 2 marta serializatsiya qilinadi
let waiting = [];
let writing = false;

async function flush() {
  writing = true;
  while (waiting.length) {
    const batch = waiting;
    waiting = [];
    try {
      // Bo'sh joy belgilarisiz — fayl kichik, yozish tez
      await writeSnapshot(JSON.stringify(cache));
      batch.forEach(({ resolve }) => resolve());
    } catch (error) {
      console.error('Bazaga yozishda xatolik:', error.message);
      batch.forEach(({ reject }) => reject(error));
    }
  }
  writing = false;
}

/** Bazani diskka yozadi; qaytgan va'da shu paytgacha bo'lgan o'zgarishlar yozilgach bajariladi */
export function persist() {
  return new Promise((resolve, reject) => {
    waiting.push({ resolve, reject });
    if (!writing) flush();
  });
}
