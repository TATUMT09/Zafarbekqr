import crypto from 'node:crypto';
import * as userRepository from '../db/user-repository.js';
import { HttpError } from '../utils/http-error.js';
import { passwordProblem, resetPassword } from './auth-service.js';
import { codeMail, isMailConfigured, sendMail } from './mail-service.js';

/*
 * "Parolni unutdingizmi?": emailga 6 xonali kod boradi (nextlabeluz@gmail.com dan), kod + yangi parol bilan tiklanadi.
 * - kod bazada faqat xesh ko'rinishida, 15 daqiqa amal qiladi, 5 ta noto'g'ri urinishdan keyin bekor bo'ladi;
 * - email ro'yxatda bormi-yo'qmi — tashqariga bildirilmaydi (javob doim bir xil);
 * - bitta emailga daqiqasiga bittadan ko'p xat ketmaydi; IP va butun sayt bo'yicha cheklovlar — auth-routes da.
 * Bosh admin bu yo'ldan foydalanmaydi (uning paroli serverdagi .env da)
 */

const CODE_TTL_MS = 15 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const WRONG_CODE = 'Kod noto\'g\'ri yoki muddati o\'tgan. Yangi kod so\'rang';

const codeHash = (user, code) => crypto.createHash('sha256').update(`${user.id}:${user.passwordHash}:${code}`).digest('hex');


/** Emailga kod yuboradi. Email topilmasa ham, xat yaqinda ketgan bo'lsa ham — jim (javob doim bir xil) */
export async function requestPasswordReset(email, lang) {
  if (!isMailConfigured()) throw new HttpError(503, 'Email orqali tiklash hali sozlanmagan — admin bilan bog\'laning');
  const user = await userRepository.findUserByEmail(String(email || '').trim().toLowerCase());
  if (!user || user.blocked || user.deletedAt || !user.passwordHash) return;
  const now = Date.now();
  if (user.passwordReset && now - Date.parse(user.passwordReset.sentAt) < RESEND_MS) return;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  user.passwordReset = { codeHash: codeHash(user, code), expiresAt: new Date(now + CODE_TTL_MS).toISOString(), attempts: 0, sentAt: new Date(now).toISOString() };
  await userRepository.saveUser(user);
  try {
    await sendMail(codeMail({ to: user.email, name: user.name, code, lang, purpose: 'reset' }));
  } catch (error) {
    // Xat ketmadi — kod ham bekor (foydalanuvchi qayta so'ray olsin, bir daqiqa kutmasin)
    delete user.passwordReset;
    await userRepository.saveUser(user);
    throw error;
  }
}

/** Kod to'g'ri bo'lsa — yangi parol o'rnatiladi, boshqa qurilmalardagi kirishlar bekor bo'ladi; foydalanuvchi qaytadi */
export async function confirmPasswordReset({ email, code, password }) {
  const user = await userRepository.findUserByEmail(String(email || '').trim().toLowerCase());
  const reset = user?.passwordReset;
  if (!user || !reset || user.blocked || Date.parse(reset.expiresAt) < Date.now()) throw new HttpError(400, WRONG_CODE);
  // Parol talabga mos kelmasa — kod sarflanmaydi, foydalanuvchi parolni tuzatib qayta yuboradi
  const problem = passwordProblem(password);
  if (problem) throw new HttpError(400, problem);
  const given = Buffer.from(codeHash(user, String(code || '').replace(/\D/g, '')));
  const expected = Buffer.from(reset.codeHash);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    reset.attempts += 1;
    if (reset.attempts >= MAX_CODE_ATTEMPTS) delete user.passwordReset;
    await userRepository.saveUser(user);
    throw new HttpError(400, WRONG_CODE);
  }
  delete user.passwordReset;
  return resetPassword(user, password);
}
