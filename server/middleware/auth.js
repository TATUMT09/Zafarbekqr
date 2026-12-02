import { resolveToken } from '../services/auth-service.js';
import { HttpError } from '../utils/http-error.js';

/** Kirgan foydalanuvchini req.user ga qo'yadi (fotograf yoki bosh admin) */
export async function requireUser(req, _res, next) {
  const header = req.get('authorization') || '';
  const user = await resolveToken(header.startsWith('Bearer ') ? header.slice(7) : '');
  if (!user) throw new HttpError(401, 'Avval tizimga kiring');
  req.user = user;
  next();
}

/** Kuchsiz yoki admin tiklagan parol bilan kirgan — avval parolni almashtiradi, boshqa bo'limlar yopiq */
export function requirePasswordOk(req, _res, next) {
  if (req.user?.mustChangePassword) {
    throw new HttpError(403, 'Xavfsizlik uchun avval parolingizni yangilang', { code: 'password_change_required' });
  }
  next();
}

export function requireAdmin(req, _res, next) {
  if (req.user?.role !== 'admin') throw new HttpError(403, 'Bu bo\'lim faqat admin uchun');
  next();
}
