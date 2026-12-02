import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { PUBLIC_DIR } from '../config.js';
import * as albumService from '../services/album-service.js';
import { recordPublicEvent } from '../services/stats-service.js';

const router = Router();

// Kabinet kun bo'yi ochiq turadi (o'rnatilgan ilova ayniqsa): yangi kod joylanganini shu belgi orqali sezib,
// o'zini yangilaydi. Belgi — kabinet fayllarining hajmi va o'zgargan vaqti; diskni har so'rovda o'qimaslik uchun
// 15 soniya xotirada turadi
const VERSION_DIRS = ['admin', 'admin/lang', 'shared'];
const VERSION_TTL_MS = 15_000;
let versionCache = { value: null, at: 0 };

async function assetsVersion() {
  if (versionCache.value && Date.now() - versionCache.at < VERSION_TTL_MS) return versionCache.value;
  const hash = createHash('sha1');
  for (const dir of VERSION_DIRS) {
    const names = (await fs.readdir(path.join(PUBLIC_DIR, dir)).catch(() => [])).sort();
    for (const name of names) {
      if (!/\.(js|css|html)$/.test(name)) continue;
      const stat = await fs.stat(path.join(PUBLIC_DIR, dir, name)).catch(() => null);
      if (stat?.isFile()) hash.update(`${dir}/${name}:${stat.size}:${Math.floor(stat.mtimeMs)}\n`);
    }
  }
  versionCache = { value: hash.digest('hex').slice(0, 16), at: Date.now() };
  return versionCache.value;
}

router.get('/version', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ version: await assetsVersion() });
});

router.get('/albums/:albumId', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await albumService.getPublicAlbum(req.params.albumId));
});

/** Ko'ruvchi sahifa hodisalari (statistika). Mijoz javobni kutmaydi — xato bo'lsa ham AR ishlayveradi */
router.post('/albums/:albumId/events', async (req, res) => {
  res.status(204).end();
  await recordPublicEvent(req.params.albumId, req.body || {}, req.ip)
    .catch((error) => console.warn('Statistika hodisasi yozilmadi:', error.message));
});

export default router;
