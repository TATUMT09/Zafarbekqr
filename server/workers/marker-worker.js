/*
 * AR marker (.mind) tayyorlovchi alohida jarayon (marker-builder.js ishga tushiradi, eng past ustuvorlikda).
 * Rasm ffmpeg bilan piksellarga o'qiladi (EXIF burilishi hisobga olinadi — brauzerdagidek), keyin MindAR kompilyatori
 * (CPU) ishlaydi. Asosiy server bu paytda bloklanmaydi
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { NodeCompiler, prepareBackend } from '../vendor/mind-ar-compiler/node-compiler.js';

// Juda katta rasm xotirani to'ldirmasin (albom rasmlari brauzerda 1200 px gacha kichraytiriladi)
const MAX_PIXELS = 40_000_000;
const STDERR_TAIL_BYTES = 16384;

function run(binary, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(chunks), stderr });
      else reject(new Error(`ffmpeg xato bilan tugadi (kod ${code}): ${stderr.trim().split(/\r?\n/).slice(-2).join(' | ')}`));
    });
  });
}

/** Rasm → { width, height, rgba }. O'lcham ffmpeg chiqishidan olinadi (burilgan rasmda eni va bo'yi almashadi) */
async function readImage(ffmpeg, imagePath) {
  const { stdout, stderr } = await run(ffmpeg, ['-hide_banner', '-i', imagePath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  const output = stderr.slice(stderr.lastIndexOf('Output #0'));
  const size = output.match(/Video: rawvideo\b[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  if (!size) throw new Error('Rasm o\'lchamini aniqlab bo\'lmadi');
  const width = Number(size[1]);
  const height = Number(size[2]);
  if (width * height > MAX_PIXELS) throw new Error(`Rasm juda katta: ${width}x${height}`);
  if (stdout.length !== width * height * 4) throw new Error(`Rasm to'liq o'qilmadi: ${stdout.length} bayt, ${width}x${height}`);
  return { width, height, rgba: new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.length) };
}

let backend = null;

process.on('message', async (job) => {
  try {
    backend ??= prepareBackend();
    await backend;
    const image = await readImage(job.ffmpeg, job.imagePath);
    const compiler = new NodeCompiler();
    await compiler.compileImageTargets([image], () => {});
    await fs.writeFile(job.outPath, compiler.exportData());
    process.send({ id: job.id, ok: true });
  } catch (error) {
    process.send({ id: job.id, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
});

// Asosiy server to'xtasa (aloqa uzilsa) — bu jarayon ham yopiladi, yetim qolmaydi
process.on('disconnect', () => process.exit(0));
