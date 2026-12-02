import path from 'node:path';
import { Router } from 'express';
import { ADMIN_LOGIN, RECEIPTS_DIR, TRASH_DAYS } from '../config.js';
import * as albumRepository from '../db/album-repository.js';
import * as userRepository from '../db/user-repository.js';
import { requireAdmin, requirePasswordOk, requireUser } from '../middleware/auth.js';
import { deleteAccount, purgeAccount, restoreAccount } from '../services/account-service.js';
import * as albumService from '../services/album-service.js';
import { publicUser, resetPassword } from '../services/auth-service.js';
import * as billingService from '../services/billing-service.js';
import * as messageService from '../services/message-service.js';
import { removeAlbumStats } from '../services/stats-service.js';
import { enqueueVideo } from '../services/video-processor.js';
import { HttpError } from '../utils/http-error.js';
import { cleanText } from '../utils/links.js';
import { uploadUrl } from '../utils/paths.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Bosh admin bo'limi: fotograflar, balans, to'lov so'rovlari va narx sozlamalari */
const router = Router();
router.use(requireUser, requirePasswordOk, requireAdmin);

async function loadUser(req, _res, next) {
  req.targetUser = await userRepository.findUserById(req.params.userId);
  if (!req.targetUser) throw new HttpError(404, 'Foydalanuvchi topilmadi');
  next();
}

