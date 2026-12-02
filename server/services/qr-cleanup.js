import fs from 'node:fs/promises';
import path from 'node:path';
import { UPLOADS_DIR } from '../config.js';
import * as albumRepository from '../db/album-repository.js';
import * as billingRepository from '../db/billing-repository.js';

/*
 * Bir martalik tozalash (server ishga tushganda). 2026-10-27 da admin «Sozlamalar»ga to'liq NEXTLABEL yozuvli logotip
 * yuklagan edi va u bir necha soat yangi albomlarning QR iga muzlatildi. Foydalanuvchi uni rad etdi — QR o'rtasida
 * faqat N bo'lishi kerak, sozlama esa butunlay olib tashlandi. Shu logotipning nusxasi bo'lgan albomlar N belgisiga
 * qaytadi, platforma logotipi sozlamadan va diskdan o'chiriladi. Boshqa (fotograf logotipi muzlatilgan) albomlarga tegilmaydi.
 * Platforma logotipi yo'q bo'lsa hech narsa qilmaydi — keyingi ishga tushishlarda bo'sh o'tadi
 */
export async function dropRejectedPlatformQrLogo() {
  const settings = await billingRepository.getSettings();
  if (!settings.qrLogo) return 0;
  const platformPath = path.join(UPLOADS_DIR, settings.qrLogo);
  const platform = await fs.readFile(platformPath).catch(() => null);
  let reset = 0;
  if (platform) {
    const albums = [...await albumRepository.listAlbums(), ...await albumRepository.listTrashedAlbums()];
    for (const album of albums) {
      if (!album.qrLogo) continue;
      const copyPath = path.join(UPLOADS_DIR, album.qrLogo);
      const copy = await fs.readFile(copyPath).catch(() => null);
      if (!copy || !copy.equals(platform)) continue;
      album.qrLogo = null;
      await fs.rm(copyPath, { force: true }).catch(() => {});
      reset += 1;
    }
  }
  const { qrLogo, qrBrand, ...rest } = settings;
  // saveSettings bazani bir marta yozadi — albomlardagi o'zgarish ham shu yozuv bilan saqlanadi
  await billingRepository.saveSettings(rest);
  await fs.rm(platformPath, { force: true }).catch(() => {});
  return reset;
}
