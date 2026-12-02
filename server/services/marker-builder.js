import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPLOADS_DIR } from '../config.js';
import * as albumService from './album-service.js';
import { ffmpegPath } from './ffmpeg.js';

/*
 * AR markerlarni server tayyorlaydi (foydalanuvchi talabi, 2026-10-29: "telefon ilovasi qotmasin"). Telefon kabineti
 * markerni o'zi ishlamaydi — rasm yuklangach shu yerga so'rov yuboradi; ilova yopilsa ham ish davom etadi.
 * Kompyuter brauzeri avvalgidek o'zi tayyorlaydi. Navbat bitta, rasmlar bittadan, alohida jarayonda va eng past
 * ustuvorlikda — server va undagi boshqa saytlar sekinlashmaydi
 */

const WORKER_PATH = fileURLToPath(new URL('../workers/marker-worker.js', import.meta.url));
// Bitta rasm bir necha soniya; osilib qolgan jarayon navbatni to'xtatib qo'ymasin
const JOB_TIMEOUT_MS = 3 * 60 * 1000;
// Ish tugagach jarayon (~250 MB xotira) yopiladi; ketma-ket kelgan albomlar uchun biroz kutadi
const IDLE_EXIT_MS = 60 * 1000;
// Uzoq ishlagan jarayon vaqti-vaqti bilan yangilanadi — xotira asta-sekin to'lib qolmasin
const JOBS_PER_WORKER = 40;

// Kompyuter brauzeri markerni o'zi tayyorlaydi; shuncha vaqtda tayyorlamasa (oyna yopilgan, xato) — server tayyorlaydi.
// Shunda QR hech qachon "albom tayyor emas" bo'lib qolib ketmaydi
const FALLBACK_DELAY_MS = 90 * 1000;

const queue = [];
// albumId → { state: 'queued' | 'building' | 'failed', done, total }
const states = new Map();
const fallbackTimers = new Map();
let draining = false;
let worker = null;
let jobCounter = 0;

/** Kabinet uchun holat: null — serverda hech narsa tayyorlanmayapti */
export function buildStatus(albumId) {
  const state = states.get(albumId);
  return state ? { ...state } : null;
}

/**
 * Markeri yo'q rasmlarni navbatga qo'yadi. false — tayyorlanadigan rasm yo'q.
 * urgent — foydalanuvchi hozir kutyapti (telefondan yuklandi): navbat boshiga, eski "osilib qolgan" albomlardan oldin
 */
export function requestBuild(album, { urgent = true } = {}) {
  const pending = albumService.pagesNeedingMarkers(album);
  const current = states.get(album.id);
  if (current && current.state !== 'failed') {
    const position = queue.indexOf(album.id);
    if (urgent) {
      current.urgent = true;
      if (position > 0) {
        queue.splice(position, 1);
        queue.unshift(album.id);
      }
    }
    return true;
  }
  if (!pending.length) {
    states.delete(album.id);
    return false;
  }
  states.set(album.id, { state: 'queued', done: 0, total: pending.length, urgent });
  if (urgent) queue.unshift(album.id);
  else queue.push(album.id);
  drain();
  return true;
}

/** Zaxira: brauzer FALLBACK_DELAY_MS ichida markerni yubormasa — server o'zi tayyorlaydi (yubormasa bo'sh ish) */
export function requestBuildLater(albumId) {
  clearTimeout(fallbackTimers.get(albumId));
  fallbackTimers.set(albumId, setTimeout(async () => {
    fallbackTimers.delete(albumId);
    const album = await albumService.getAlbumOrFail(albumId).catch(() => null);
    if (album && albumService.pagesNeedingMarkers(album).length) requestBuild(album, { urgent: false });
  }, FALLBACK_DELAY_MS).unref());
}

/** Server ishga tushganda: markeri yo'q rasmli albomlar (oldin brauzer tugatmagan) navbat oxiriga qo'yiladi */
export async function resumeMarkerBuilds() {
  for (const album of await albumService.listAlbums()) {
    if (albumService.pagesNeedingMarkers(album).length) requestBuild(album, { urgent: false });
  }
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const albumId = queue.shift();
      try {
        const outcome = await buildAlbum(albumId);
        // Fon ishi shoshilinch ishga yo'l berdi — qolgan rasmlari keyin
        if (outcome === 'yield') queue.push(albumId);
        else if (outcome === 'failed') states.set(albumId, { ...states.get(albumId), state: 'failed' });
        else states.delete(albumId);
      } catch (error) {
        console.error('Markerlarni tayyorlashda kutilmagan xato:', albumId, error);
        states.set(albumId, { ...states.get(albumId), state: 'failed' });
      }
    }
  } finally {
    draining = false;
    scheduleIdleExit();
  }
}

