import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { deleteAccount } from '../services/account-service.js';
import {
  assertAttemptsBelow, changePassword, HOUR_MS, ipKey, issueToken, limitAttempts, login, publicUser, recordAttempt, register,
} from '../services/auth-service.js';
import { getSettings } from '../services/billing-service.js';
import { isMailConfigured } from '../services/mail-service.js';
import { confirmPasswordReset, requestPasswordReset } from '../services/password-reset-service.js';

const router = Router();

// Bitta hisobga soatiga shuncha noto'g'ri parol — parolni terib topishga (ko'p IP dan ham) yo'l yo'q
const MAX_HOURLY_FAILURES = 30;
// Hisobga shu IP dan muvaffaqiyatli kirilgan: parol terayotgan bot hisobni egasining o'zidan ham yopib qo'ymasin
const MAX_TRUSTED_LOGINS = 20_000;
const trustedLogins = new Set();

function trustLogin(key) {
  trustedLogins.delete(key);
  trustedLogins.add(key);
  if (trustedLogins.size > MAX_TRUSTED_LOGINS) trustedLogins.delete(trustedLogins.values().next().value);
}

/** Ro'yxatdan o'tish darhol, email tasdig'isiz (foydalanuvchi talabi, 2026-10-28: kod faqat parolni tiklash uchun) */
router.post('/register', async (req, res) => {
  const ip = ipKey(req.ip);
  limitAttempts(`register:${ip}`, 5);
  limitAttempts(`register-hour:${ip}`, 20, HOUR_MS);
  // Butun sayt bo'yicha: botlar ko'p IP dan minglab soxta hisob ochib bazani to'ldirmasin
  limitAttempts('register-all', 200, HOUR_MS);
  const user = await register(req.body || {});
  res.status(201).json({ token: issueToken(user), user: publicUser(user) });
});

router.post('/login', async (req, res) => {
  const ip = ipKey(req.ip);
  const account = String(req.body?.login || '').trim().toLowerCase().slice(0, 200);
  limitAttempts(`login:${ip}`, 10);
  limitAttempts(`login-hour:${ip}`, 60, HOUR_MS);
  // Bitta hisob parolini ko'p IP lardan terib ko'rishga ham to'siq
  limitAttempts(`login-account:${account}`, 8);
  const failures = `login-fail:${account}`;
  const trustKey = `${account}|${ip}`;
  if (!trustedLogins.has(trustKey)) assertAttemptsBelow(failures, MAX_HOURLY_FAILURES, HOUR_MS);
  try {
    const user = await login({ login: req.body?.login, password: req.body?.password ?? '' });
    trustLogin(trustKey);
    res.json({ token: issueToken(user), user: publicUser(user) });
  } catch (error) {
    if (error.status === 401) recordAttempt(failures, HOUR_MS);
    // Parolni ketma-ket tez terib ko'rishni sekinlashtirish uchun
    await new Promise((resolve) => setTimeout(resolve, 800));
    throw error;
  }
});

router.get('/me', requireUser, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/** Parol almashtirilgach eski tokenlar bekor bo'ladi — shu qurilma uchun yangisi qaytariladi */
router.post('/password', requireUser, async (req, res) => {
  limitAttempts(`password:${req.user.id}`, 5);
  limitAttempts(`password-hour:${req.user.id}`, 20, HOUR_MS);
  const user = await changePassword(req.user, req.body || {});
  res.json({ token: issueToken(user), user: publicUser(user) });
});

router.delete('/me', requireUser, async (req, res) => {
  limitAttempts(`delete:${req.user.id}`, 5);
  limitAttempts(`delete-hour:${req.user.id}`, 20, HOUR_MS);
  res.json(await deleteAccount(req.user, req.body || {}));
});

/** "Parolni unutdingizmi?" — kirmasdan turib ham admin bilan bog'lanish yo'li; emailReset — kod emailga yuboriladimi */
router.get('/support', async (_req, res) => {
  const { supportContact } = await getSettings();
  res.json({ supportContact: supportContact || '', emailReset: isMailConfigured() });
});

/**
 * Parolni tiklash kodi emailga. Javob doim bir xil (email ro'yxatda bormi — bildirilmaydi). Botlar xat yuborib
 * Gmail kunlik chegarasini (~500) to'ldirib qo'ymasin: IP, email va butun sayt bo'yicha cheklov
 */
router.post('/forgot', async (req, res) => {
  const ip = ipKey(req.ip);
  const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 200);
  limitAttempts(`forgot:${ip}`, 5);
  limitAttempts(`forgot-hour:${ip}`, 20, HOUR_MS);
  limitAttempts(`forgot-email:${email}`, 5, HOUR_MS);
  limitAttempts('forgot-all', 200, HOUR_MS);
  await requestPasswordReset(email, req.get('x-lang'));
  res.json({ ok: true });
});

/** Kod + yangi parol: to'g'ri bo'lsa shu qurilmada darhol kirgan holda qaytadi */
router.post('/reset', async (req, res) => {
  const ip = ipKey(req.ip);
  limitAttempts(`reset:${ip}`, 10);
  limitAttempts(`reset-hour:${ip}`, 60, HOUR_MS);
  const user = await confirmPasswordReset(req.body || {});
  res.json({ token: issueToken(user), user: publicUser(user) });
});

export default router;
