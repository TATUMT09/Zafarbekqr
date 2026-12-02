import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { ADMIN_LOGIN, ADMIN_PASSWORD, SESSION_SECRET } from '../config.js';
import * as adminRepository from '../db/admin-repository.js';
import { ADMIN_ID } from '../db/database.js';
import * as userRepository from '../db/user-repository.js';
import { HttpError } from '../utils/http-error.js';
import { generateId } from '../utils/ids.js';

const scrypt = promisify(crypto.scrypt);
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Foydalanuvchi talabi (2026-10-26): kamida 6 belgi; butunlay ketma-ket/takrorlanuvchi bo'lmasin. Admin uchun ham shu
const MIN_PASSWORD_LENGTH = 6;
// Harf va raqam talabidan o'tib ketadigan, lekin hammaga ma'lum parollar
const COMMON_PASSWORDS = new Set([
  'password1', 'password12', 'password123', 'parol123', 'parol1234', 'qwerty123', 'qwerty1234', 'abc12345', 'abcd1234',
  'asdf1234', 'admin123', 'admin1234', 'admin12345', 'test1234', 'user1234', '1q2w3e4r', '1qaz2wsx', 'zaq12wsx',
  'q1w2e3r4', 'a1b2c3d4', 'iloveyou1', 'welcome1', 'samarqand1', 'toshkent1', 'uzbekistan1', 'qwe12345', 'aa123456',
]);
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

/** "Oddiy" qism: bir xil belgi (aaaa), ketma-ket (1234, 4321, abcd), qaytarilgan bo'lak (1212, abab), klaviatura qatori (qwerty) */
function isTrivial(text) {
  if (text.length <= 1) return true;
  if (/^(.+?)\1+$/.test(text)) return true;
  const steps = [...text].slice(1).map((char, index) => char.charCodeAt(0) - text.charCodeAt(index));
  if (steps.every((step) => step === 1) || steps.every((step) => step === -1)) return true;
  return KEYBOARD_ROWS.some((row) => row.includes(text) || [...row].reverse().join('').includes(text));
}

/**
 * Parol talabi (foydalanuvchi so'rovi, 2026-10-26): kamida 6 belgi bo'lsa yetarli — ism bo'lsa ham mayli.
 * Faqat butunlay takrorlanuvchi yoki ketma-ket (123456, 111111, abcdef, qwerty) va eng mashhur parollar rad etiladi.
 * Muammo bo'lmasa — null. Brauzerdagi nusxasi: public/admin/core.js passwordHint
 */
export function passwordProblem(password) {
  const value = String(password ?? '');
  if (value.length < MIN_PASSWORD_LENGTH) return `Parol kamida ${MIN_PASSWORD_LENGTH} ta belgidan iborat bo'lsin`;
  if (value.length > 200) return 'Parol juda uzun';
  const lower = value.toLowerCase();
  if (isTrivial(lower)) return 'Parol 123456, 111111 yoki qwerty kabi ketma-ket/takrorlanuvchi bo\'lmasin';
  if (COMMON_PASSWORDS.has(lower)) return 'Bu juda mashhur parol — boshqasini tanlang';
  return null;
}

function assertStrongPassword(password, options) {
  const problem = passwordProblem(password, options);
  if (problem) throw new HttpError(400, problem);
}

/* ---------- Bosh admin: .env dagi parol yoki paneldan o'zgartirilgani (bazada xesh) ---------- */

function adminUser(auth) {
  return {
    id: ADMIN_ID, role: 'admin', name: 'Admin', email: ADMIN_LOGIN, balance: 0,
    tokenVersion: auth.tokenVersion ?? 0, mustChangePassword: Boolean(auth.mustChangePassword),
  };
}

const envFingerprint = () => crypto.createHash('sha256').update(`admin-env:${ADMIN_PASSWORD}`).digest('hex');

/**
 * Paneldan o'rnatilgan admin paroli. Unutilsa — serverdagi .env da ADMIN_PASSWORD almashtirilib ilova qayta
 * ishga tushiriladi: .env o'zgargani sezilib, bazadagi parol bekor bo'ladi va yangi .env paroli ishlaydi
 */
