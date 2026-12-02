import fs from 'node:fs/promises';
import { Router } from 'express';
import QRCode from 'qrcode';
import { MAX_PAGES_PER_ALBUM, PUBLIC_URL } from '../config.js';
import { ADMIN_ID } from '../db/database.js';
import * as userRepository from '../db/user-repository.js';
import { requirePasswordOk, requireUser } from '../middleware/auth.js';
import {
  relativeUploadPath, uploadMaskFile, uploadPageFiles, uploadPageTargetFile, uploadReceiptFile,
  verifyImageFile, verifyPageImage, verifyReceiptFile,
} from '../middleware/upload.js';
import * as albumService from '../services/album-service.js';
import * as billingService from '../services/billing-service.js';
import * as chunkedUploads from '../services/chunked-upload-service.js';
import * as markerBuilder from '../services/marker-builder.js';
import * as messageService from '../services/message-service.js';
import * as profileService from '../services/profile-service.js';
import * as statsService from '../services/stats-service.js';
import * as videoProcessor from '../services/video-processor.js';
import { HttpError } from '../utils/http-error.js';

/** Fotograf (yoki admin) kabineti: o'z albomlari, balans va to'ldirish so'rovlari */
const router = Router();
// QR atrofidagi bo'sh chet (nuqta hisobida)
const QR_MARGIN = 2;
// Xato tuzatish Q (25%): o'rtadagi N ostidagi ~7% nuqtalar va xira kamera xatolari uchun yetadi. H ga nisbatan QR
// siyrakroq (38 belgili havolada 37 emas, 33 nuqta) — bir xil o'lchamda chop etilganda nuqtalar ~11% katta,
// arzon telefonning xira kamerasi ham o'qiydi
const QR_ERROR_LEVEL = 'Q';
router.use(requireUser, requirePasswordOk);

/** Fotograf faqat o'z albomiga kira oladi; boshqasinikiga "topilmadi" (borligini ham bildirmaymiz) */
async function loadAlbum(req, _res, next) {
  const album = await albumService.getAlbumOrFail(req.params.albumId);
  if (req.user.role !== 'admin' && album.ownerId !== req.user.id) throw new HttpError(404, 'Albom topilmadi');
  req.album = album;
  next();
}

async function ownerNames() {
  const users = await userRepository.listUsers();
  return new Map([[ADMIN_ID, 'Admin'], ...users.map((user) => [user.id, user.name])]);
}

function albumResponse(album, names, views) {
  // O'chirilgan rasmlar fotografga ko'rinmaydi — ular admin "O'chirilganlar" bo'limida
  const { deletedPages, trash, ...visible } = album;
  return {
    ...visible,
    // Har bir rasmning to'lov holati: aktiv albomga keyin qo'shilganlari o'z testida bo'ladi
    pages: album.pages.map((page) => ({ ...page, billing: billingService.pageBilling(album, page) })),
    billingStatus: billingService.albumBilling(album),
    // Brauzer faqat shu rasmlarning markerini tayyorlaydi — qolganlari serverda bor
    pendingMarkers: albumService.pagesNeedingMarkers(album),
    // Telefondan yuklanganda markerlarni server tayyorlaydi: navbatda / tayyorlanmoqda (nechtasi tayyor) / xato
    markerBuild: markerBuilder.buildStatus(album.id),
    maxPages: MAX_PAGES_PER_ALBUM,
    ...(names ? { ownerName: names.get(album.ownerId) || '—' } : {}),
    ...(views ? { views } : {}),
  };
}

/** Validatsiya xatosida diskka tushib qolgan fayllarni tozalaydi */
async function discardUploadedFiles(req) {
  const files = [req.file, ...Object.values(req.files || {}).flat()].filter(Boolean);
  await Promise.all(files.map((file) => fs.rm(file.path, { force: true }).catch((error) => {
    console.error('Vaqtinchalik faylni o\'chirib bo\'lmadi:', file.path, error.message);
  })));
}

