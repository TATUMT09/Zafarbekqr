import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { MAX_PAGES_PER_ALBUM, UPLOADS_DIR } from '../config.js';
import * as albumRepository from '../db/album-repository.js';
import { HttpError } from '../utils/http-error.js';
import { generateId } from '../utils/ids.js';
import { cleanText, normalizeLink } from '../utils/links.js';
import { buildMind, parseMind } from '../utils/mind-file.js';
import { uploadUrl } from '../utils/paths.js';
import { albumBilling, initialBilling, pageBilling } from './billing-service.js';

export { generateId, uploadUrl };

// Maska: video surat ustida qaysi shaklda ko'rinadi (vinetkadagi oval, yumaloq burchakli ramka, o'z shakli)
const MASK_SHAPES = ['none', 'rounded', 'ellipse', 'custom'];

const brotliCompress = promisify(zlib.brotliCompress);

/** Bitta QR ga sig'adigan rasm + video soni tugaganmi */
export function assertPageSlot(album) {
  if (album.pages.length >= MAX_PAGES_PER_ALBUM) {
    throw new HttpError(400, `Bitta albomga (bitta QR ga) ${MAX_PAGES_PER_ALBUM} tagacha rasm va video qo'yiladi. Davomi uchun yangi albom yarating`);
  }
}

async function removeUpload(relativePath) {
  if (!relativePath) return;
  try {
    await fs.rm(path.join(UPLOADS_DIR, relativePath), { force: true });
  } catch (error) {
    // Fayl o'chmasa ham asosiy amal davom etadi, faqat log qilamiz
    console.error('Faylni o\'chirishda xatolik:', relativePath, error.message);
  }
}

export async function getAlbumOrFail(albumId) {
  const album = await albumRepository.findAlbum(albumId);
  if (!album) throw new HttpError(404, 'Albom topilmadi');
  return album;
}

export async function listAlbums() {
  return albumRepository.listAlbums();
}

/** Fotograf faqat o'z albomlarini ko'radi, admin — hammasini */
export async function listAlbumsFor(user) {
  const albums = await albumRepository.listAlbums();
  return user.role === 'admin' ? albums : albums.filter((album) => album.ownerId === user.id);
}

/** Albom nomi faqat matn bo'ladi (obyekt yuborilsa "[object Object]" nomli albom paydo bo'lmasin) */
function albumTitle(title) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) throw new HttpError(400, 'Albom nomini kiriting');
  return cleanTitle.slice(0, 200);
}

/*
 * QR dizayni qat'iy (foydalanuvchi talabi — admin ham o'zgartira olmaydi): qora-oq, o'rtada NEXTLABEL N belgisi.
 * album.qrLogo / album.qrStyle faqat shu qoidadan oldingi albomlarda qolgan — chop etilgani bilan bir xil bo'lishi uchun
 * ular o'zgartirilmaydi va o'chirilmaydi. Yangi albomda ikkalasi ham yo'q
 */
// Bitta hisobda albomlar soni chegarasi — oddiy ishda yetmay qolmaydi, lekin cheksiz yaratib serverni to'ldirib bo'lmaydi
const MAX_ALBUMS_PER_USER = 2000;

export async function createAlbum(title, owner) {
  const cleanTitle = albumTitle(title);
  const own = (await albumRepository.listAlbums()).filter((album) => album.ownerId === owner.id).length;
  if (own >= MAX_ALBUMS_PER_USER) throw new HttpError(400, `Albomlar soni chegarasiga yetdi (${MAX_ALBUMS_PER_USER}). Keraksizlarini o'chiring`);
  const now = new Date().toISOString();
  const album = {
    id: generateId(),
    number: await albumRepository.nextAlbumNumber(),
    title: cleanTitle,
    ownerId: owner.id,
    createdAt: now,
    updatedAt: now,
    pages: [],
    targets: null,
    targetsStale: false,
    billing: await initialBilling(owner),
  };
  return albumRepository.saveAlbum(album);
}

