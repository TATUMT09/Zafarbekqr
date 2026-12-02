import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { FFMPEG_PATH, FFPROBE_PATH } from '../config.js';

const require = createRequire(import.meta.url);
// Xato xabariga ffmpeg chiqishining faqat oxiri kerak — butun log xotirani to'ldirmasin
const STDERR_TAIL_BYTES = 8192;

/** npm paketi o'rnatilmagan yoki binar fayl yuklab olinmagan bo'lsa — tizimdagi PATH ishlatiladi */
function packageBinary(load, fallbackName) {
  try {
    const binaryPath = load();
    if (binaryPath && fs.existsSync(binaryPath)) return binaryPath;
  } catch {
    // Paket shu platformani qo'llamasa yoki umuman o'rnatilmagan bo'lsa — PATH'dagisini sinaymiz
  }
  return fallbackName;
}

export const ffmpegPath = FFMPEG_PATH || packageBinary(() => require('ffmpeg-static'), 'ffmpeg');
export const ffprobePath = FFPROBE_PATH || packageBinary(() => require('@ffprobe-installer/ffprobe').path, 'ffprobe');

/**
 * Tashqi dasturni ishga tushiradi. stdout to'liq qaytariladi (yoki onStdoutLine'ga satrma-satr beriladi),
 * stderr'ning faqat oxiri saqlanadi. signal bekor qilinsa jarayon o'ldiriladi.
 */
export function runProcess(binary, args, { signal, onStdoutLine, lowPriority = false } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    // Bekor qilinganda jarayon o'ldiriladi, Promise esa jarayon to'liq yopilgach tugaydi —
    // aks holda Windows'da fayl hali band bo'lib, uni o'chirib bo'lmaydi
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    if (lowPriority && child.pid) {
      try {
        // Serverdagi boshqa saytlar sekinlashmasligi uchun siqish eng past ustuvorlikda ishlaydi
        os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
      } catch (error) {
        console.warn('Jarayon ustuvorligini pasaytirib bo\'lmadi:', error.message);
      }
    }

    let stdout = '';
    let pendingLine = '';
    let stderrTail = '';
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (!onStdoutLine) {
        stdout += chunk;
        return;
      }
      const lines = (pendingLine + chunk).split(/\r?\n/);
      pendingLine = lines.pop();
      lines.forEach(onStdoutLine);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_BYTES);
    });

    child.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort);
      settle(reject, error);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        settle(reject, signal.reason);
        return;
      }
      if (code === 0) {
        settle(resolve, { stdout, stderr: stderrTail });
        return;
      }
      const lastLines = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
      settle(reject, new Error(`${path.basename(binary)} xato bilan tugadi (kod ${code}): ${lastLines}`));
    });
  });
}

let capabilitiesPromise = null;

/** ffmpeg/ffprobe mavjudligi va kerakli filtrlar. Natija keshlanadi — o'zgarsa serverni qayta ishga tushiring */
export function detectFfmpeg() {
  capabilitiesPromise ??= (async () => {
    try {
      const [version, filters] = await Promise.all([
        runProcess(ffmpegPath, ['-hide_banner', '-version']),
        runProcess(ffmpegPath, ['-hide_banner', '-filters']),
        runProcess(ffprobePath, ['-hide_banner', '-version']),
      ]);
      return {
        available: true,
        // "6.1.1-essentials_build-www.gyan.dev" yoki "6.1.1-static ..." → "6.1.1"
        version: version.stdout.match(/ffmpeg version n?(\d+(?:\.\d+)*)/)?.[1] || 'noma\'lum',
        // HDR (iPhone) videolarni ranglarni buzmasdan oddiy ekranga moslash uchun kerak
        canToneMap: /\szscale\s/.test(filters.stdout),
      };
    } catch (error) {
      return { available: false, reason: error.code === 'ENOENT' ? 'ffmpeg yoki ffprobe topilmadi' : error.message };
    }
  })();
  return capabilitiesPromise;
}