function viewerUrl(req, albumId) {
  const baseUrl = PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  return `${baseUrl}/view/${albumId}`;
}

router.get('/albums', async (req, res) => {
  const albums = await albumService.listAlbumsFor(req.user);
  const names = req.user.role === 'admin' ? await ownerNames() : null;
  // Ko'rishlar statistikasi faqat admin uchun — fotografga kerak emas
  const views = req.user.role === 'admin' ? await statsService.getSummaries(albums.map((album) => album.id)) : {};
  res.json(albums.map((album) => albumResponse(album, names, views[album.id])));
});

router.post('/albums', async (req, res) => {
  res.status(201).json(albumResponse(await albumService.createAlbum(req.body?.title, req.user)));
});

router.get('/albums/:albumId', loadAlbum, async (req, res) => {
  res.json(albumResponse(req.album, req.user.role === 'admin' ? await ownerNames() : null));
});

/** Albom nomi (QR dizayni qat'iy — rangi o'zgarmaydi, qrStyle yuborilsa e'tiborga olinmaydi) */
router.patch('/albums/:albumId', loadAlbum, async (req, res) => {
  const { title } = req.body || {};
  res.json(albumResponse(await albumService.updateAlbum(req.album.id, { title })));
});

// Fotograf uchun albom yo'qoladi (QR ham ochilmaydi), lekin savatga tushadi — adashib o'chirilsa admin tiklaydi
router.delete('/albums/:albumId', loadAlbum, async (req, res) => {
  await videoProcessor.cancelVideoJobs({ albumId: req.album.id });
  await albumService.trashAlbum(req.album.id, { deletedBy: req.user.id });
  res.status(204).end();
});

/** Bitta QR 100 tagacha — joy qolmagan bo'lsa fayllar yuklanmasdan oldinoq rad etiladi */
function checkPageSlot(req, _res, next) {
  albumService.assertPageSlot(req.album);
  next();
}

/**
 * Video ikki yo'l bilan keladi: bo'laklab oldindan yuklangan (videoUploadId — 1000 MB gacha, uzilsa davom etadi)
 * yoki shu so'rovning o'zida (kichik fayllar va eski mijozlar uchun)
 */
router.post('/albums/:albumId/pages', loadAlbum, checkPageSlot, uploadPageFiles, async (req, res) => {
  const image = req.files?.image?.[0];
  let video = req.files?.video?.[0];
  let claimedVideo = null;
  try {
    if (!image) throw new HttpError(400, 'Rasm va video ikkalasi ham kerak');
    await verifyPageImage(image);
    if (!video && req.body.videoUploadId) {
      claimedVideo = await chunkedUploads.claimUpload(req.user, req.body.videoUploadId, req.album.id);
      video = claimedVideo;
    }
    if (!video) throw new HttpError(400, 'Rasm va video ikkalasi ham kerak');
    // Buzilgan fayl shu yerda rad etiladi; sahifa darhol asl video bilan ishlaydi, siqish fonda o'zi boradi
    const videoInfo = await videoProcessor.describeUploadedVideo(req.album.id, video);
    // Aktiv albomga qo'shilgan rasm darhol pullik emas: u ham test muddati bilan ishlaydi, keyin alohida aktivlashtiriladi
    const page = await albumService.addPage(req.album, {
      imagePath: relativeUploadPath(image),
      videoPath: relativeUploadPath(video),
      width: req.body.width,
      height: req.body.height,
      title: req.body.title,
      videoInfo,
      testUntil: await billingService.newPageTestUntil(req.album),
    });
    if (videoInfo.status === 'queued') videoProcessor.enqueueVideo(req.album.id, page.id);
    // Telefon markerni o'zi tayyorlamaydi — ilova shu zahoti yopilsa ham server tayyorlab qo'yadi. Kompyuter brauzeri
    // o'zi tayyorlaydi; tayyorlamay qolsa (oyna yopilgan) — server biroz kutib o'zi tayyorlaydi
    if (req.body.serverMarkers === '1') markerBuilder.requestBuild(req.album);
    else markerBuilder.requestBuildLater(req.album.id);
    res.status(201).json({ ...page, billing: billingService.pageBilling(req.album, page) });
  } catch (error) {
    await discardUploadedFiles(req);
    if (claimedVideo) await fs.rm(claimedVideo.path, { force: true }).catch(() => {});
    throw error;
  }
});