export const DEFAULT_QR_STYLE = Object.freeze({ dark: '#000000', light: '#ffffff' });

/** Albom QR rangi: standart qora-oq; faqat oldin rang tanlangan eski albomlarda o'sha rang (chop etilgani kabi) */
export function qrStyleOf(album) {
  return album.qrStyle || DEFAULT_QR_STYLE;
}

/** Faqat albom nomi o'zgaradi (QR dizayni qat'iy) */
export async function updateAlbum(albumId, { title }) {
  const album = await getAlbumOrFail(albumId);
  if (title !== undefined) album.title = albumTitle(title);
  album.updatedAt = new Date().toISOString();
  return albumRepository.saveAlbum(album);
}

/* ---------- O'chirish va tiklash: fotograf o'chirgani savatga tushadi, admin tiklaydi ---------- */

/**
 * Albom savatga: egasiga ko'rinmaydi, QR ochilmaydi, fayllari joyida qoladi. Admin uni tiklay oladi;
 * TRASH_DAYS kundan keyin butunlay o'chadi
 */
export async function trashAlbum(albumId, { deletedBy, reason = 'album' }) {
  await getAlbumOrFail(albumId);
  return albumRepository.moveAlbumToTrash(albumId, { deletedAt: new Date().toISOString(), deletedBy, reason });
}

export async function restoreAlbum(albumId) {
  const album = await albumRepository.restoreAlbumFromTrash(albumId);
  if (!album) throw new HttpError(404, 'O\'chirilgan albom topilmadi');
  return album;
}

/** Butunlay o'chirish (savatdan): fayllar ham, yozuv ham */
export async function purgeAlbum(albumId) {
  await fs.rm(path.join(UPLOADS_DIR, albumId), { recursive: true, force: true });
  await albumRepository.deleteTrashedAlbum(albumId);
  await albumRepository.deleteAlbum(albumId);
}

/** Rasm savatga: albomdan chiqadi (QR markerlari serverda qayta yig'iladi), fayllari va markeri saqlanadi */
export async function trashPage(album, pageId, { deletedBy }) {
  const index = album.pages.findIndex((item) => item.id === pageId);
  if (index === -1) throw new HttpError(404, 'Sahifa topilmadi');
  const [page] = album.pages.splice(index, 1);
  album.deletedPages = [{ ...page, trash: { deletedAt: new Date().toISOString(), deletedBy, index } }, ...(album.deletedPages || [])];
  album.updatedAt = new Date().toISOString();
  await albumRepository.saveAlbum(album);
  return mergeTargets(album);
}

/** Rasm joyiga qaytadi; markeri saqlangani uchun brauzer hech narsa qayta ishlamaydi */
export async function restorePage(album, pageId) {
  const deleted = album.deletedPages || [];
  const page = deleted.find((item) => item.id === pageId);
  if (!page) throw new HttpError(404, 'O\'chirilgan rasm topilmadi');
  assertPageSlot(album);
  const { trash, ...restored } = page;
  album.deletedPages = deleted.filter((item) => item.id !== pageId);
  album.pages.splice(Math.min(trash?.index ?? album.pages.length, album.pages.length), 0, restored);
  album.updatedAt = new Date().toISOString();
  await albumRepository.saveAlbum(album);
  return mergeTargets(album);
}

/** Fayl albom papkasida yangi nom bilan: qattiq havola (disk ikki baravar band bo'lmaydi), bo'lmasa — nusxa */
async function linkUpload(relativePath, albumId, prefix) {
  const target = `${albumId}/${prefix}-${generateId()}${path.extname(relativePath)}`;
  const from = path.join(UPLOADS_DIR, relativePath);
  const to = path.join(UPLOADS_DIR, target);
  try {
    await fs.link(from, to);
  } catch {
    await fs.copyFile(from, to);
  }
  return target;
}

