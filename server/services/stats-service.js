import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STATS_FILE } from '../config.js';
import * as albumRepository from '../db/album-repository.js';
import { ipKey } from './auth-service.js';

/*
 * Ko'rishlar statistikasi: QR orqali ochilishlar, AR boshlanishlar, suratlar jonlanishi va noyob qurilmalar.
 * Har bir hodisada fayl yozilmaydi — hisoblagichlar xotirada yig'ilib, 15 soniyada bir marta saqlanadi.
 * Shaxsiy ma'lumot saqlanmaydi: qurilma faqat tasodifiy belgi xeshi bilan sanaladi.
 */

const FLUSH_MS = 15_000;
const MAX_DEVICES_PER_ALBUM = 50_000;
const DAYS_KEPT = 400;
const DAY_MS = 86_400_000;
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
// Bitta qurilma sahifani qayta-qayta ochsa yoki kamerani surat ustida qimirlatsa — soni sun'iy oshmasin
const REPEAT_WINDOW_MS = { open: 30 * 60 * 1000, start: 30 * 60 * 1000, found: 2 * 60 * 1000 };
const MAX_EVENTS_PER_MINUTE = 120;

let data = null;
let loading = null;
let dirty = false;
let flushTimer = null;
let writing = Promise.resolve();
const recentEvents = new Map();
const ipCounters = new Map();

function emptyStats() {
  return { opens: 0, starts: 0, found: 0, qrDownloads: 0, devices: new Set(), daily: {}, pages: {}, lastOpenAt: null };
}

function load() {
  loading ??= (async () => {
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(STATS_FILE, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Buzilgan faylni o'chirib yubormaymiz — nusxasi qoladi, statistika yangidan boshlanadi
        console.error('Statistika faylini o\'qib bo\'lmadi:', error.message);
        await fs.rename(STATS_FILE, `${STATS_FILE}.broken-${Date.now()}`).catch(() => {});
      }
      raw = {};
    }
    data = { albums: {} };
    for (const [albumId, stats] of Object.entries(raw.albums || {})) {
      data.albums[albumId] = { ...emptyStats(), ...stats, devices: new Set(stats.devices || []) };
    }
  })();
  return loading;
}

function dayKey(time = Date.now()) {
  return new Date(time + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
}

function statsFor(albumId) {
  data.albums[albumId] ??= emptyStats();
  return data.albums[albumId];
}

function scheduleFlush() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushStats();
  }, FLUSH_MS);
  flushTimer.unref();
}

// Xotiradagi jadvallar chegarasi: soxta so'rovlar oqimida ham xotira o'smaydi va har hodisada butun jadval aylanmaydi
const MAX_RECENT_EVENTS = 200_000;
const MAX_IP_COUNTERS = 50_000;
// Butun server bo'yicha daqiqasiga hodisalar — ko'p IP dan kelgan oqim ham statistikani va serverni band qilmasin
const MAX_EVENTS_PER_MINUTE_TOTAL = 6_000;
let lastSweep = 0;
let totalMinute = 0;
let totalCount = 0;

/** Muddati o'tgan yozuvlar daqiqada bir marta tozalanadi; to'lib ketsa eng eskilari (Map tartibi bo'yicha) chiqariladi */
function sweep(now) {
  if (now - lastSweep < 60_000 && recentEvents.size < MAX_RECENT_EVENTS && ipCounters.size < MAX_IP_COUNTERS) return;
  lastSweep = now;
  const minute = Math.floor(now / 60_000);
  for (const [item, expires] of recentEvents) if (expires < now) recentEvents.delete(item);
  for (const [ip, entry] of ipCounters) if (entry.minute !== minute) ipCounters.delete(ip);
  for (const [item] of recentEvents) {
    if (recentEvents.size <= MAX_RECENT_EVENTS * 0.75) break;
    recentEvents.delete(item);
  }
  for (const [ip] of ipCounters) {
    if (ipCounters.size <= MAX_IP_COUNTERS * 0.75) break;
    ipCounters.delete(ip);
  }
}

function isRepeat(key, windowMs) {
  const now = Date.now();
  if ((recentEvents.get(key) ?? 0) > now) return true;
  recentEvents.set(key, now + windowMs);
  return false;
}