/**
 * "O'zgartirish": rasm va/yoki video almashtiriladi (bittasi yetarli). Yangisi yangi rasm hisoblanadi — aktiv albomda
 * test bilan boshlanadi va keyin aktivlashtiriladi (1 N coin); eskisi savatga tushadi
 */
router.post('/albums/:albumId/pages/:pageId/replace', loadAlbum, uploadPageFiles, async (req, res) => {
  const image = req.files?.image?.[0];
  let video = req.files?.video?.[0];
  let claimedVideo = null;
  try {
    const oldPage = req.album.pages.find((page) => page.id === req.params.pageId);
    if (!oldPage) throw new HttpError(404, 'Sahifa topilmadi');
    if (image) await verifyPageImage(image);
    if (!video && req.body.videoUploadId) {
      claimedVideo = await chunkedUploads.claimUpload(req.user, req.body.videoUploadId, req.album.id);
      video = claimedVideo;
    }
    if (!image && !video) throw new HttpError(400, 'Yangi rasm yoki video tanlang');
    // Buzilgan video shu yerda rad etiladi — eski sahifaga tegilmaydi
    const videoInfo = video ? await videoProcessor.describeUploadedVideo(req.album.id, video) : null;
    const page = await albumService.replacePage(req.album, oldPage.id, {
      imagePath: image ? relativeUploadPath(image) : null,
      width: req.body.width,
      height: req.body.height,
      videoPath: video ? relativeUploadPath(video) : null,
      videoInfo,
      testUntil: await billingService.replacementTestUntil(req.album, oldPage),
      deletedBy: req.user.id,
    });
    // Eski sahifa savatda — uni siqish kerak emas; yangisining videosi navbatga
    await videoProcessor.cancelVideoJobs({ pageId: oldPage.id });
    if (page.videoInfo?.status === 'queued') videoProcessor.enqueueVideo(req.album.id, page.id);
    // Rasm o'zgarmagan bo'lsa marker tayyor — albom fayli darhol yig'iladi, QR kutmasdan yangi videoni ko'rsatadi
    const album = page.target ? await albumService.mergeTargets(req.album) : req.album;
    if (!page.target && req.body.serverMarkers === '1') markerBuilder.requestBuild(album);
    else if (!page.target) markerBuilder.requestBuildLater(album.id);
    res.json({ ...albumResponse(album), replacedPageId: page.id });
  } catch (error) {
    await discardUploadedFiles(req);
    if (claimedVideo) await fs.rm(claimedVideo.path, { force: true }).catch(() => {});
    throw error;
  }
});

router.patch('/albums/:albumId/pages/:pageId', loadAlbum, async (req, res) => {
  res.json(await albumService.updatePageSettings(req.album, req.params.pageId, req.body || {}));
});

router.post('/albums/:albumId/pages/:pageId/mask', loadAlbum, uploadMaskFile, async (req, res) => {
  try {
    if (!req.file) throw new HttpError(400, 'Maska rasmi yuborilmadi');
    await verifyImageFile(req.file);
    res.json(await albumService.setPageMaskImage(req.album, req.params.pageId, relativeUploadPath(req.file)));
  } catch (error) {
    await discardUploadedFiles(req);
    throw error;
  }
});