/**
 * "O'zgartirish": rasm va/yoki video almashtiriladi. Joyida YANGI sahifa (yangi id) paydo bo'ladi — u yangi rasm
 * hisoblanadi (marker, statistika, to'lov), eskisi esa savatga tushadi: adashib almashtirilsa admin tiklay oladi.
 * O'zgarmagan fayllar (masalan, faqat video almashtirilsa — rasm va uning markeri) yangi sahifaga havola bilan o'tadi —
 * savatdagi eski sahifa butunlay o'chirilganda ham yangisiniki joyida qoladi
 */
export async function replacePage(album, pageId, { imagePath, width, height, videoPath, videoInfo, testUntil, deletedBy }) {
  const index = album.pages.findIndex((item) => item.id === pageId);
  if (index === -1) throw new HttpError(404, 'Sahifa topilmadi');
  if (!imagePath && !videoPath) throw new HttpError(400, 'Yangi rasm yoki video tanlang');
  // Hamma tekshiruv fayllarga tegishdan oldin
  const size = imagePath ? { width: parseDimension(width, 'width'), height: parseDimension(height, 'height') } : null;
  const old = album.pages[index];
  const now = new Date().toISOString();
  const created = [];
  const link = async (relativePath, prefix) => {
    const target = await linkUpload(relativePath, album.id, prefix);
    created.push(target);
    return target;
  };

  let page;
  try {
    page = {
      id: generateId(),
      image: imagePath || await link(old.image, 'image'),
      video: videoPath || await link(old.video, 'video'),
      width: size ? size.width : old.width,
      height: size ? size.height : old.height,
      createdAt: now,
    };
    // Nom, matn, havola va maska saqlanadi; kesish/burish esa faqat eski videoga tegishli
    for (const key of ['title', 'caption', 'link']) if (old[key]) page[key] = old[key];
    if (old.mask) page.mask = { ...old.mask, ...(old.mask.image ? { image: await link(old.mask.image, 'mask') } : {}) };
    if (!videoPath && old.videoEdit) page.videoEdit = old.videoEdit;
    if (videoInfo) {
      page.videoInfo = videoInfo;
    } else if (old.videoInfo) {
      // Eski video hali siqilayotgan bo'lsa — siqish yangi sahifa uchun qaytadan navbatga qo'yiladi
      const unfinished = ['queued', 'processing'].includes(old.videoInfo.status);
      page.videoInfo = { ...old.videoInfo, ...(unfinished ? { status: 'queued' } : {}), fileName: path.posix.basename(page.video) };
    }
    // Rasm o'zgarmagan — marker ham o'sha, brauzer qayta tayyorlamaydi
    if (!imagePath && old.target) page.target = await link(old.target, 'target');
    if (testUntil) page.testUntil = testUntil;
  } catch (error) {
    await Promise.all(created.map(removeUpload));
    throw error;
  }

  // Fayllar tayyorlanayotganda shu rasm boshqa so'rov bilan (ikki marta bosilgan) o'zgartirilgan yoki o'chirilgan
  // bo'lishi mumkin — tekshiruv va almashtirish orasida kutish yo'q, bir sahifa ikki nusxa bo'lib ketmaydi
  const current = album.pages.indexOf(old);
  if (current === -1) {
    await Promise.all(created.map(removeUpload));
    throw new HttpError(409, 'Bu rasm hozirgina o\'zgartirildi yoki o\'chirildi — sahifani yangilang');
  }
  album.pages.splice(current, 1, page);
  album.deletedPages = [
    { ...old, trash: { deletedAt: now, deletedBy, index: current, reason: 'replaced', replacedBy: page.id } },
    ...(album.deletedPages || []),
  ];
  album.targetsStale = true;
  album.updatedAt = now;
  await albumRepository.saveAlbum(album);
  return page;
}

async function removePageFiles(page) {
  await Promise.all([removeUpload(page.image), removeUpload(page.video), removeUpload(page.mask?.image), removeUpload(page.target)]);
}

/** O'chirilgan rasmni butunlay o'chirish (savatdan) */
export async function purgePage(album, pageId) {
  const page = (album.deletedPages || []).find((item) => item.id === pageId);
  if (!page) throw new HttpError(404, 'O\'chirilgan rasm topilmadi');
  album.deletedPages = album.deletedPages.filter((item) => item.id !== pageId);
  await albumRepository.saveAlbum(album);
  await removePageFiles(page);
}