async function adminAuth() {
  const auth = await adminRepository.getAdminAuth();
  if (auth.passwordHash && auth.envFingerprint !== envFingerprint()) {
    delete auth.passwordHash;
    delete auth.envFingerprint;
    auth.tokenVersion = (auth.tokenVersion ?? 0) + 1;
    await adminRepository.saveAdminAuth();
  }
  return auth;
}

async function verifyAdminPassword(auth, password) {
  if (auth.passwordHash) return verifyPassword(String(password ?? ''), auth.passwordHash);
  // .env paroli xeshlar orqali solishtiriladi — vaqt bo'yicha taxmin qilib bo'lmasin
  return crypto.timingSafeEqual(sha256(password ?? ''), sha256(ADMIN_PASSWORD));
}

/*
 * Parol xeshi (scrypt) og'ir va fayl o'qish/yozish bilan bir xil ish oqimlarida (4 ta) bajariladi. Ko'p IP dan
 * kirish urinishlari oqimi ularni band qilib, rasm-video berishni ham to'xtatib qo'ymasin: bir vaqtda ko'pi bilan
 * 2 ta xesh, qolganlari navbatda; navbat ham to'lsa — "server band"
 */
const MAX_HASHING = 2;
const MAX_HASH_QUEUE = 100;
let hashing = 0;
const hashQueue = [];

async function withHashSlot(task) {
  if (hashing < MAX_HASHING) {
    hashing += 1;
  } else {
    if (hashQueue.length >= MAX_HASH_QUEUE) throw new HttpError(503, 'Server hozir band. Bir necha soniyadan keyin qayta urining');
    // Bo'shagan joy to'g'ridan-to'g'ri navbatdagiga beriladi (hashing kamaymaydi)
    await new Promise((resolve) => { hashQueue.push(resolve); });
  }
  try {
    return await task();
  } finally {
    const nextInQueue = hashQueue.shift();
    if (nextInQueue) nextInQueue();
    else hashing -= 1;
  }
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await withHashSlot(() => scrypt(password, salt, 64));
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [scheme, saltBase64, hashBase64] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltBase64 || !hashBase64) return false;
  const expected = Buffer.from(hashBase64, 'base64');
  const actual = await withHashSlot(() => scrypt(password, Buffer.from(saltBase64, 'base64'), expected.length));
  return crypto.timingSafeEqual(actual, expected);
}

function sign(payload) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
}

