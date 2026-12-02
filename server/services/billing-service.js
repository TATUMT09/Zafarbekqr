import { ADMIN_ID } from '../db/database.js';
import * as billingRepository from '../db/billing-repository.js';
import * as userRepository from '../db/user-repository.js';
import { HttpError } from '../utils/http-error.js';
import { generateId } from '../utils/ids.js';

/*
 * To'lov tizimi Stories AR kabi: balans "N coin" da yuritiladi.
 * Yangi albom — bepul test (sozlamadagi kun soni), keyin "muddati tugagan" va QR ochilmaydi.
 * Aktivlashtirish: albomdagi har bir surat uchun 1 N coin. Aktiv albomga keyin qo'shilgan surat ham 1 N coin.
 * Balans hozircha qo'lda to'ldiriladi: fotograf so'rov yuboradi, admin pulni olgach tasdiqlaydi.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_TOPUPS = 3;
// 1 N coin (albomdagi bitta surat + video) — 5 000 so'm: 100 ta — 500 ming, 200 ta — 1 mln, 300 ta — 1,5 mln
const DEFAULT_SETTINGS = {
  testDays: 14,
  packages: [{ photos: 100, price: 5000 }, { photos: 200, price: 5000 }, { photos: 300, price: 5000 }],
  cardNumber: '',
  cardHolder: '',
  supportContact: '',
};

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await billingRepository.getSettings()) };
}

function wholeNumber(value, label, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new HttpError(400, `${label} noto'g'ri`);
  return number;
}

export async function updateSettings(patch) {
  const next = await getSettings();
  if (patch.testDays !== undefined) next.testDays = wholeNumber(patch.testDays, 'Test kunlari', 0, 365);
  // Rasmga QR joylash bepul (foydalanuvchi talabi, 2026-10-29) — 29-oktabrdagi narx sozlamasi bazada qolgan bo'lsa olib tashlanadi
  delete next.qrPlacementPrice;
  if (patch.packages !== undefined) {
    if (!Array.isArray(patch.packages) || patch.packages.length > 10) throw new HttpError(400, 'Paketlar noto\'g\'ri');
    next.packages = patch.packages
      .map((pack) => ({
        photos: wholeNumber(pack.photos, 'Paketdagi N coin soni', 1, 1_000_000),
        price: wholeNumber(pack.price, 'Paket narxi', 0, 10_000_000_000),
      }))
      .sort((a, b) => a.photos - b.photos);
  }
  for (const key of ['cardNumber', 'cardHolder', 'supportContact']) {
    if (patch[key] !== undefined) next[key] = String(patch[key]).trim().slice(0, 120);
  }
  // QR dizayni (yozuv, logotip) sozlamalarda yo'q — qat'iy; eski bazada qolgan qrBrand/qrLogo kalitlari olib tashlanadi
  delete next.qrBrand;
  delete next.qrLogo;
  return billingRepository.saveSettings(next);
}

function testState(testUntil, now) {
  const msLeft = new Date(testUntil).getTime() - now;
  return { state: msLeft > 0 ? 'test' : 'expired', testUntil, daysLeft: Math.max(0, Math.ceil(msLeft / DAY_MS)) };
}

/** Aktiv albomga keyin qo'shilgan, hali aktivlashtirilmagan rasm (o'z testida yoki testi tugagan) */
const isUnpaidPage = (album, page) => !album.billing?.free && Boolean(page.testUntil) && !page.paidAt;

/**
 * Bitta rasmning holati: active | test | expired. Albom aktiv bo'lgach qo'shilgan rasm darhol pullik bo'lmaydi —
 * u ham o'z test muddati bilan ishlaydi, keyin aktivlashtiriladi. Test albomda rasmlar albom testiga bo'ysunadi
 */
export function pageBilling(album, page, now = Date.now()) {
  const billing = album.billing || {};
  if (billing.state !== 'active') return testState(billing.testUntil, now);
  if (!isUnpaidPage(album, page)) return { state: 'active' };
  return testState(page.testUntil, now);
}

/** Albomning hozirgi holati: active | test | expired (test muddati vaqt o'tishi bilan o'zi tugaydi) */
export function albumBilling(album, now = Date.now()) {
  const billing = album.billing || {};
  if (billing.state === 'active') {
    // Aktiv albomdagi yangi (hali to'lanmagan) rasmlar: test davom etayotganlari va testi tugaganlari
    const unpaid = album.pages.filter((page) => isUnpaidPage(album, page)).map((page) => testState(page.testUntil, now));
    const testing = unpaid.filter((item) => item.state === 'test');
    return {
      state: 'active',
      activatedAt: billing.activatedAt,
      free: Boolean(billing.free),
      activationCost: unpaid.length,
      testPages: testing.length,
      expiredPages: unpaid.length - testing.length,
      // Eng birinchi tugaydigan yangi rasm testi
      daysLeft: testing.length ? Math.min(...testing.map((item) => item.daysLeft)) : null,
    };
  }
  return { ...testState(billing.testUntil, now), activationCost: album.pages.length };
}