function overLimit(ip) {
  const now = Date.now();
  sweep(now);
  const minute = Math.floor(now / 60_000);
  if (totalMinute !== minute) {
    totalMinute = minute;
    totalCount = 0;
  }
  totalCount += 1;
  if (totalCount > MAX_EVENTS_PER_MINUTE_TOTAL) return true;
  const entry = ipCounters.get(ip);
  if (!entry || entry.minute !== minute) {
    ipCounters.set(ip, { minute, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_EVENTS_PER_MINUTE;
}

function pruneOldDays(stats) {
  const keys = Object.keys(stats.daily);
  if (keys.length <= DAYS_KEPT) return;
  const oldest = dayKey(Date.now() - DAYS_KEPT * DAY_MS);
  for (const key of keys) if (key < oldest) delete stats.daily[key];
}

/** Ko'ruvchi sahifadan kelgan hodisa: open (QR ochildi), start (AR boshlandi), found (surat jonlandi) */
export async function recordPublicEvent(albumId, { type, pageId, device }, ip) {
  if (!Object.hasOwn(REPEAT_WINDOW_MS, type) || overLimit(ipKey(ip))) return false;
  const album = await albumRepository.findAlbum(String(albumId));
  if (!album) return false;
  if (type === 'found' && !album.pages.some((page) => page.id === pageId)) return false;
  const deviceId = /^[\w-]{8,64}$/.test(String(device || '')) ? String(device) : null;

  await load();
  const visitor = deviceId || `ip:${ip}`;
  if (isRepeat(`${type}:${album.id}:${type === 'found' ? pageId : ''}:${visitor}`, REPEAT_WINDOW_MS[type])) return false;

  const stats = statsFor(album.id);
  const today = dayKey();
  const day = (stats.daily[today] ??= { opens: 0, starts: 0, found: 0 });
  if (type === 'open') {
    stats.opens += 1;
    day.opens += 1;
    stats.lastOpenAt = new Date().toISOString();
    if (deviceId && stats.devices.size < MAX_DEVICES_PER_ALBUM) {
      stats.devices.add(crypto.createHash('sha256').update(`${album.id}:${deviceId}`).digest('base64url').slice(0, 12));
    }
  } else if (type === 'start') {
    stats.starts += 1;
    day.starts += 1;
  } else {
    stats.found += 1;
    day.found += 1;
    stats.pages[pageId] = (stats.pages[pageId] || 0) + 1;
  }
  pruneOldDays(stats);
  scheduleFlush();
  return true;
}

export async function recordQrDownload(albumId) {
  await load();
  statsFor(albumId).qrDownloads += 1;
  scheduleFlush();
}

/** Albom statistikasi: jami ko'rsatkichlar, oxirgi `days` kun bo'yicha grafik va har bir sahifa */
export async function getAlbumStats(albumId, days = 30) {
  await load();
  const stats = data.albums[albumId] || emptyStats();
  const daily = [];
  for (let index = days - 1; index >= 0; index -= 1) {
    const date = dayKey(Date.now() - index * DAY_MS);
    daily.push({ date, opens: 0, starts: 0, found: 0, ...stats.daily[date] });
  }
  return {
    opens: stats.opens,
    starts: stats.starts,
    found: stats.found,
    qrDownloads: stats.qrDownloads,
    uniqueDevices: stats.devices.size,
    lastOpenAt: stats.lastOpenAt,
    pages: { ...stats.pages },
    daily,
  };
}

/** Albomlar ro'yxati uchun qisqa ko'rsatkich */
export async function getSummaries(albumIds) {
  await load();
  return Object.fromEntries(albumIds.map((albumId) => {
    const stats = data.albums[albumId];
    return [albumId, { opens: stats?.opens || 0, found: stats?.found || 0 }];
  }));
}

export async function removeAlbumStats(albumId) {
  await load();
  if (!data.albums[albumId]) return;
  delete data.albums[albumId];
  scheduleFlush();
}

async function writeStats() {
  if (!data || !dirty) return;
  dirty = false;
  const snapshot = JSON.stringify(data, (_key, value) => (value instanceof Set ? [...value] : value));
  try {
    await fs.mkdir(path.dirname(STATS_FILE), { recursive: true });
    const tempFile = `${STATS_FILE}.tmp`;
    await fs.writeFile(tempFile, snapshot);
    await fs.rename(tempFile, STATS_FILE);
  } catch (error) {
    // Keyingi safar qayta urinamiz — hisoblagichlar xotirada turibdi
    dirty = true;
    throw error;
  }
}

/** Navbat bilan yozadi (taymer va server to'xtashi bir vaqtga to'g'ri kelsa ham fayl buzilmaydi) */
export function flushStats() {
  writing = writing.then(writeStats).catch((error) => console.error('Statistikani saqlab bo\'lmadi:', error.message));
  return writing;
}