// Rasm albomdan chiqadi (QR markerlari serverda yangilanadi), lekin savatda turadi — admin tiklay oladi
router.delete('/albums/:albumId/pages/:pageId', loadAlbum, async (req, res) => {
  await videoProcessor.cancelVideoJobs({ pageId: req.params.pageId });
  res.json(albumResponse(await albumService.trashPage(req.album, req.params.pageId, { deletedBy: req.user.id })));
});

// Statistika faqat adminga ko'rinadi; fotograf QR ni yuklab olganda va mijoz skanerlaganda sanash davom etadi
router.get('/albums/:albumId/stats', loadAlbum, async (req, res) => {
  if (req.user.role !== 'admin') throw new HttpError(403, 'Statistika faqat admin uchun');
  res.json(await statsService.getAlbumStats(req.album.id));
});

/** "QR yuklab olish" va "Chop etish kartasi" bosilganda — Stories AR'dagi "Скачиваний" kabi */
router.post('/albums/:albumId/qr-downloads', loadAlbum, async (req, res) => {
  await statsService.recordQrDownload(req.album.id);
  res.status(204).end();
});

/** Brauzerda tayyorlangan bitta rasm markeri. ?merge=0 — bir nechtasi ketma-ket yuborilsa, albom fayli oxirida bir marta yig'iladi */
router.post('/albums/:albumId/pages/:pageId/target', loadAlbum, uploadPageTargetFile, async (req, res) => {
  if (!req.file) throw new HttpError(400, '.mind fayl yuborilmadi');
  try {
    await albumService.setPageTarget(req.album, req.params.pageId, relativeUploadPath(req.file));
  } catch (error) {
    await discardUploadedFiles(req);
    throw error;
  }
  const album = req.query.merge === '0' ? req.album : await albumService.mergeTargets(req.album);
  res.json(albumResponse(album));
});

/** Albomning umumiy marker fayli rasmlar markerlaridan qayta yig'iladi (brauzer hech narsa ishlamaydi) */
router.post('/albums/:albumId/targets/merge', loadAlbum, async (req, res) => {
  res.json(albumResponse(await albumService.mergeTargets(req.album)));
});

/** Telefon kabineti: markeri yo'q rasmlarni server tayyorlaydi (fonda). Tayyorlanadigan rasm bo'lmasa — fayl yig'iladi */
router.post('/albums/:albumId/targets/build', loadAlbum, async (req, res) => {
  const queued = markerBuilder.requestBuild(req.album);
  res.json(albumResponse(queued ? req.album : await albumService.mergeTargets(req.album)));
});


router.get('/albums/:albumId/qr', loadAlbum, async (req, res) => {
  const url = viewerUrl(req, req.album.id);
  // Qora-oq (oldin rang tanlangan eski albomda — o'sha rang). Bosmaga chiqarish uchun katta PNG, xato tuzatish
  // QR_ERROR_LEVEL — o'rtadagi N belgisi ostidagi nuqtalar olinsa ham telefon QR ni o'qiydi
  const style = albumService.qrStyleOf(req.album);
  const qrDataUrl = await QRCode.toDataURL(url, {
    width: 1024,
    margin: QR_MARGIN,
    errorCorrectionLevel: QR_ERROR_LEVEL,
    color: { dark: `${style.dark}ff`, light: style.light === 'transparent' ? '#ffffff00' : `${style.light}ff` },
  });
  // QR dizayni qat'iy: o'rtada hamma uchun NEXTLABEL N (brauzer qo'yadi; fotograf logotipi yo'q), uning tagida albom
  // raqami — "№" siz (foydalanuvchi talabi, 2026-10-28).
  // logoUrl — faqat oldin logotip muzlatilgan eski albomlarda (chop etilgani bilan bir xil qolsin).
  // QR qaysi albomni ochishini faqat havola (url) belgilaydi — albomlar bir-biri bilan adashmaydi
  res.json({
    url,
    qrDataUrl,
    style,
    number: req.album.number || null,
    logoUrl: req.album.qrLogo ? albumService.uploadUrl(req.album.qrLogo) : null,
    // Nuqtalar to'ri: o'rtadagi belgi ostidan butun nuqtalar olinadi — chetida yarim kesilgan nuqta qolmaydi
    modules: QRCode.create(url, { errorCorrectionLevel: QR_ERROR_LEVEL }).modules.size,
    margin: QR_MARGIN,
  });
});

