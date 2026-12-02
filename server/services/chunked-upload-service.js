import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { INCOMING_DIR, MAX_VIDEO_MB, UPLOADS_DIR } from '../config.js';
import { HttpError } from '../utils/http-error.js';
import { generateId } from '../utils/ids.js';

/*
 * Katta videolar (1000 MB gacha) bo'laklab yuklanadi: nginx bitta so'rovni 250 MB dan oshirmaydi, telefon interneti
 * uzilsa esa yuklash to'xtagan joyidan davom etadi. Har bir bo'lak faylning aniq joyiga yoziladi — qayta yuborilgan
 * bo'lak eski yarim yozuv ustidan yoziladi. Holat diskda saqlanadi: server qayta ishga tushsa ham yuklash davom etadi.
 */

export const CHUNK_SIZE = 8 * 1024 * 1024;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ORPHAN_TTL_MS = 60 * 60 * 1000;
const MAX_OPEN_PER_USER = 20;
const MAX_BYTES = MAX_VIDEO_MB * 1024 * 1024;
// ffprobe baribir tekshiradi va server MP4 ga o'giradi — telefon va kamera beradigan istalgan format qabul qilinadi
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp', 'mts', 'm2ts', 'wmv', 'mpg', 'mpeg'];
const TYPE_EXTENSIONS = {
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv',
  'video/3gpp': '3gp', 'video/x-m4v': 'm4v', 'video/x-msvideo': 'avi', 'video/mp2t': 'mts',
};
const ID_PATTERN = /^[\w-]{6,40}$/;

const sessions = new Map();
// Yozilayotgan yuklashlar (bitta yuklashga bir vaqtda faqat bitta bo'lak). Diskka yozilmaydi
const busy = new Set();
let loading = null;

const partPath = (id) => path.join(INCOMING_DIR, `${id}.part`);
const metaPath = (id) => path.join(INCOMING_DIR, `${id}.json`);

