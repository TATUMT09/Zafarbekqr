import fs from 'node:fs/promises';
import path from 'node:path';
import { PROCESSING_DIR, UPLOADS_DIR, VIDEO_CRF, VIDEO_PRESET } from '../config.js';
import { HttpError } from '../utils/http-error.js';
import * as albumService from './album-service.js';
import { detectFfmpeg } from './ffmpeg.js';
import { optimizeVideo, probeVideo, summarizeVideo } from './video-service.js';

/*
 * Videolar fonda, navbat bilan bittadan va butunlay avtomatik siqiladi — admin panelda bu jarayon ko'rinmaydi.
 * Siqish tugaguncha sahifa asl video bilan ishlab turadi, shuning uchun hech kim kutib o'tirmaydi.
 */

const ACTIVE_STATUSES = new Set(['queued', 'processing']);
const queue = [];
let activeJob = null;

function extensionLabel(filePath) {
  return path.extname(filePath).slice(1) || 'video';
}

function shortError(error) {
  return String(error?.message || error).slice(0, 300);
}

/** Yuklangan videoni tekshiradi va bazaga yoziladigan boshlang'ich ma'lumotni qaytaradi */
export async function describeUploadedVideo(albumId, file) {
  const info = { albumId, originalName: file.originalname, originalSize: file.size, size: file.size };
  const ffmpeg = await detectFfmpeg();
  if (!ffmpeg.available) {
    return { ...info, status: 'skipped', error: `Video siqilmadi: ${ffmpeg.reason}` };
  }
  let probe;
  try {
    probe = await probeVideo(file.path);
  } catch (error) {
    console.warn('Yuklangan video o\'qilmadi:', file.originalname, error.message);
    throw new HttpError(400, 'Video faylni o\'qib bo\'lmadi. Fayl buzilgan yoki video emas.');
  }
  const summary = summarizeVideo(probe, extensionLabel(file.originalname || file.path));
  return { ...info, ...summary, originalFormat: summary.format, status: 'queued' };
}

export function enqueueVideo(albumId, pageId) {
  if (activeJob?.pageId === pageId || queue.some((job) => job.pageId === pageId)) return;
  queue.push({ albumId, pageId });
  drainQueue();
}

/** Albom yoki sahifa o'chirilishidan oldin chaqiriladi: ffmpeg fayllarni band qilib turmasin */
export async function cancelVideoJobs({ albumId, pageId }) {
  const matches = (job) => (pageId ? job.pageId === pageId : job.albumId === albumId);
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    if (matches(queue[index])) queue.splice(index, 1);
  }
  if (activeJob && matches(activeJob)) {
    activeJob.controller.abort();
    await activeJob.done;
  }
}

/** Server to'xtatilayotganda ffmpeg'ni to'xtatadi. Bazadagi holat "processing" qoladi — qayta ishga tushganda davom etadi */
export async function stopVideoProcessing() {
  queue.length = 0;
  if (!activeJob) return;
  activeJob.controller.abort();
  await activeJob.done;
}

/**
 * Siqish funksiyasidan oldin yuklangan videoni ham avtomatik navbatga qo'yadi.
 * O'qib bo'lmaydigan fayl belgilanib qo'yiladi — har ishga tushishda qayta urinilmasin, asl video ishlayveradi.
 */
async function queueLegacyVideo(album, page) {
  const filePath = path.join(UPLOADS_DIR, page.video);
  let stat;
  let probe;
  try {
    [stat, probe] = await Promise.all([fs.stat(filePath), probeVideo(filePath)]);
  } catch (error) {
    console.warn('Eski videoni o\'qib bo\'lmadi, siqilmaydi:', page.video, error.message);
    await albumService.updateVideoInfo(album.id, page.id, { albumId: album.id, status: 'skipped', error: shortError(error) });
    return;
  }
  const summary = summarizeVideo(probe, extensionLabel(page.video));
  await albumService.updateVideoInfo(album.id, page.id, {
    albumId: album.id,
    originalName: path.posix.basename(page.video),
    originalSize: stat.size,
    originalFormat: summary.format,
    size: stat.size,
    ...summary,
    status: 'queued',
  });
  enqueueVideo(album.id, page.id);
}