/**
 * Albomning markeri yo'q rasmlari bittadan; oxirida umumiy fayl yig'iladi. Qaytaradi: 'done', 'failed' (tayyorlab
 * bo'lmagan rasm bor) yoki 'yield' (fon ishi navbatda kutayotgan shoshilinch ishga yo'l berdi)
 */
async function buildAlbum(albumId) {
  const state = states.get(albumId);
  const failed = new Set();
  for (;;) {
    if (!state.urgent && queue.some((id) => states.get(id)?.urgent)) {
      state.state = 'queued';
      return 'yield';
    }
    const album = await albumService.getAlbumOrFail(albumId).catch(() => null);
    if (!album) return 'done';
    const pendingIds = albumService.pagesNeedingMarkers(album).filter((id) => !failed.has(id));
    state.total = state.done + pendingIds.length;
    if (!pendingIds.length) break;
    state.state = 'building';
    const page = album.pages.find((item) => item.id === pendingIds[0]);
    const file = `${album.id}/target-${albumService.generateId()}.mind`;
    const outPath = path.join(UPLOADS_DIR, file);
    try {
      await runJob({ imagePath: path.join(UPLOADS_DIR, page.image), outPath });
    } catch (error) {
      console.error(`Marker tayyorlanmadi (${page.image}):`, error.message);
      failed.add(page.id);
      await fs.rm(outPath, { force: true }).catch(() => {});
      continue;
    }
    // Ishlash davomida rasm o'chirilgan, almashtirilgan yoki kompyuter brauzeri markerni o'zi yuborgan bo'lishi mumkin
    const fresh = await albumService.getAlbumOrFail(albumId).catch(() => null);
    const current = fresh?.pages.find((item) => item.id === page.id);
    if (current && current.image === page.image && !current.target) {
      await albumService.setPageTarget(fresh, page.id, file);
      state.done += 1;
    } else {
      await fs.rm(outPath, { force: true }).catch(() => {});
    }
  }
  const album = await albumService.getAlbumOrFail(albumId).catch(() => null);
  if (album) await albumService.mergeTargets(album);
  return failed.size > 0 ? 'failed' : 'done';
}

function startWorker() {
  const child = fork(WORKER_PATH, [], {
    execArgv: ['--max-old-space-size=1536'],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  try {
    os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
  } catch (error) {
    console.warn('Marker jarayoni ustuvorligini pasaytirib bo\'lmadi:', error.message);
  }
  const entry = { child, jobs: 0, idleTimer: null, pending: new Map() };
  child.on('message', (message) => {
    const job = entry.pending.get(message.id);
    if (!job) return;
    entry.pending.delete(message.id);
    if (message.ok) job.resolve();
    else job.reject(new Error(message.error));
  });
  child.on('exit', (code, signal) => {
    for (const job of entry.pending.values()) job.reject(new Error(`Marker jarayoni to'xtadi (${signal || code})`));
    entry.pending.clear();
    clearTimeout(entry.idleTimer);
    if (worker === entry) worker = null;
  });
  return entry;
}

function stopWorker(entry = worker) {
  if (!entry) return;
  if (worker === entry) worker = null;
  clearTimeout(entry.idleTimer);
  entry.child.kill('SIGKILL');
}

function runJob(payload) {
  if (worker && worker.jobs >= JOBS_PER_WORKER) stopWorker();
  worker ??= startWorker();
  const entry = worker;
  clearTimeout(entry.idleTimer);
  entry.jobs += 1;
  const id = ++jobCounter;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.pending.delete(id);
      stopWorker(entry);
      reject(new Error('Vaqt tugadi'));
    }, JOB_TIMEOUT_MS);
    entry.pending.set(id, {
      resolve: () => { clearTimeout(timer); resolve(); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    entry.child.send({ id, ffmpeg: ffmpegPath, ...payload });
  });
}

function scheduleIdleExit() {
  if (!worker) return;
  const entry = worker;
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (!draining && entry.pending.size === 0) stopWorker(entry);
  }, IDLE_EXIT_MS);
}

/** Server to'xtatilayotganda: marker jarayoni yetim qolmasin (yarim qolgan albom telefon qayta so'raganda davom etadi) */
export function stopMarkerBuilder() {
  queue.length = 0;
  for (const timer of fallbackTimers.values()) clearTimeout(timer);
  fallbackTimers.clear();
  stopWorker();
}