function loadSessions() {
  loading ??= (async () => {
    await fs.mkdir(INCOMING_DIR, { recursive: true });
    for (const name of await fs.readdir(INCOMING_DIR)) {
      if (!name.endsWith('.json')) continue;
      try {
        const session = JSON.parse(await fs.readFile(path.join(INCOMING_DIR, name), 'utf8'));
        if (ID_PATTERN.test(session.id)) sessions.set(session.id, session);
      } catch (error) {
        console.warn('Yuklash holati o\'qilmadi:', name, error.message);
      }
    }
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

async function saveSession(session) {
  // Avval vaqtinchalik faylga — yozish uzilsa eski holat buzilmaydi
  const tempFile = `${metaPath(session.id)}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(session));
  await fs.rename(tempFile, metaPath(session.id));
}

async function removeSession(session) {
  sessions.delete(session.id);
  await Promise.all([partPath(session.id), metaPath(session.id)].map((file) => fs.rm(file, { force: true })))
    .catch((error) => console.error('Yuklash fayllarini o\'chirib bo\'lmadi:', session.id, error.message));
}

function describe(session) {
  return { id: session.id, size: session.size, received: session.received, chunkSize: CHUNK_SIZE, complete: session.received === session.size };
}

/** Bo'lak kutilgan joyga to'g'ri kelmadi — mijoz serverdagi holatni olib, shu joydan davom ettiradi */
function outOfOrder(session) {
  return new HttpError(409, 'Yuklash holati yangilandi, davom ettirilmoqda', { received: session.received });
}

/**
 * Kengaytma faqat ro'yxatdan: mijoz aytgan tur fayl nomiga aylanmaydi (aks holda "video/html" → .html fayl /uploads
 * orqali sahifa sifatida ochilardi). Noma'lum video/* — mp4 (ffprobe baribir tekshiradi, ffmpeg MP4 ga o'giradi)
 */
function videoExtension(name, type) {
  const fromName = path.extname(String(name || '')).slice(1).toLowerCase();
  if (VIDEO_EXTENSIONS.includes(fromName)) return fromName;
  if (TYPE_EXTENSIONS[type]) return TYPE_EXTENSIONS[type];
  return type.startsWith('video/') ? 'mp4' : null;
}

// Disk to'lsa baza ham yozilmay qoladi — video yuklash shu zaxira qolguncha qabul qilinadi
const DISK_RESERVE_BYTES = 5 * 1024 ** 3;

async function assertDiskSpace(bytes) {
  let free;
  try {
    const stats = await fs.statfs(INCOMING_DIR);
    free = stats.bavail * stats.bsize;
  } catch {
    return; // statfs yo'q (eski Node) — tekshiruvsiz davom etamiz
  }
  if (free - bytes < DISK_RESERVE_BYTES) {
    console.error(`Diskda joy kam: ${Math.round(free / 1024 ** 3)} GB qoldi`);
    throw new HttpError(507, 'Serverda joy vaqtincha yetarli emas. Birozdan keyin urinib ko\'ring yoki admin bilan bog\'laning');
  }
}

async function partHasReceivedBytes(session) {
  try {
    return (await fs.stat(partPath(session.id))).size >= session.received;
  } catch {
    return false;
  }
}

async function ownSession(user, uploadId) {
  await loadSessions();
  const session = sessions.get(String(uploadId));
  if (!session || session.userId !== user.id) {
    throw new HttpError(404, 'Yuklash topilmadi yoki muddati o\'tgan. Videoni qaytadan tanlang');
  }
  return session;
}

export async function createUpload(user, { name, size, type, fingerprint }) {
  await loadSessions();
  const bytes = Number(size);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new HttpError(400, 'Fayl hajmi noto\'g\'ri');
  if (bytes > MAX_BYTES) {
    throw new HttpError(413, `Video juda katta: ${Math.round(bytes / 1048576)} MB. Eng ko'pi ${MAX_VIDEO_MB} MB`);
  }
  const cleanType = String(type || '').toLowerCase().slice(0, 100);
  const extension = videoExtension(name, cleanType);
  if (!extension) throw new HttpError(400, 'Bu fayl video emas yoki formati qo\'llab-quvvatlanmaydi');
  await assertDiskSpace(bytes);

  // Shu fayl oldin yarim yuklangan bo'lsa (internet uzilgan, sahifa yangilangan) — to'xtagan joyidan davom etadi
  const cleanFingerprint = String(fingerprint || '').slice(0, 300);
  if (cleanFingerprint) {
    const previous = [...sessions.values()].find((session) => (
      session.userId === user.id && session.fingerprint === cleanFingerprint && session.size === bytes));
    if (previous && !busy.has(previous.id)) {
      if (await partHasReceivedBytes(previous)) return describe(previous);
      await removeSession(previous);
    }
  }

  // Tashlab ketilgan yuklashlar disk to'ldirmasin — eng eskisi o'chiriladi
  const own = [...sessions.values()]
    .filter((session) => session.userId === user.id && !busy.has(session.id))
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  while (own.length >= MAX_OPEN_PER_USER) await removeSession(own.shift());

  const now = new Date().toISOString();
  const session = {
    id: generateId(),
    userId: user.id,
    name: String(name || 'video').slice(0, 200),
    type: cleanType,
    extension,
    size: bytes,
    received: 0,
    fingerprint: cleanFingerprint,
    createdAt: now,
    updatedAt: now,
  };
  await fs.writeFile(partPath(session.id), '');
  await saveSession(session);
  sessions.set(session.id, session);
  return describe(session);
}

export async function getUpload(user, uploadId) {
  return describe(await ownSession(user, uploadId));
}

/**
 * Bitta bo'lakni yozadi. Mijoz bo'lak qayerdan boshlanishini (offset) va uzunligini aytadi:
 * offset serverdagi holatga mos kelmasa — 409 va joriy holat qaytadi, mijoz shu joydan davom etadi
 */
export async function writeChunk(user, uploadId, { offset, length }, request) {
  const session = await ownSession(user, uploadId);
  const start = Number(offset);
  const expected = Number(length);
  if (start !== session.received || busy.has(session.id)) throw outOfOrder(session);
  if (!Number.isSafeInteger(expected) || expected <= 0 || expected > CHUNK_SIZE || start + expected > session.size) {
    throw new HttpError(400, 'Bo\'lak hajmi noto\'g\'ri', { code: 'chunk_size' });
  }

  busy.add(session.id);
  let written = 0;
  try {
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        written += chunk.length;
        callback(written > expected ? new HttpError(400, 'Bo\'lak hajmi noto\'g\'ri', { code: 'chunk_size' }) : null, chunk);
      },
    });
    try {
      await pipeline(request, counter, createWriteStream(partPath(session.id), { flags: 'r+', start }));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error.code === 'ENOENT') {
        await removeSession(session);
        throw new HttpError(404, 'Yuklash topilmadi yoki muddati o\'tgan. Videoni qaytadan tanlang');
      }
      // Internet uzilgan — bu oddiy holat, mijoz shu bo'lakni qayta yuboradi
      throw new HttpError(400, 'Bo\'lak uzilib qoldi');
    }
    if (written !== expected) throw new HttpError(400, 'Bo\'lak to\'liq kelmadi');
    session.received = start + expected;
    session.updatedAt = new Date().toISOString();
    await saveSession(session);
    return describe(session);
  } finally {
    busy.delete(session.id);
  }
}

