import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { ADMIN_PASSWORD, HOST, PORT, PUBLIC_DIR, TRASH_DAYS, UPLOADS_DIR } from './config.js';
import { compressJson, compressStatic } from './middleware/compression.js';
import { shield } from './middleware/shield.js';
import { fileSizeLimitMb } from './middleware/upload.js';
import adminRoutes from './routes/admin-routes.js';
import authRoutes from './routes/auth-routes.js';
import cabinetRoutes from './routes/cabinet-routes.js';
import publicRoutes from './routes/public-routes.js';
import { purgeExpiredAccounts } from './services/account-service.js';
import { purgeExpiredTrash } from './services/album-service.js';
import { startUploadJanitor } from './services/chunked-upload-service.js';
import { detectFfmpeg } from './services/ffmpeg.js';
import { resumeMarkerBuilds, stopMarkerBuilder } from './services/marker-builder.js';
import { dropRejectedPlatformQrLogo } from './services/qr-cleanup.js';
import { flushStats, removeAlbumStats } from './services/stats-service.js';
import { resumeVideoProcessing, stopVideoProcessing } from './services/video-processor.js';
import { translateError } from './utils/error-i18n.js';
import { HttpError } from './utils/http-error.js';

if (!ADMIN_PASSWORD) {
  console.error('ADMIN_PASSWORD o\'rnatilmagan. .env.example faylidan nusxa olib .env yarating.');
  process.exit(1);
}

const app = express();
// Faqat shu serverdagi nginx ishonchli: mijoz IP si nginx qo'shgan oxirgi yozuvdan olinadi. `true` bo'lsa,
// soxta X-Forwarded-For sarlavhasi bilan har urinishda IP ni almashtirib, parol terish cheklovini aylanib o'tish mumkin edi
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
// Botlar va so'rovlar oqimidan himoya — hamma narsadan oldin: to'xtatilgan so'rov boshqa ish boshlamaydi
app.use(shield);

// Xavfsizlik sarlavhalari: sayt boshqa sayt ichiga (iframe) qo'yib aldab bostirilmasin, brauzer fayl turini taxmin
// qilmasin (yuklangan fayl hech qachon sahifa bo'lib ochilmasin), sayt doim https orqali ochilsin
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Strict-Transport-Security': 'max-age=15552000',
  });
  // Mijozlar albomi, ularning rasm-videolari va API qidiruv tizimlarida chiqmasin (robots.txt ni hurmat qilmaydiganlar uchun ham)
  if (/^\/(?:api|uploads|view)\//.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use('/api', compressJson);
app.use('/api/auth', authRoutes);
app.use('/api/cabinet', cabinetRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);

// AR marker fayli katta (har bir rasm ~0,8 MB): brauzer qo'llasa oldindan siqilgan .br nusxasi beriladi —
// 40 rasmli albomda QR ochilganda telefon ~30 MB o'rniga ~12 MB yuklaydi
app.get('/uploads/:albumId/:file', async (req, res, next) => {
  const { albumId, file } = req.params;
  if (!/^[\w-]+$/.test(albumId) || !/^[\w-]+\.mind$/.test(file) || !req.acceptsEncodings('br')) {
    next();
    return;
  }
  const compressed = path.join(UPLOADS_DIR, albumId, `${file}.br`);
  try {
    await fs.access(compressed);
  } catch {
    next();
    return;
  }
  res.set({ 'Content-Encoding': 'br', 'Content-Type': 'application/octet-stream', Vary: 'Accept-Encoding' });
  res.sendFile(compressed, { maxAge: '30d', immutable: true }, (error) => {
    if (!error || res.headersSent) return;
    // Siqilgan nusxa o'qilmasa — oddiy fayl beriladi, "br" belgisi unga yopishib qolmasin
    res.removeHeader('Content-Encoding');
    res.removeHeader('Vary');
    next();
  });
});
// Fayl nomlari tasodifiy va o'zgarmas — uzoq keshlash xavfsiz.
// express.static Range so'rovlarini qo'llaydi, video telefonda bo'laklab yuklanadi.
// dotfiles: 'ignore' — siqilayotgan yarim tayyor fayllar (uploads/.processing) tashqariga berilmaydi
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '30d', immutable: true, dotfiles: 'ignore' }));
// three.js va MindAR — versiya papka nomida, fayl hech qachon o'zgarmaydi: telefon bir marta yuklab, keshdan oladi.
// JS/CSS/HTML siqilib beriladi (compressStatic), rasm va boshqalar — express.static
app.use('/vendor', compressStatic(path.join(PUBLIC_DIR, 'vendor'), { cacheControl: 'public, max-age=31536000, immutable' }));
app.use('/vendor', express.static(path.join(PUBLIC_DIR, 'vendor'), { maxAge: '365d', immutable: true }));
app.use(compressStatic(PUBLIC_DIR));
app.use(express.static(PUBLIC_DIR));

app.get('/view/:albumId', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'view', 'index.html'));
});
app.get('/', (_req, res) => res.redirect('/admin/'));

app.use('/api', (req, res) => {
  res.status(404).json({ error: translateError('Bunday API manzil yo\'q', req.get('x-lang')) });
});