/** Aktiv (pullik) albomga qo'shilayotgan rasmning test muddati; test albomda va admin albomida — null */
export async function newPageTestUntil(album) {
  if (album.ownerId === ADMIN_ID || albumBilling(album).state !== 'active' || album.billing.free) return null;
  const { testDays } = await getSettings();
  return new Date(Date.now() + testDays * DAY_MS).toISOString();
}

/**
 * O'zgartirilgan (rasmi yoki videosi almashtirilgan) rasmning test muddati: to'langan rasm o'rniga — yangi test,
 * hali to'lanmagan rasm o'rniga — eskisining muddati qoladi (almashtirib-almashtirib testni cheksiz cho'zib bo'lmasin)
 */
export async function replacementTestUntil(album, oldPage) {
  const fresh = await newPageTestUntil(album);
  if (!fresh) return null;
  return isUnpaidPage(album, oldPage) ? oldPage.testUntil : fresh;
}

/** Admin albomlari doim aktiv va bepul; fotograf albomi test rejimda boshlanadi */
export async function initialBilling(user) {
  if (user.role === 'admin') return { state: 'active', activatedAt: new Date().toISOString(), free: true };
  const { testDays } = await getSettings();
  return { state: 'test', testUntil: new Date(Date.now() + testDays * DAY_MS).toISOString() };
}

async function recordTransaction(user, fields) {
  return billingRepository.pushTransaction({
    id: generateId(),
    userId: user.id,
    createdAt: new Date().toISOString(),
    balanceAfter: user.balance,
    ...fields,
  });
}

async function findOwner(album) {
  const owner = await userRepository.findUserById(album.ownerId);
  if (!owner) throw new HttpError(404, 'Albom egasi topilmadi');
  return owner;
}

/**
 * Aktivlashtirish: har bir surat uchun egasining balansidan 1 N coin.
 * Test yoki muddati tugagan albom — hamma suratlar; aktiv albom — keyin qo'shilgan, hali to'lanmagan suratlar
 */
export async function activateAlbum(album) {
  const billing = albumBilling(album);
  if (billing.state === 'active') return activateNewPages(album, billing);
  const cost = album.pages.length;
  if (cost === 0) throw new HttpError(400, 'Avval albomga surat va video yuklang');
  const owner = await findOwner(album);
  if ((owner.balance ?? 0) < cost) {
    throw new HttpError(402, `Balans yetarli emas: ${cost} N coin kerak, balansingizda ${owner.balance ?? 0}`);
  }
  // Tekshiruv va yechish orasida await yo'q — ikki so'rov bir vaqtda kelsa ham balans manfiy bo'lmaydi
  owner.balance -= cost;
  album.billing = { state: 'active', activatedAt: new Date().toISOString(), paidPages: cost };
  await recordTransaction(owner, { type: 'activation', amount: -cost, albumId: album.id, albumTitle: album.title });
  await billingRepository.persist();
  return album;
}

/** Aktiv albomga keyin qo'shilgan suratlarni aktivlashtiradi (test davomida yoki testi tugagach) */
async function activateNewPages(album, billing) {
  const unpaid = album.pages.filter((page) => isUnpaidPage(album, page));
  if (billing.free || unpaid.length === 0) throw new HttpError(409, 'Albom allaqachon aktiv');
  const owner = await findOwner(album);
  if ((owner.balance ?? 0) < unpaid.length) {
    throw new HttpError(402, `Balans yetarli emas: ${unpaid.length} N coin kerak, balansingizda ${owner.balance ?? 0}`);
  }
  // Tekshiruv va yechish orasida await yo'q — ikki so'rov bir vaqtda kelsa ham ikki marta yechilmaydi
  owner.balance -= unpaid.length;
  const paidAt = new Date().toISOString();
  for (const page of unpaid) page.paidAt = paidAt;
  album.billing.paidPages = (album.billing.paidPages || 0) + unpaid.length;
  await recordTransaction(owner, { type: 'page-activation', amount: -unpaid.length, albumId: album.id, albumTitle: album.title });
  await billingRepository.persist();
  return album;
}

export async function listUserTransactions(userId) {
  return billingRepository.listTransactions({ userId });
}

/**
 * Fotograf balansni to'ldirish so'rovini yuboradi (paket yoki katta hajm uchun kelishilgan miqdor).
 * Paket uchun pul oldin o'tkaziladi — so'rovga to'lov cheki (rasm yoki PDF) majburiy, admin uni ko'rib tasdiqlaydi.
 * receipt — data/receipts dagi fayl: { name, type, size }
 */
