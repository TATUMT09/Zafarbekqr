import crypto from 'node:crypto';

export function generateId() {
  // Albom havolasi QR orqali tarqaladi — taxmin qilib bo'lmaydigan id kerak
  return crypto.randomBytes(9).toString('base64url');
}