/** Token: foydalanuvchi, uning token versiyasi va muddati imzolangan holda. Parol tiklansa — eski tokenlar bekor bo'ladi */
export function issueToken(user) {
  const payload = `${user.id}.${user.tokenVersion ?? 0}.${Date.now() + TOKEN_TTL_MS}`;
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

export async function resolveToken(token) {
  const [encoded, signature] = String(token || '').split('.');
  if (!encoded || !signature) return null;
  const payload = Buffer.from(encoded, 'base64url').toString();
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  const [userId, version, expiresAt] = payload.split('.');
  if (Number(expiresAt) < Date.now()) return null;
  if (userId === ADMIN_ID) {
    // Admin paroli almashtirilsa token versiyasi oshadi — boshqa qurilmalardagi eski kirishlar bekor bo'ladi
    const auth = await adminAuth();
    return String(auth.tokenVersion ?? 0) === version ? adminUser(auth) : null;
  }
  const user = await userRepository.findUserById(userId);
  if (!user || user.blocked || String(user.tokenVersion ?? 0) !== version) return null;
  return user;
}

/** Brauzerga yuboriladigan ma'lumot — parol xeshi hech qachon chiqmaydi */
export function publicUser(user) {
  return {
    id: user.id, email: user.email, name: user.name, phone: user.phone || '', role: user.role, balance: user.balance ?? 0,
    mustChangePassword: Boolean(user.mustChangePassword),
  };
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

const emailTaken = (email) => userRepository.findUserByEmail(email);

/**
 * Ro'yxatdan o'tish ma'lumotlarini tekshiradi va parolni xeshlaydi — hisob hali ochilmaydi (email tasdiqlangach
 * createRegisteredUser ochadi). Parolning o'zi hech qayerda saqlanmaydi
 */
export async function prepareRegistration({ email, name, phone, password }) {
  const cleanEmail = normalizeEmail(email);
  const cleanName = String(name || '').trim().slice(0, 100);
  if (!EMAIL_PATTERN.test(cleanEmail)) throw new HttpError(400, 'Email manzil noto\'g\'ri');
  if (cleanEmail === ADMIN_LOGIN) throw new HttpError(400, 'Bu login band');
  if (!cleanName) throw new HttpError(400, 'Ismingizni kiriting');
  assertStrongPassword(password, { email: cleanEmail, name: cleanName });
  if (await emailTaken(cleanEmail)) throw new HttpError(409, 'Bu email bilan allaqachon ro\'yxatdan o\'tilgan');
  return {
    email: cleanEmail,
    name: cleanName,
    phone: String(phone || '').trim().slice(0, 30),
    passwordHash: await hashPassword(String(password)),
  };
}

/** emailVerified — email kod bilan tasdiqlangan (tasdiqsiz yo'l faqat email yuborish sozlanmagan serverda) */
export async function createRegisteredUser({ email, name, phone, passwordHash }, { emailVerified = false } = {}) {
  // Xeshlash yoki tasdiqlash paytida shu email bilan boshqa so'rov o'tib ketgan bo'lishi mumkin —
  // tekshiruv va saqlash orasida endi kutish yo'q, ikki hisob paydo bo'lmaydi
  if (await emailTaken(email)) throw new HttpError(409, 'Bu email bilan allaqachon ro\'yxatdan o\'tilgan');
  const user = {
    id: generateId(),
    email,
    name,
    phone,
    role: 'photographer',
    balance: 0,
    passwordHash,
    tokenVersion: 0,
    ...(emailVerified ? { emailVerifiedAt: new Date().toISOString() } : {}),
    createdAt: new Date().toISOString(),
  };
  return userRepository.saveUser(user);
}

export async function register(input) {
  return createRegisteredUser(await prepareRegistration(input));
}

export async function login({ login, password }) {
  const cleanLogin = normalizeEmail(login);
  if (cleanLogin === ADMIN_LOGIN) {
    const auth = await adminAuth();
    if (!(await verifyAdminPassword(auth, password))) throw new HttpError(401, 'Login yoki parol noto\'g\'ri');
    // Kuchsiz parol bilan kirgan admin avval parolni almashtiradi (boshqa bo'limlar yopiq turadi)
    const mustChange = Boolean(passwordProblem(password, { name: ADMIN_LOGIN }));
    if (Boolean(auth.mustChangePassword) !== mustChange) {
      auth.mustChangePassword = mustChange;
      await adminRepository.saveAdminAuth();
    }
    return adminUser(auth);
  }
  const user = await userRepository.findUserByEmail(cleanLogin);
  if (!user || !(await verifyPassword(String(password || ''), user.passwordHash))) {
    throw new HttpError(401, 'Login yoki parol noto\'g\'ri');
  }
  if (user.blocked) throw new HttpError(403, 'Hisobingiz bloklangan. Admin bilan bog\'laning');
  user.lastLoginAt = new Date().toISOString();
  // Eski kuchsiz parol bilan kirgan fotograf yangi talabdagi parolga o'tishga majbur bo'ladi
  if (passwordProblem(password, { email: user.email, name: user.name })) user.mustChangePassword = true;
  await userRepository.saveUser(user);
  return user;
}

/**
 * Parolni yangisiga almashtiradi; eski kirishlar bekor bo'ladi. Admin tiklagan parolni fotograf keyingi kirishda
 * o'zi almashtiradi (uni admin biladi)
 */
export async function resetPassword(user, newPassword, { byAdmin = false } = {}) {
  assertStrongPassword(newPassword, { email: user.email, name: user.name });
  user.passwordHash = await hashPassword(String(newPassword));
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  user.mustChangePassword = byAdmin;
  return userRepository.saveUser(user);
}

/** Muhim amallardan oldin (hisobni o'chirish) parolni qayta so'rash uchun */
export async function checkPassword(user, password) {
  return verifyPassword(String(password ?? ''), user.passwordHash);
}

/**
 * O'z parolini almashtirish (fotograf ham, bosh admin ham): joriy parol tekshiriladi, boshqa qurilmalardagi kirishlar
 * bekor bo'ladi. Admin paroli bazaga yoziladi va .env dagisidan ustun turadi
 */
export async function changePassword(user, { currentPassword, newPassword }) {
  if (String(newPassword ?? '') === String(currentPassword ?? '')) throw new HttpError(400, 'Yangi parol eskisidan farq qilsin');
  if (user.role === 'admin') {
    const auth = await adminAuth();
    if (!(await verifyAdminPassword(auth, currentPassword))) throw new HttpError(400, 'Joriy parol noto\'g\'ri');
    assertStrongPassword(newPassword, { name: ADMIN_LOGIN });
    auth.passwordHash = await hashPassword(String(newPassword));
    auth.envFingerprint = envFingerprint();
    auth.tokenVersion = (auth.tokenVersion ?? 0) + 1;
    auth.mustChangePassword = false;
    await adminRepository.saveAdminAuth();
    return adminUser(auth);
  }
  if (!(await verifyPassword(String(currentPassword ?? ''), user.passwordHash))) {
    throw new HttpError(400, 'Joriy parol noto\'g\'ri');
  }
  return resetPassword(user, newPassword);
}

/** Kirish/ro'yxatdan o'tishni ketma-ket tez urinishlardan himoya (IP va hisob bo'yicha, daqiqa yoki soat ichida) */
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
const MAX_ATTEMPT_KEYS = 50_000;
const attempts = new Map();
let lastSweep = 0;

/**
 * Muddati o'tgan yozuvlar vaqti-vaqti bilan tozalanadi. Hammasi birdan o'chirilmaydi: aks holda hujumchi minglab
 * soxta kalit bilan jadvalni to'ldirib, hamma hisoblagichlarni (admin kirishiniki ham) nolga tushirardi.
 * Shunda ham to'lib qolsa — eng uzoq vaqt ishlatilmaganlari chiqariladi (yozuv har urinishda oxiriga o'tadi)
 */
function sweepAttempts(now) {
  if (now - lastSweep < 10_000 && attempts.size < MAX_ATTEMPT_KEYS) return;
  lastSweep = now;
  for (const [key, entry] of attempts) {
    if (now - entry.times[entry.times.length - 1] >= entry.windowMs) attempts.delete(key);
  }
  for (const [key] of attempts) {
    if (attempts.size <= MAX_ATTEMPT_KEYS * 0.75) break;
    attempts.delete(key);
  }
}

function recentAttempts(key, windowMs, now) {
  return (attempts.get(key)?.times || []).filter((time) => now - time < windowMs);
}

function tooManyAttempts(windowMs) {
  return new HttpError(429, windowMs > MINUTE_MS
    ? 'Juda ko\'p urinish. Keyinroq qayta urining'
    : 'Juda ko\'p urinish. Bir daqiqadan keyin qayta urining');
}

/** Urinishni hisobga yozadi (masalan, faqat parol noto'g'ri bo'lganda) */
export function recordAttempt(key, windowMs = MINUTE_MS) {
  const now = Date.now();
  sweepAttempts(now);
  const recent = recentAttempts(key, windowMs, now);
  recent.push(now);
  attempts.delete(key);
  attempts.set(key, { windowMs, times: recent });
}

/** Oxirgi windowMs ichida max ta urinish bo'lgan bo'lsa — 429 (bu urinish yozilmaydi) */
export function assertAttemptsBelow(key, max, windowMs = MINUTE_MS) {
  if (recentAttempts(key, windowMs, Date.now()).length >= max) throw tooManyAttempts(windowMs);
}

/**
 * Cheklov kaliti uchun IP: IPv6 da bitta foydalanuvchiga butun /64 tarmoq beriladi — manzilni almashtirib
 * cheklovni aylanib o'tmasin, shuning uchun faqat tarmoq qismi (birinchi 4 guruh) olinadi
 */
export function ipKey(ip) {
  const address = String(ip || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (!address.includes(':')) return address;
  const [head, tail = ''] = address.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = address.includes('::') && tail ? tail.split(':') : [];
  const groups = address.includes('::')
    ? [...headParts, ...Array(Math.max(0, 8 - headParts.length - tailParts.length)).fill('0'), ...tailParts]
    : headParts;
  return `${groups.slice(0, 4).map((group) => group.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Har bir urinish sanaladi: oxirgi windowMs ichida max tadan oshsa — 429 */
export function limitAttempts(key, max, windowMs = MINUTE_MS) {
  assertAttemptsBelow(key, max, windowMs);
  recordAttempt(key, windowMs);
}