router.get('/users', async (_req, res) => {
  const [users, albums] = await Promise.all([userRepository.listUsers(), albumRepository.listAlbums()]);
  res.json(users
    .map((user) => {
      const own = albums.filter((album) => album.ownerId === user.id);
      return {
        ...publicUser(user),
        blocked: Boolean(user.blocked),
        deleted: Boolean(user.deletedAt),
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt || null,
        albums: own.length,
        activeAlbums: own.filter((album) => billingService.albumBilling(album).state === 'active').length,
        photos: own.reduce((sum, album) => sum + album.pages.length, 0),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
});

router.post('/users/:userId/balance', loadUser, async (req, res) => {
  res.json(publicUser(await billingService.adjustBalance(req.targetUser, req.body || {})));
});

// Fotograf parolni unutganda: admin yangisini qo'yadi, fotograf keyingi kirishda uni o'zi almashtiradi
router.post('/users/:userId/password', loadUser, async (req, res) => {
  await resetPassword(req.targetUser, req.body?.password, { byAdmin: true });
  res.status(204).end();
});

/** Admin fotograf ma'lumotlarini tahrirlaydi (ism, telefon, email) va bloklaydi */
router.patch('/users/:userId', loadUser, async (req, res) => {
  const user = req.targetUser;
  if (user.deletedAt) throw new HttpError(409, 'O\'chirilgan hisob — avval uni tiklang');
  const body = req.body || {};
  if (body.name !== undefined) {
    const name = cleanText(body.name, 100);
    if (!name) throw new HttpError(400, 'Ism bo\'sh bo\'lmasin');
    user.name = name;
  }
  if (body.phone !== undefined) user.phone = cleanText(body.phone, 30);
  if (body.email !== undefined) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 200 || email === ADMIN_LOGIN) throw new HttpError(400, 'Email manzil noto\'g\'ri');
    const taken = await userRepository.findUserByEmail(email);
    if (taken && taken.id !== user.id) throw new HttpError(409, 'Bu email boshqa hisobda band');
    user.email = email;
  }
  if (body.blocked !== undefined) {
    user.blocked = Boolean(body.blocked);
    // Bloklanganda hamma kirishlari darhol bekor bo'ladi
    if (user.blocked) user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  }
  await userRepository.saveUser(user);
  res.json({ ...publicUser(user), blocked: Boolean(user.blocked) });
});

/** Fotograf haqida hammasi: albomlari (o'chirilganlari ham), balans tarixi va to'lov so'rovlari */
router.get('/users/:userId', loadUser, async (req, res) => {
  const user = req.targetUser;
  const albumSummary = (album) => ({
    id: album.id, number: album.number, title: album.title, pages: album.pages.length, createdAt: album.createdAt,
    billing: billingService.albumBilling(album), trash: album.trash || null,
  });
  const albums = (await albumRepository.listAlbums()).filter((album) => album.ownerId === user.id);
  const trashed = (await albumRepository.listTrashedAlbums()).filter((album) => album.ownerId === user.id);
  res.json({
    user: {
      ...publicUser(user), blocked: Boolean(user.blocked), deleted: Boolean(user.deletedAt), deletedAt: user.deletedAt || null,
      originalEmail: user.deletedInfo?.email || null, originalName: user.deletedInfo?.name || null,
      createdAt: user.createdAt, lastLoginAt: user.lastLoginAt || null,
    },
    albums: albums.map(albumSummary),
    trashedAlbums: trashed.map(albumSummary),
    transactions: (await billingService.listUserTransactions(user.id)).slice(0, 100),
    topups: (await billingService.listTopups({ userId: user.id })).map(billingService.publicTopup),
  });
});

/** Admin fotografni o'chiradi: fotograf uchun hammasi yo'qoladi, lekin TRASH_DAYS kun ichida tiklash mumkin */
router.delete('/users/:userId', loadUser, async (req, res) => {
  res.json(await deleteAccount(req.targetUser, { byAdmin: true }));
});

/** Butunlay o'chirish: hisob, albomlar (fayllari bilan), statistika, to'lovlar va cheklar — tiklab bo'lmaydi */
router.delete('/users/:userId/permanent', loadUser, async (req, res) => {
  res.json(await purgeAccount(req.targetUser));
});

router.post('/users/:userId/restore', loadUser, async (req, res) => {
  const { user, albums } = await restoreAccount(req.targetUser);
  for (const album of albums) resumeVideos(album);
  res.json({ user: publicUser(user), albums: albums.length });
});

/* ---------- O'chirilganlar (savat): fotograflar o'chirgan albom, rasm va hisoblar ---------- */

/** Tiklangan albom yoki rasmning to'xtatilgan video siqishi davom etadi */
function resumeVideos(album, pages = album.pages) {
  for (const page of pages) {
    if (['queued', 'processing'].includes(page.videoInfo?.status)) enqueueVideo(album.id, page.id);
  }
}

router.get('/trash', async (_req, res) => {
  const users = await userRepository.listUsers();
  const names = new Map(users.map((user) => [user.id, user.deletedInfo?.name || user.name]));
  const who = (id) => (id === 'admin' ? 'Admin' : names.get(id) || '—');
  const purgeAt = (deletedAt) => new Date(new Date(deletedAt).getTime() + TRASH_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const albums = (await albumRepository.listTrashedAlbums()).map((album) => ({
    id: album.id, number: album.number, title: album.title, ownerId: album.ownerId, ownerName: who(album.ownerId),
    pages: album.pages.length, cover: album.pages[0] ? uploadUrl(album.pages[0].image) : null,
    deletedAt: album.trash.deletedAt, deletedBy: who(album.trash.deletedBy), reason: album.trash.reason, purgeAt: purgeAt(album.trash.deletedAt),
    ownerDeleted: Boolean(users.find((user) => user.id === album.ownerId)?.deletedAt),
  }));
  const pages = (await albumRepository.listAlbums()).flatMap((album) => (album.deletedPages || []).map((page) => ({
    albumId: album.id, albumNumber: album.number, albumTitle: album.title, ownerName: who(album.ownerId),
    pageId: page.id, title: page.title || '', image: uploadUrl(page.image), reason: page.trash.reason || 'deleted',
    deletedAt: page.trash.deletedAt, deletedBy: who(page.trash.deletedBy), purgeAt: purgeAt(page.trash.deletedAt),
  })));
  const accounts = users.filter((user) => user.deletedAt && user.deletedInfo).map((user) => ({
    id: user.id, name: user.deletedInfo.name, email: user.deletedInfo.email, deletedAt: user.deletedAt,
    deletedBy: user.deletedBy === 'admin' ? 'Admin' : 'O\'zi', purgeAt: purgeAt(user.deletedAt),
    albums: albums.filter((album) => album.ownerId === user.id && album.reason === 'account').length,
  }));
  const byDate = (a, b) => b.deletedAt.localeCompare(a.deletedAt);
  res.json({ days: TRASH_DAYS, albums: albums.sort(byDate), pages: pages.sort(byDate), accounts: accounts.sort(byDate) });
});

router.post('/trash/albums/:albumId/restore', async (req, res) => {
  const trashed = await albumRepository.findTrashedAlbum(req.params.albumId);
  if (!trashed) throw new HttpError(404, 'O\'chirilgan albom topilmadi');
  const owner = await userRepository.findUserById(trashed.ownerId);
  if (owner?.deletedAt) throw new HttpError(409, 'Albom egasining hisobi o\'chirilgan — avval hisobni tiklang');
  const album = await albumService.restoreAlbum(trashed.id);
  resumeVideos(album);
  res.json({ id: album.id, title: album.title });
});

router.delete('/trash/albums/:albumId', async (req, res) => {
  if (!(await albumRepository.findTrashedAlbum(req.params.albumId))) throw new HttpError(404, 'O\'chirilgan albom topilmadi');
  await albumService.purgeAlbum(req.params.albumId);
  await removeAlbumStats(req.params.albumId);
  res.status(204).end();
});

router.post('/trash/pages/:albumId/:pageId/restore', async (req, res) => {
  const album = await albumService.getAlbumOrFail(req.params.albumId);
  const page = (album.deletedPages || []).find((item) => item.id === req.params.pageId);
  await albumService.restorePage(album, req.params.pageId);
  if (page) resumeVideos(album, [page]);
  res.json({ albumId: album.id });
});

router.delete('/trash/pages/:albumId/:pageId', async (req, res) => {
  const album = await albumService.getAlbumOrFail(req.params.albumId);
  await albumService.purgePage(album, req.params.pageId);
  res.status(204).end();
});

router.get('/topups', async (req, res) => {
  res.json((await billingService.listTopups({ status: req.query.status || undefined })).map(billingService.publicTopup));
});

// To'lov cheki faqat admin uchun: keshlanmaydi, brauzer turini o'zicha "taxmin" qilmaydi
router.get('/topups/:topupId/receipt', async (req, res) => {
  const receipt = await billingService.getTopupReceipt(req.params.topupId);
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
  res.type(receipt.type);
  res.sendFile(path.basename(receipt.name), { root: RECEIPTS_DIR }, (error) => {
    if (error && !res.headersSent) res.status(404).json({ error: 'Chek fayli topilmadi' });
  });
});

router.post('/topups/:topupId/approve', async (req, res) => {
  res.json(billingService.publicTopup(await billingService.decideTopup(req.params.topupId, { approve: true, photos: req.body?.photos })));
});

router.post('/topups/:topupId/reject', async (req, res) => {
  res.json(billingService.publicTopup(await billingService.decideTopup(req.params.topupId, { approve: false })));
});

// ---------- Xabarlar fotograflarga ----------

router.get('/messages', async (_req, res) => {
  res.json(await messageService.listSent());
});

// to: fotograf id si yoki 'all' (hammaga)
router.post('/messages', async (req, res) => {
  res.status(201).json(await messageService.sendMessage(req.body || {}));
});

router.delete('/messages/:messageId', async (req, res) => {
  await messageService.deleteMessage(req.params.messageId);
  res.status(204).end();
});

/** Sozlamalar (QR dizayni bu yerda yo'q — qat'iy; eski bazadagi qrBrand/qrLogo ko'rsatilmaydi) */
async function settingsView() {
  const { qrBrand, qrLogo, ...settings } = await billingService.getSettings();
  return settings;
}

router.get('/settings', async (_req, res) => {
  res.json(await settingsView());
});

router.put('/settings', async (req, res) => {
  await billingService.updateSettings(req.body || {});
  res.json(await settingsView());
});

export default router;