router.post('/albums/:albumId/activate', loadAlbum, async (req, res) => {
  const album = await billingService.activateAlbum(req.album);
  const owner = await userRepository.findUserById(album.ownerId);
  res.json({ album: albumResponse(album), balance: owner?.balance ?? 0 });
});

// ---------- Katta videolarni bo'laklab yuklash ----------

router.post('/uploads', async (req, res) => {
  res.status(201).json(await chunkedUploads.createUpload(req.user, req.body || {}));
});

router.get('/uploads/:uploadId', async (req, res) => {
  res.json(await chunkedUploads.getUpload(req.user, req.params.uploadId));
});

// Tana — bo'lakning o'zi (application/octet-stream), JSON emas
router.put('/uploads/:uploadId', async (req, res) => {
  const { offset, length } = req.query;
  res.json(await chunkedUploads.writeChunk(req.user, req.params.uploadId, { offset, length }, req));
});

router.delete('/uploads/:uploadId', async (req, res) => {
  await chunkedUploads.cancelUpload(req.user, req.params.uploadId);
  res.status(204).end();
});

// ---------- Profil (ism, telefon) ----------
// Fotograf o'z brendini (nomi, havolasi, logotipi) qo'ya olmaydi (foydalanuvchi talabi): hamma joyda faqat NEXTLABEL

router.get('/profile', async (req, res) => {
  res.json(await profileService.getProfileView(req.user));
});

router.put('/profile', async (req, res) => {
  res.json(await profileService.updateProfile(req.user, req.body || {}));
});

// ---------- Admin xabarlari (fotograf o'qiydi) ----------

router.get('/messages', async (req, res) => {
  res.json(req.user.role === 'admin' ? [] : await messageService.listForUser(req.user));
});

// ids: o'qilgan xabarlar; berilmasa — hammasi
router.post('/messages/read', async (req, res) => {
  if (req.user.role !== 'admin') await messageService.markRead(req.user, req.body?.ids);
  res.status(204).end();
});

// ---------- Balans ----------

router.get('/billing', async (req, res) => {
  const settings = await billingService.getSettings();
  res.json({
    balance: req.user.balance ?? 0,
    testDays: settings.testDays,
    // Narxi belgilanmagan paket fotografga ko'rsatilmaydi
    packages: settings.packages.map((pack, index) => ({ ...pack, index })).filter((pack) => pack.price > 0),
    cardNumber: settings.cardNumber,
    cardHolder: settings.cardHolder,
    supportContact: settings.supportContact,
  });
});

router.get('/billing/transactions', async (req, res) => {
  res.json(await billingService.listUserTransactions(req.user.id));
});

router.get('/billing/topups', async (req, res) => {
  res.json((await billingService.listTopups({ userId: req.user.id })).map(billingService.publicTopup));
});

// Paket uchun so'rov chek bilan keladi (multipart); katta hajm so'rovi — chek'siz, oddiy JSON
router.post('/billing/topups', uploadReceiptFile, async (req, res) => {
  try {
    const receipt = req.file
      ? { name: req.file.filename, type: req.file.mimetype, size: req.file.size, sha256: await verifyReceiptFile(req.file) }
      : null;
    const topup = await billingService.createTopup(req.user, { ...(req.body || {}), receipt });
    res.status(201).json(billingService.publicTopup(topup));
  } catch (error) {
    await discardUploadedFiles(req);
    throw error;
  }
});

export default router;