/**
 * Savatda muddati o'tganlarni butunlay o'chiradi (ilova ishga tushganda va kuniga bir necha marta).
 * Qaytaradi: o'chgan albomlar (statistikasini chaqiruvchi tozalaydi) va rasmlar soni
 */
export async function purgeExpiredTrash(days) {
  const limit = Date.now() - days * 24 * 60 * 60 * 1000;
  const expired = (item) => new Date(item.trash?.deletedAt).getTime() < limit;
  const albums = [];
  let pages = 0;
  for (const album of [...(await albumRepository.listTrashedAlbums())]) {
    if (!expired(album)) continue;
    await purgeAlbum(album.id);
    albums.push(album.id);
  }
  const active = await albumRepository.listAlbums();
  for (const album of [...active, ...(await albumRepository.listTrashedAlbums())]) {
    const old = (album.deletedPages || []).filter(expired);
    if (!old.length) continue;
    album.deletedPages = album.deletedPages.filter((page) => !expired(page));
    if (active.includes(album)) await albumRepository.saveAlbum(album);
    else await albumRepository.saveTrash();
    for (const page of old) await removePageFiles(page);
    pages += old.length;
  }
  return { albums, pages };
}

function parseDimension(value, label) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number) || number < 50 || number > 10000) {
    throw new HttpError(400, `Rasm o'lchami noto'g'ri: ${label}`);
  }
  return number;
}

/** testUntil — aktiv albomga qo'shilgan rasmning bepul test muddati (keyin alohida aktivlashtiriladi) */
export async function addPage(album, { imagePath, videoPath, width, height, videoInfo, title, testUntil }) {
  // Yuklash davomida boshqa so'rov oxirgi joyni egallagan bo'lishi mumkin — yakuniy tekshiruv shu yerda
  assertPageSlot(album);
  const cleanTitle = cleanText(title, 100);
  const page = {
    id: generateId(),
    image: imagePath,
    video: videoPath,
    width: parseDimension(width, 'width'),
    height: parseDimension(height, 'height'),
    createdAt: new Date().toISOString(),
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(videoInfo ? { videoInfo } : {}),
    ...(testUntil ? { testUntil } : {}),
  };
  album.pages.push(page);
  // Yangi sahifa qo'shildi — AR markerlar faylini qayta tayyorlash kerak
  album.targetsStale = true;
  album.updatedAt = page.createdAt;
  await albumRepository.saveAlbum(album);
  return page;
}

/* ---------- AR markerlar: har bir rasm uchun alohida, albom uchun bitta umumiy fayl ---------- */

async function removeTargetsFile(relativePath) {
  if (!relativePath) return;
  await Promise.all([removeUpload(relativePath), removeUpload(`${relativePath}.br`)]);
}