// Markaziy xato ishlovchisi: Express 5 async xatolarni ham shu yerga yuboradi
app.use((error, req, res, next) => {
  // Javob yozila boshlagan bo'lsa — Express o'zi ulanishni yopadi
  if (res.headersSent) {
    next(error);
    return;
  }
  // Kabinet tanlagan til (X-Lang: uz | ru | en): xabar shu tilga o'giriladi, details va kodlar o'zgarmaydi
  const lang = req.get('x-lang');
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? `Fayl juda katta (maksimal ${fileSizeLimitMb(error.field)} MB)`
      : `Yuklashda xatolik: ${error.message}`;
    res.status(400).json({ error: translateError(message, lang) });
    return;
  }
  const status = error.status || 500;
  // 503 "server band" — kutilgan holat (bot oqimida minglab bo'ladi), jurnalni to'ldirmasin
  if (status >= 500 && status !== 503) console.error(`${req.method} ${req.originalUrl}:`, error);
  // HttpError xabari ataylab yozilgan (masalan, "ffmpeg topilmadi") — ko'rsatiladi; kutilmagan xatoning ichki tafsiloti yashiriladi
  const message = error instanceof HttpError || status < 500 ? error.message : 'Serverda xatolik yuz berdi';
  // Mijoz uzilgan bo'lsa (masalan, bo'lak yuborilayotganda internet o'chgan) javob yozishning hojati yo'q
  if (!res.socket || res.socket.destroyed) return;
  res.status(status).json({ error: translateError(message, lang), ...(error instanceof HttpError ? error.details : undefined) });
});

const ffmpeg = await detectFfmpeg();
if (ffmpeg.available) {
  console.log(`FFmpeg ${ffmpeg.version}: video siqish yoqilgan${ffmpeg.canToneMap ? '' : ' (HDR rang moslash filtri yo\'q)'}`);
} else {
  console.warn(`FFmpeg ishlamayapti (${ffmpeg.reason}) — videolar siqilmasdan saqlanadi`);
}
// Server to'xtab qolgan paytda siqilayotgan videolar qaytadan navbatga qo'yiladi
await resumeVideoProcessing().catch((error) => console.error('Video navbatini tiklab bo\'lmadi:', error));
// Markeri tayyor bo'lmay qolgan albomlar (brauzer yopilgan va h.k.) — server o'zi tayyorlaydi, QR "tayyor emas"da qolmaydi
// (MARKER_RESUME=0 — lokal sinovlarda: yuzlab test albomi fonda ishlanmasin)
if (process.env.MARKER_RESUME !== '0') {
  resumeMarkerBuilds().catch((error) => console.error('Markerlar navbatini tiklab bo\'lmadi:', error));
}
// Tashlab ketilgan yarim yuklashlar 24 soatdan keyin o'chadi
startUploadJanitor();
// Bir martalik: rad etilgan platforma QR logotipi (to'liq NEXTLABEL yozuvli) qolgan albomlar N belgisiga qaytadi
await dropRejectedPlatformQrLogo()
  .then((count) => { if (count) console.log(`QR: ${count} ta albom o'rtasi yana N belgisi`); })
  .catch((error) => console.error('Eski QR logotipini tozalab bo\'lmadi:', error));

// Savat: o'chirilgan albom, rasm va hisoblar TRASH_DAYS kundan keyin butunlay o'chadi (shu muddatgacha admin tiklay oladi)
async function cleanTrash() {
  try {
    const { albums, pages } = await purgeExpiredTrash(TRASH_DAYS);
    for (const albumId of albums) await removeAlbumStats(albumId);
    const accounts = await purgeExpiredAccounts(TRASH_DAYS);
    if (albums.length || pages || accounts) console.log(`Savat tozalandi: ${albums.length} albom, ${pages} rasm, ${accounts} hisob`);
  } catch (error) {
    console.error('Savatni tozalashda xatolik:', error.message);
  }
}
cleanTrash();
setInterval(cleanTrash, 6 * 60 * 60 * 1000).unref();

const server = app.listen(PORT, HOST, () => {
  console.log(`Nextlabel serveri ishga tushdi: http://${HOST}:${PORT}/admin/`);
});
// Sarlavhalarni sekin-sekin yuborib ulanishni band qiladigan botlar 20 soniyada uziladi (nginx sarlavhani bir zumda
// uzatadi). So'rov tanasiga Node odatiy 5 daqiqasi qoladi — 8 MB video bo'lagi sekin internetda ham sig'adi
server.headersTimeout = 20_000;

// Kutilmagan (ushlanmagan) Promise xatosi butun serverni yiqitmasin — jurnalga yoziladi, qolgan so'rovlar ishlayveradi
process.on('unhandledRejection', (reason) => {
  console.error('Ushlanmagan xato:', reason);
});

// pm2 restart/stop: ffmpeg yetim jarayon bo'lib qolmasin — to'xtatamiz, siqish keyingi ishga tushishda davom etadi.
// Xotiradagi statistika ham diskka yoziladi
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopMarkerBuilder();
    Promise.allSettled([
      stopVideoProcessing().catch((error) => console.error('Video navbatini to\'xtatishda xatolik:', error)),
      flushStats(),
    ]).finally(() => process.exit(0));
  });
}