export async function cancelUpload(user, uploadId) {
  const session = await ownSession(user, uploadId);
  if (busy.has(session.id)) throw outOfOrder(session);
  await removeSession(session);
}

/**
 * To'liq yuklangan videoni albom papkasiga ko'chiradi (bir zumda — bitta disk ichida rename).
 * multer faylidek obyekt qaytaradi: keyingi qadamlar (tekshirish, siqish) oddiy yuklash bilan bir xil
 */
export async function claimUpload(user, uploadId, albumId) {
  const session = await ownSession(user, uploadId);
  if (busy.has(session.id)) throw outOfOrder(session);
  if (session.received !== session.size) throw new HttpError(400, 'Video hali to\'liq yuklanmagan');
  const albumDir = path.join(UPLOADS_DIR, albumId);
  await fs.mkdir(albumDir, { recursive: true });
  const finalPath = path.join(albumDir, `video-${generateId()}.${session.extension}`);
  await fs.truncate(partPath(session.id), session.size);
  await fs.rename(partPath(session.id), finalPath);
  sessions.delete(session.id);
  await fs.rm(metaPath(session.id), { force: true });
  return { path: finalPath, originalname: session.name, size: session.size, mimetype: session.type };
}

/** 24 soatdan beri tegilmagan yuklashlar va holati yo'q yetim fayllar o'chiriladi */
export async function cleanupStaleUploads() {
  await loadSessions();
  const now = Date.now();
  for (const session of [...sessions.values()]) {
    if (!busy.has(session.id) && now - Date.parse(session.updatedAt) > SESSION_TTL_MS) await removeSession(session);
  }
  for (const name of await fs.readdir(INCOMING_DIR).catch(() => [])) {
    const id = name.split('.')[0];
    if (sessions.has(id)) continue;
    const file = path.join(INCOMING_DIR, name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat && now - stat.mtimeMs > ORPHAN_TTL_MS) await fs.rm(file, { force: true }).catch(() => {});
  }
}

export function startUploadJanitor() {
  const run = () => cleanupStaleUploads().catch((error) => console.error('Eski yuklashlarni tozalab bo\'lmadi:', error.message));
  run();
  setInterval(run, ORPHAN_TTL_MS).unref();
}
