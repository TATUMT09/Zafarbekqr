import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { BRAND_DIR, MAX_VIDEO_MB, RECEIPTS_DIR, UPLOADS_DIR } from '../config.js';
import { HttpError } from '../utils/http-error.js';
import { generateId } from '../utils/ids.js';

export { relativeUploadPath } from '../utils/paths.js';

const ALLOWED_TYPES = {
  image: { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' },
  video: { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' },
  // Bitta rasmning markeri (albom fayli serverda ulardan yig'iladi)
  target: { 'application/octet-stream': '.mind' },
  // Maska brauzerda shaffof PNG ga keltirib yuboriladi
  mask: { 'image/png': '.png' },
  logo: { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' },
  // To'lov cheki: skrinshot (brauzer JPEG ga keltiradi) yoki bank ilovasidan PDF
  receipt: { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' },
};

const SMALL_FILE_MB = 5;
const RECEIPT_FILE_MB = 10;

function fileFilter(_req, file, callback) {
  const allowed = ALLOWED_TYPES[file.fieldname];
  if (!allowed || !allowed[file.mimetype]) {
    callback(new HttpError(400, file.fieldname === 'receipt'
      ? 'Chek rasm (JPG, PNG) yoki PDF bo\'lishi kerak'
      : `Fayl turi qo'llab-quvvatlanmaydi: ${file.fieldname} (${file.mimetype})`));
    return;
  }
  callback(null, true);
}

function diskStorage(directoryFor, prefixFor) {
  return multer.diskStorage({
    destination(req, file, callback) {
      const directory = directoryFor(req, file);
      fs.mkdir(directory, { recursive: true }, (error) => callback(error, directory));
    },
    filename(req, file, callback) {
      callback(null, `${prefixFor(req, file)}-${generateId()}${ALLOWED_TYPES[file.fieldname][file.mimetype]}`);
    },
  });
}

// req.album oldingi middleware'da (loadAlbum) o'rnatiladi — fayllar albom papkasiga tushadi
const albumDirectory = (req) => path.join(UPLOADS_DIR, req.album.id);

const uploader = multer({
  storage: diskStorage(albumDirectory, (_req, file) => file.fieldname),
  fileFilter,
  // Brauzerlar fayl nomini UTF-8 da yuboradi. Standart latin1 kirill/o'zbekcha nomlarni buzadi,
  // nom esa bazaga videoning asl nomi sifatida yoziladi
  defParamCharset: 'utf8',
  // Matn maydonlari ham cheklangan: bitta so'rovda yuzlab MB lik maydonlar bilan xotira to'ldirilmasin
  limits: { fileSize: MAX_VIDEO_MB * 1024 * 1024, files: 2, fields: 20, fieldSize: 64 * 1024, parts: 24 },
});

// Maska va logotiplar — kichik rasmlar, alohida chegara bilan
const BRAND_FIELDS = { logo: (req) => `logo-${req.user.id}` };
const smallUploader = multer({
  storage: diskStorage(
    (req, file) => (BRAND_FIELDS[file.fieldname] ? BRAND_DIR : albumDirectory(req)),
    (req, file) => (BRAND_FIELDS[file.fieldname]?.(req) ?? file.fieldname),
  ),
  fileFilter,
  limits: { fileSize: SMALL_FILE_MB * 1024 * 1024, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 22 },
});

export const uploadPageFiles = uploader.fields([
  { name: 'image', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]);

// Cheklar data/receipts ga tushadi — u papka statik berilmaydi
const receiptUploader = multer({
  storage: diskStorage(() => RECEIPTS_DIR, (req) => `receipt-${req.user.id}`),
  fileFilter,
  limits: { fileSize: RECEIPT_FILE_MB * 1024 * 1024, files: 1, fields: 10 },
});

export const uploadMaskFile = smallUploader.single('mask');
export const uploadLogoFile = smallUploader.single('logo');
export const uploadPageTargetFile = smallUploader.single('target');
export const uploadReceiptFile = receiptUploader.single('receipt');

/** Fayl hajmi chegarasi xabari uchun: video — MAX_VIDEO_MB, kichik rasmlar — 5 MB, chek — 10 MB */
export function fileSizeLimitMb(field) {
  if (field === 'receipt') return RECEIPT_FILE_MB;
  return ['mask', 'logo', 'target'].includes(field) ? SMALL_FILE_MB : MAX_VIDEO_MB;
}

// Fayl boshidagi belgi: brauzer aytgan tur haqiqatmi (rasm nomi ostida HTML yoki boshqa fayl yuborilmasin)
const SIGNATURES = {
  'image/jpeg': (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff,
  'image/png': (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (head) => head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP',
  'application/pdf': (head) => head.toString('latin1', 0, 5) === '%PDF-',
};

/** Fayl boshidagi 16 bayt — butun faylni xotiraga o'qimasdan */
async function readHead(filePath) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const head = Buffer.alloc(16);
    const { bytesRead } = await handle.read(head, 0, 16, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Yuklangan rasm haqiqatan rasm ekanini tekshiradi (rasm nomi ostida boshqa fayl kelmasin) */
export async function verifyImageFile(file) {
  const head = await readHead(file.path);
  if (head.length < 12 || !SIGNATURES[file.mimetype]?.(head)) {
    throw new HttpError(400, 'Fayl buzilgan yoki rasm emas');
  }
}

// Albom sahifasining rasmi (marker shundan tayyorlanadi): telefon kamerasi surati ham bemalol sig'adi
const PAGE_IMAGE_MB = 30;

/** Sahifa rasmi: o'lchami (video bilan bir so'rovda kelgani uchun multer umumiy chegarasi katta) va haqiqiy rasm ekani */
export async function verifyPageImage(file) {
  if (file.size > PAGE_IMAGE_MB * 1024 * 1024) throw new HttpError(400, `Rasm juda katta (maksimal ${PAGE_IMAGE_MB} MB)`);
  await verifyImageFile(file);
}

/**
 * Yuklangan chek haqiqatan rasm yoki PDF ekanini tekshiradi. Qaytaradi: fayl xeshi — bitta chek bilan
 * ikki marta balans to'ldirilmasin (adashib ham, ataylab ham)
 */
export async function verifyReceiptFile(file) {
  const content = await fs.promises.readFile(file.path);
  if (content.length < 12 || !SIGNATURES[file.mimetype]?.(content.subarray(0, 16))) {
    throw new HttpError(400, 'Chek fayli buzilgan yoki rasm emas');
  }
  return crypto.createHash('sha256').update(content).digest('hex');
}
