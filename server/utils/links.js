import { HttpError } from './http-error.js';

const ALLOWED_PROTOCOLS = ['http:', 'https:', 'tel:', 'mailto:'];

/**
 * Foydalanuvchi yozgan havolani xavfsiz URL ga keltiradi: "instagram.com/studio" → https://…,
 * "+998 90 123-45-67" → tel:+998901234567. javascript: va boshqa sxemalar rad etiladi. Bo'sh qiymat — ''
 */
export function normalizeLink(raw) {
  let value = String(raw ?? '').trim();
  if (!value) return '';
  if (/^\+?[\d\s()-]{7,20}$/.test(value)) value = `tel:${value.replace(/[^\d+]/g, '')}`;
  else if (!/^[a-z][a-z\d+.-]*:/i.test(value)) value = `https://${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, 'Havola noto\'g\'ri');
  }
  if (!ALLOWED_PROTOCOLS.includes(url.protocol)) throw new HttpError(400, 'Havola https://, tel: yoki mailto: bilan boshlansin');
  if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.hostname.includes('.')) throw new HttpError(400, 'Havola noto\'g\'ri');
  if (url.href.length > 500) throw new HttpError(400, 'Havola juda uzun');
  return url.href;
}

/** Matn maydoni: bo'shliqlar tozalanadi, uzunlik cheklanadi */
export function cleanText(value, maxLength) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}