async function drainQueue() {
  if (activeJob) return;
  while (queue.length > 0) {
    const job = queue.shift();
    const controller = new AbortController();
    // processJob xatolarni o'zi ushlaydi; bu yerdagi catch navbat hech qachon to'xtab qolmasligi uchun
    const done = processJob(job, controller.signal).catch((error) => console.error('Video navbatida kutilmagan xato:', error));
    activeJob = { ...job, controller, done };
    await activeJob.done;
  }
  activeJob = null;
}

async function processJob({ albumId, pageId }, signal) {
  const album = await albumService.getAlbumOrFail(albumId).catch(() => null);
  const page = album?.pages.find((item) => item.id === pageId);
  if (!page) return;

  const sourcePath = page.video;
  const tempBase = path.join(PROCESSING_DIR, `${pageId}-${albumService.generateId()}`);
  const startedAt = Date.now();
  try {
    await fs.mkdir(PROCESSING_DIR, { recursive: true });
    await albumService.updateVideoInfo(albumId, pageId, { status: 'processing', error: undefined });
    const outcome = await optimizeVideo({ inputPath: path.join(UPLOADS_DIR, sourcePath), tempBase, signal });
    const encoded = outcome.result !== 'original';
    const applied = await albumService.applyProcessedVideo(albumId, pageId, {
      sourcePath,
      tempFile: outcome.filePath,
      videoInfo: {
        status: 'ready',
        result: outcome.result,
        originalSize: outcome.sourceSize,
        size: outcome.size,
        // filePath yo'q — asl fayl (masalan .mov) o'zgarishsiz qoldi
        ...summarizeVideo(outcome.info, outcome.filePath ? 'mp4' : extensionLabel(sourcePath)),
        ...(encoded ? { crf: VIDEO_CRF, preset: VIDEO_PRESET } : {}),
        processingSeconds: Math.round((Date.now() - startedAt) / 1000),
        processedAt: new Date().toISOString(),
      },
    });
    if (applied) {
      const saved = 100 - Math.round((outcome.size / outcome.sourceSize) * 100);
      console.log(`Video tayyor (${outcome.result}): ${sourcePath} → ${applied.video}, `
        + `${(outcome.sourceSize / 1048576).toFixed(1)} MB → ${(outcome.size / 1048576).toFixed(1)} MB (${saved}% tejaldi)`);
    }
  } catch (error) {
    // Bekor qilingan (sahifa/albom o'chirilgan) — bazaga yozadigan narsa yo'q
    if (signal.aborted) return;
    console.error(`Video siqilmadi (${sourcePath}):`, error);
    // Sahifa asl video bilan ishlashda davom etadi — faqat holatni belgilaymiz
    await albumService.updateVideoInfo(albumId, pageId, { status: 'failed', error: shortError(error) })
      .catch((saveError) => console.error('Video holatini saqlab bo\'lmadi:', saveError.message));
  } finally {
    await removeTempFiles(path.basename(tempBase));
  }
}

async function removeTempFiles(prefix) {
  const names = await fs.readdir(PROCESSING_DIR).catch(() => []);
  await Promise.all(names.filter((name) => name.startsWith(prefix)).map((name) => (
    fs.rm(path.join(PROCESSING_DIR, name), { force: true })
      .catch((error) => console.error('Vaqtinchalik faylni o\'chirib bo\'lmadi:', name, error.message))
  )));
}

/**
 * Server ishga tushganda: yarim qolgan vaqtinchalik fayllarni tozalaydi, tugallanmagan siqishlarni davom ettiradi
 * va hali siqilmagan eski videolarni ham navbatga qo'yadi
 */
export async function resumeVideoProcessing() {
  // Biror fayl o'chmasa ham (masalan, hali band) navbat baribir tiklanadi — yangi fayllar boshqa nom oladi
  await removeTempFiles('');
  const ffmpeg = await detectFfmpeg();
  if (!ffmpeg.available) return;
  const albums = await albumService.listAlbums();
  for (const album of albums) {
    for (const page of album.pages) {
      if (ACTIVE_STATUSES.has(page.videoInfo?.status)) enqueueVideo(album.id, page.id);
      else if (!page.videoInfo) await queueLegacyVideo(album, page);
    }
  }
}
