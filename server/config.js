import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

const X264_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];

function numberInRange(rawValue, fallback, min, max) {
  const number = Number(rawValue);
  return Number.isFinite(number) && rawValue !== '' && number >= min && number <= max ? number : fallback;
}

export const PORT = Number(process.env.PORT) || 3000;
// Serverda 127.0.0.1 qo'yiladi — port faqat nginx orqali ochiq bo'lsin
export const HOST = process.env.HOST || '0.0.0.0';
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// Bosh admin shu login va ADMIN_PASSWORD bilan kiradi; fotograflar email bilan ro'yxatdan o'tadi
export const ADMIN_LOGIN = (process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase();
/**
 * Kirish tokenlarini imzolash kaliti. Berilmasa — tasodifiy kalit yaratilib data/session-secret da saqlanadi
 * (server qayta ishga tushsa ham hamma kirgan holda qoladi). Admin parolidan hosil qilinmaydi: aks holda istalgan
 * fotograf tokeni orqali admin parolini oflayn tanlash mumkin bo'lardi
 */
function loadSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = path.join(ROOT_DIR, 'data', 'session-secret');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch {
    // Hali yaratilmagan — pastda yaratiladi
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
export const SESSION_SECRET = loadSessionSecret();
// Oxiridagi "/" olib tashlanadi, aks holda QR havolada "//view" paydo bo'ladi
export const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
// Bitta video uchun maksimal hajm. Brauzer uni bo'laklab yuklaydi — nginx'ning bitta so'rov chegarasi xalaqit bermaydi
export const MAX_VIDEO_MB = Number(process.env.MAX_VIDEO_MB) || 1000;
// Bitta albom (bitta QR) ga nechtagacha rasm + video: maktab sinfi uchun yetarli, telefon esa hammasini taniy oladi
export const MAX_PAGES_PER_ALBUM = numberInRange(process.env.MAX_PAGES_PER_ALBUM, 100, 1, 300);
// O'chirilgan albom, rasm va hisob shuncha kun savatda turadi (admin tiklay oladi), keyin butunlay o'chadi
export const TRASH_DAYS = numberInRange(process.env.TRASH_DAYS, 30, 1, 365);

// ---------- Xat yuborish (parolni tiklash kodi) ----------
// Gmail: SMTP_USER — nextlabeluz@gmail.com, SMTP_PASS — Google "Ilova paroli" (16 belgi; bo'shliqlar olib tashlanadi).
// Faqat serverdagi .env da turadi. Berilmasa — "Parolni unutdingizmi?" admin bilan bog'lanishni ko'rsatadi
export const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
export const SMTP_PORT = numberInRange(process.env.SMTP_PORT, 465, 1, 65535);
export const SMTP_USER = (process.env.SMTP_USER || '').trim();
export const SMTP_PASS = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
export const MAIL_FROM_NAME = process.env.MAIL_FROM_NAME || 'NEXTLABEL';

export const DATA_FILE = path.join(ROOT_DIR, 'data', 'db.json');
// Ko'rishlar statistikasi alohida faylda: har bir skanerlashda asosiy bazani qayta yozmaslik uchun
export const STATS_FILE = path.join(ROOT_DIR, 'data', 'stats.json');
export const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
// Siqilayotgan vaqtinchalik fayllar. Nuqta bilan boshlangani uchun /uploads orqali ochiq berilmaydi,
// uploads ichida bo'lgani uchun tayyor fayl albom papkasiga bir zumda (rename) ko'chiriladi
export const PROCESSING_DIR = path.join(UPLOADS_DIR, '.processing');
// Bo'laklab yuklanayotgan videolar — xuddi shu sabab bilan uploads ichida va nuqta bilan
export const INCOMING_DIR = path.join(UPLOADS_DIR, '.incoming');
// Studiya logotiplari (ko'ruvchi sahifada va QR kodda ko'rinadi)
export const BRAND_DIR = path.join(UPLOADS_DIR, 'brand');
// To'lov cheklari — maxfiy (karta, summa): ochiq /uploads da emas, faqat admin API orqali beriladi
export const RECEIPTS_DIR = path.join(ROOT_DIR, 'data', 'receipts');

// ---------- Video siqish (FFmpeg) ----------
// Bo'sh qolsa: npm paketidagi (ffmpeg-static, @ffprobe-installer) yoki tizimdagi ffmpeg ishlatiladi
export const FFMPEG_PATH = process.env.FFMPEG_PATH || '';
export const FFPROBE_PATH = process.env.FFPROBE_PATH || '';
// Kichikroq CRF = sifatliroq va kattaroq fayl. 24 — 720p30 AR video uchun (telefonda surat ustida, ekranning bir qismida):
// o'lchangan SSIM 0,971, CRF 22 ga nisbatan fayl ~40% kichik — bir vaqtda ko'p mijoz ko'rganda server va internet yengil.
// Sifat muhimroq bo'lsa .env da VIDEO_CRF=22
export const VIDEO_CRF = numberInRange(process.env.VIDEO_CRF, 24, 16, 28);
// "medium" — "slow" dan ~2 baravar tez (server yuklamasi kam), bitreyt shifti bilan fayl hajmi deyarli bir xil.
// Server bo'sh bo'lsa va fayl yanada kichik bo'lsin desangiz — "slow"
export const VIDEO_PRESET = X264_PRESETS.includes(process.env.VIDEO_PRESET) ? process.env.VIDEO_PRESET : 'medium';
// Uzun tomoni shundan katta video kichraytiriladi: 1280 — 4K/1080p → 720p. AR video telefon ekranining bir qismida
// (surat ustida) — 720p yetarli. 1080p60 video (9 Mbit/s) AQSh serveridan O'zbekistondagi telefonga oqib ulgurmay
// qotardi; 720p30 ~3–4 baravar yengil, siqish ham tezroq tugaydi. 0 — o'lcham hech qachon o'zgartirilmaydi
export const VIDEO_MAX_SIDE = numberInRange(process.env.VIDEO_MAX_SIDE, 1280, 0, 8192);
