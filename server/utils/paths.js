import path from 'node:path';
import { UPLOADS_DIR } from '../config.js';

export function uploadUrl(relativePath) {
  return `/uploads/${relativePath}`;
}

/** Diskdagi yuklangan faylning uploads/ papkasiga nisbatan yo'li (URL uchun "/" bilan) */
export function relativeUploadPath(file) {
  return path.relative(UPLOADS_DIR, file.path).split(path.sep).join('/');
}