/** Albom fayli telefon uchun oldindan siqiladi (brotli ~2,5 baravar kichik) — QR ochilganda tezroq yuklanadi */
async function writeTargetsFile(relativePath, data) {
  await fs.writeFile(path.join(UPLOADS_DIR, relativePath), data);
  const compressed = await brotliCompress(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
  await fs.writeFile(path.join(UPLOADS_DIR, `${relativePath}.br`), compressed);
}

async function readSingleTarget(relativePath) {
  const { version, items } = parseMind(await fs.readFile(path.join(UPLOADS_DIR, relativePath)));
  if (items.length !== 1) throw new HttpError(400, 'Bitta rasm uchun bitta marker yuboring');
  return { version, item: items[0] };
}

/** Qaysi rasmlarning markeri brauzerda tayyorlanishi kerak (eski umumiy fayldagilari server o'zi ajratib oladi) */
export function pagesNeedingMarkers(album) {
  const inCombined = new Set(album.targets?.pageIds || []);
  return album.pages.filter((page) => !page.target && !inCombined.has(page.id)).map((page) => page.id);
}

/** Brauzerda tayyorlangan bitta rasm markeri (bitta markerli .mind) */
export async function setPageTarget(album, pageId, targetPath) {
  const page = findPageOrFail(album, pageId);
  await readSingleTarget(targetPath);
  const previous = page.target;
  page.target = targetPath;
  await albumRepository.saveAlbum(album);
  if (previous && previous !== targetPath) await removeUpload(previous);
  return album;
}

/**
 * Albomning umumiy marker faylini rasmlar markerlaridan yig'adi (tartib — albomdagi tartib).
 * Eski albomda rasm markeri alohida bo'lmasa — umumiy fayldan ajratib olinadi va saqlab qo'yiladi.
 * Biror rasmning markeri hali yo'q bo'lsa, eski fayl o'zgarmaydi (QR ishlashda davom etadi) va albom "marker kerak" bo'lib qoladi
 */
export async function mergeTargets(album) {
  // Yig'ish davomida rasm o'chirilsa ham indekslar aralashmasin — bitta holat bilan ishlaymiz
  const pages = [...album.pages];
  if (pages.length === 0) {
    const previous = album.targets?.file;
    album.targets = null;
    album.targetsStale = false;
    await albumRepository.saveAlbum(album);
    await removeTargetsFile(previous);
    return album;
  }

  let combined = null;
  const fromCombined = async (pageId) => {
    if (combined === null) {
      combined = new Map();
      if (album.targets?.file) {
        try {
          const { version, items } = parseMind(await fs.readFile(path.join(UPLOADS_DIR, album.targets.file)));
          album.targets.pageIds.forEach((id, index) => {
            if (items[index]) combined.set(id, { version, item: items[index] });
          });
        } catch (error) {
          console.error('Eski marker faylini o\'qib bo\'lmadi:', album.targets.file, error.message);
        }
      }
    }
    return combined.get(pageId) || null;
  };

  const entries = [];
  let changed = false;
  for (const page of pages) {
    let entry = null;
    if (page.target) {
      entry = await readSingleTarget(page.target).catch((error) => {
        console.error('Rasm markeri buzilgan, qayta tayyorlanadi:', page.target, error.message);
        return null;
      });
      if (!entry) {
        delete page.target;
        changed = true;
      }
    }
    if (!entry) {
      entry = await fromCombined(page.id);
      if (entry) {
        const file = `${album.id}/target-${generateId()}.mind`;
        await fs.writeFile(path.join(UPLOADS_DIR, file), buildMind(entry.version, [entry.item]));
        page.target = file;
        changed = true;
      }
    }
    entries.push(entry);
  }

  const version = entries.find(Boolean)?.version;
  if (entries.some((entry) => !entry || entry.version !== version)) {
    album.targetsStale = true;
    if (changed) await albumRepository.saveAlbum(album);
    return album;
  }
  const file = `${album.id}/targets-${generateId()}.mind`;
  await writeTargetsFile(file, buildMind(version, entries.map((entry) => entry.item)));
  const previous = album.targets?.file;
  const pageIds = pages.map((page) => page.id);
  album.targets = { file, pageIds, compiledAt: new Date().toISOString() };
  album.targetsStale = album.pages.some((page) => !pageIds.includes(page.id));
  album.updatedAt = album.targets.compiledAt;
  await albumRepository.saveAlbum(album);
  if (previous && previous !== file) await removeTargetsFile(previous);
  return album;
}

function findPageOrFail(album, pageId) {
  const page = album.pages.find((item) => item.id === pageId);
  if (!page) throw new HttpError(404, 'Sahifa topilmadi');
  return page;
}

function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

function normalizeMask(input, previous) {
  const shape = MASK_SHAPES.includes(input?.shape) ? input.shape : 'none';
  // Maska rasmining yo'li faqat yuklash orqali o'rnatiladi — so'rovdan kelgan yo'lga ishonilmaydi
  if (shape === 'custom' && !previous?.image) throw new HttpError(400, 'Avval maska rasmini yuklang');
  return {
    shape,
    radius: clampInteger(input?.radius, 0, 50, previous?.radius ?? 12),
    feather: clampInteger(input?.feather, 0, 30, previous?.feather ?? 4),
    // Boshqa shaklga o'tilsa ham rasm saqlanadi — "O'z maskam"ga qaytganda qayta yuklash shart emas
    ...(previous?.image ? { image: previous.image } : {}),
  };
}

const MIN_CLIP_SECONDS = 0.5;
const roundTime = (seconds) => Math.round(seconds * 100) / 100;

/**
 * Videoni kesish va burish (Stories AR Pro+ dagi muharrir kabi). Fayl o'zgarmaydi — AR va kabinet videoning
 * faqat shu qismini, shu burilishda ko'rsatadi: sifat yo'qolmaydi, qayta siqish kutilmaydi, istalgan payt qaytarsa bo'ladi
 */
function normalizeVideoEdit(input, page) {
  const rotation = Number(input?.rotation) || 0;
  if (![0, 90, 180, 270].includes(rotation)) throw new HttpError(400, 'Burilish 0, 90, 180 yoki 270 daraja bo\'lsin');
  const duration = Number(page.videoInfo?.duration) || null;
  let start = Math.max(0, Number(input?.start) || 0);
  let end = input?.end === null || input?.end === undefined || input?.end === '' ? null : Number(input.end);
  if (end !== null && !Number.isFinite(end)) throw new HttpError(400, 'Video oxiri noto\'g\'ri');
  if (duration) {
    start = Math.min(start, duration);
    // Oxirigacha tanlangan bo'lsa — cheklov yo'q (video aylanib o'ynayveradi)
    if (end !== null && end >= duration - 0.05) end = null;
  }
  const clipEnd = end ?? duration;
  if ((end !== null && end - start < MIN_CLIP_SECONDS) || (clipEnd && clipEnd - start < MIN_CLIP_SECONDS)) {
    throw new HttpError(400, `Kesilgan qism kamida ${MIN_CLIP_SECONDS} soniya bo'lsin`);
  }
  if (start === 0 && end === null && rotation === 0) return undefined;
  return { start: roundTime(start), end: end === null ? null : roundTime(end), rotation };
}

/** Sahifa sozlamalari: nomi, AR'da ko'rinadigan matn va havola tugmasi, video maskasi, kesish va burish */
export async function updatePageSettings(album, pageId, settings) {
  const page = findPageOrFail(album, pageId);
  if (settings.title !== undefined) page.title = cleanText(settings.title, 100);
  if (settings.caption !== undefined) page.caption = cleanText(settings.caption, 300);
  if (settings.link !== undefined) {
    const url = normalizeLink(settings.link?.url);
    page.link = url ? { url, label: cleanText(settings.link?.label, 40) } : undefined;
  }
  if (settings.mask !== undefined) page.mask = normalizeMask(settings.mask, page.mask);
  if (settings.videoEdit !== undefined) page.videoEdit = normalizeVideoEdit(settings.videoEdit, page);
  album.updatedAt = new Date().toISOString();
  await albumRepository.saveAlbum(album);
  return page;
}

/** O'z maskasi (oq — video ko'rinadi, shaffof — surat ko'rinadi). Eski maska rasmi saqlangandan keyin o'chiriladi */
export async function setPageMaskImage(album, pageId, maskPath) {
  const page = findPageOrFail(album, pageId);
  const previous = page.mask?.image;
  page.mask = { shape: 'custom', radius: page.mask?.radius ?? 12, feather: page.mask?.feather ?? 4, image: maskPath };
  album.updatedAt = new Date().toISOString();
  await albumRepository.saveAlbum(album);
  if (previous && previous !== maskPath) await removeUpload(previous);
  return page;
}

async function findPage(albumId, pageId) {
  const album = await albumRepository.findAlbum(albumId);
  const page = album?.pages.find((item) => item.id === pageId);
  return page ? { album, page } : null;
}

/** Video holatini (navbatda, siqilmoqda, xato...) yangilaydi. Sahifa o'chirilgan bo'lsa — null */
export async function updateVideoInfo(albumId, pageId, patch) {
  const found = await findPage(albumId, pageId);
  if (!found) return null;
  found.page.videoInfo = { ...found.page.videoInfo, ...patch };
  await albumRepository.saveAlbum(found.album);
  return found.page;
}

/**
 * Siqilgan videoni sahifaga ulaydi. Tartib muhim: avval fayl albom papkasiga to'liq ko'chiriladi,
 * keyin bazadagi manzil almashtiriladi, eski fayl esa faqat baza muvaffaqiyatli yozilgandan keyin o'chiriladi.
 * Shunda istalgan bosqichda xato bo'lsa ham sahifa ishlab turgan videosiz qolmaydi.
 */
export async function applyProcessedVideo(albumId, pageId, { sourcePath, tempFile, videoInfo }) {
  const finalPath = tempFile ? `${albumId}/video-${generateId()}.mp4` : sourcePath;
  if (tempFile) await fs.rename(tempFile, path.join(UPLOADS_DIR, finalPath));

  const found = await findPage(albumId, pageId);
  // Siqish davomida sahifa o'chirilgan yoki videosi almashtirilgan — natija endi kerak emas
  if (!found || found.page.video !== sourcePath) {
    if (finalPath !== sourcePath) await removeUpload(finalPath);
    return null;
  }

  const { album, page } = found;
  const previousInfo = page.videoInfo;
  page.video = finalPath;
  page.videoInfo = { ...previousInfo, ...videoInfo, fileName: path.posix.basename(finalPath), error: undefined };
  try {
    await albumRepository.saveAlbum(album);
  } catch (error) {
    page.video = sourcePath;
    page.videoInfo = previousInfo;
    if (finalPath !== sourcePath) await removeUpload(finalPath);
    throw error;
  }
  if (finalPath !== sourcePath) await removeUpload(sourcePath);
  return page;
}

function publicMask(mask) {
  if (!mask || mask.shape === 'none' || (mask.shape === 'custom' && !mask.image)) return null;
  return { shape: mask.shape, radius: mask.radius, feather: mask.feather, ...(mask.shape === 'custom' ? { url: uploadUrl(mask.image) } : {}) };
}

/** Ko'ruvchi (viewer) uchun ochiq ma'lumot: faqat tayyor markerlar, ularga mos videolar va studiya brendi */
export async function getPublicAlbum(albumId) {
  const album = await getAlbumOrFail(albumId);
  // Fotograf brendi yo'q (foydalanuvchi talabi): mijoz sahifasida doim tizim brendi NEXTLABEL
  const base = { id: album.id, title: album.title };
  // Test muddati tugagan va aktivlashtirilmagan albom QR orqali ochilmaydi
  if (albumBilling(album).state === 'expired') return { ...base, ready: false, expired: true, targets: [] };
  if (!album.targets) return { ...base, ready: false, targets: [] };

  // Aktiv albomga keyin qo'shilgan rasmning testi tugab, aktivlashtirilmagan bo'lsa — QR da ko'rinmaydi
  const pagesById = new Map(album.pages.filter((page) => pageBilling(album, page).state !== 'expired').map((page) => [page.id, page]));
  // Marker indeksi .mind fayl ichidagi tartib bilan bir xil bo'lishi shart,
  // o'chirilgan sahifalar esa tashlab ketiladi (indeks saqlanadi)
  const targets = album.targets.pageIds
    .map((pageId, index) => ({ index, page: pagesById.get(pageId) }))
    .filter((item) => item.page)
    .map(({ index, page }) => ({
      index,
      pageId: page.id,
      videoUrl: uploadUrl(page.video),
      aspect: page.height / page.width,
      title: page.title || '',
      caption: page.caption || '',
      link: page.link || null,
      mask: publicMask(page.mask),
      videoEdit: page.videoEdit || null,
    }));

  return {
    ...base,
    ready: targets.length > 0,
    mindUrl: uploadUrl(album.targets.file),
    targets,
  };
}