export async function createTopup(user, { packageIndex, photos, comment, receipt }) {
  if (user.role === 'admin') throw new HttpError(400, 'Admin uchun balans kerak emas');
  const all = await billingRepository.listTopups();
  if (all.filter((item) => item.userId === user.id && item.status === 'pending').length >= MAX_PENDING_TOPUPS) {
    throw new HttpError(429, 'Tasdiqlanmagan so\'rovlaringiz ko\'p. Admin tasdiqlashini kuting');
  }
  const { packages } = await getSettings();
  let amount;
  let price = null;
  if (packageIndex !== undefined && packageIndex !== null && packageIndex !== '') {
    const pack = packages[Number(packageIndex)];
    if (!pack || !pack.price) throw new HttpError(400, 'Bunday paket yo\'q');
    if (!receipt) throw new HttpError(400, 'To\'lov chekini yuklang');
    // Rad etilgan so'rovning chekini qayta yuborish mumkin (masalan, paket adashib tanlangan bo'lsa)
    const reused = receipt.sha256 && all.find((item) => item.receipt?.sha256 === receipt.sha256 && item.status !== 'rejected');
    if (reused) throw new HttpError(409, `Bu chek avval yuborilgan (so'rov #${reused.code}). Har bir to'lov uchun o'z chekini yuklang`);
    amount = pack.photos;
    price = pack.photos * pack.price;
  } else {
    amount = wholeNumber(photos, 'N coin soni', 1, 10_000_000);
  }
  return billingRepository.pushTopup({
    id: generateId(),
    // Qisqa raqam — admin va fotograf so'rovni shu bilan ataydi (pul cheki so'rovning o'ziga biriktiriladi)
    code: 1000 + all.length + 1,
    userId: user.id,
    userName: user.name,
    userEmail: user.email,
    photos: amount,
    price,
    comment: String(comment || '').trim().slice(0, 500),
    receipt: receipt
      ? { name: receipt.name, type: receipt.type, size: receipt.size, sha256: receipt.sha256, uploadedAt: new Date().toISOString() }
      : null,
    status: 'pending',
    createdAt: new Date().toISOString(),
  });
}

/** API javobi uchun: chek faylining nomi (diskdagi yo'l) tashqariga berilmaydi */
export function publicTopup(topup) {
  return { ...topup, receipt: topup.receipt ? { type: topup.receipt.type, size: topup.receipt.size } : null };
}

export async function listTopups({ userId, status } = {}) {
  const all = await billingRepository.listTopups();
  return all.filter((item) => (!userId || item.userId === userId) && (!status || item.status === status));
}

/** Admin chekni ko'rishi uchun: diskdagi fayl nomi va turi */
export async function getTopupReceipt(topupId) {
  const topup = await billingRepository.findTopup(topupId);
  if (!topup) throw new HttpError(404, 'So\'rov topilmadi');
  if (!topup.receipt) throw new HttpError(404, 'Bu so\'rovga chek yuklanmagan');
  return topup.receipt;
}

export async function decideTopup(topupId, { approve, photos }) {
  const topup = await billingRepository.findTopup(topupId);
  if (!topup) throw new HttpError(404, 'So\'rov topilmadi');
  if (topup.status !== 'pending') throw new HttpError(409, 'So\'rov allaqachon ko\'rib chiqilgan');
  topup.decidedAt = new Date().toISOString();
  if (!approve) {
    topup.status = 'rejected';
    await billingRepository.persist();
    return topup;
  }
  const user = await userRepository.findUserById(topup.userId);
  if (!user) throw new HttpError(404, 'Foydalanuvchi topilmadi');
  // Katta hajmdagi kelishilgan so'rovda admin miqdorni o'zgartirishi mumkin
  if (photos !== undefined) topup.photos = wholeNumber(photos, 'N coin soni', 1, 10_000_000);
  topup.status = 'approved';
  user.balance = (user.balance ?? 0) + topup.photos;
  await recordTransaction(user, { type: 'topup', amount: topup.photos, note: `To'lov #${topup.code}` });
  await billingRepository.persist();
  return topup;
}

/** Admin balansni qo'lda o'zgartiradi (bonus, tuzatish); manfiy balansga yo'l qo'yilmaydi */
export async function adjustBalance(user, { delta, note }) {
  const change = wholeNumber(delta, 'Miqdor', -10_000_000, 10_000_000);
  if (change === 0) throw new HttpError(400, 'Miqdor 0 bo\'lmasin');
  if ((user.balance ?? 0) + change < 0) throw new HttpError(400, 'Balans manfiy bo\'lib qoladi');
  user.balance = (user.balance ?? 0) + change;
  await recordTransaction(user, { type: 'adjust', amount: change, note: String(note || '').trim().slice(0, 200) || 'Admin tomonidan' });
  await billingRepository.persist();
  return user;
}
