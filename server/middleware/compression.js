import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

/*
 * Siqish (brotli/gzip) — nginx bu ilovada siqmaydi.
 * Fayllar (JS/CSS/HTML): kabinet ~330 KB o'rniga ~55 KB, QR ochilganda ko'ruvchi ~3,9 MB o'rniga ~0,6 MB — sekin mobil internetda ham tez ochiladi.
 * Siqilgan fayl xotirada turadi (bir marta siqiladi), fayl o'zgarsa (deploy) qaytadan siqiladi. API javoblari (JSON) ham siqiladi
 */

const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

const TEXT_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};
// Juda kichik faylni siqishdan foyda yo'q; kattasini (MindAR ~2 MB) brotli 11 sekin siqadi — 9 deyarli shunday kichraytiradi
const MIN_BYTES = 1024;
const MAX_BYTES = 8 * 1024 * 1024;
const FAST_BROTLI_FROM = 256 * 1024;

const JSON_MIN_BYTES = 2048;
// JSON har so'rovda yangidan siqiladi — tez daraja (brotli 5 ~ gzip 9 hajmida, bir necha baravar tez)
const JSON_BROTLI_QUALITY = 5;

const cache = new Map();

/** Brauzerlar "gzip, deflate, br" yuboradi — tartib bo'yicha gzip tanlanib qolmasin, br ~20% kichikroq */
function pickEncoding(req) {
  return ['br', 'gzip'].find((name) => req.acceptsEncodings(name) === name);
}

function compress(body, encoding) {
  if (encoding === 'gzip') return gzipCompress(body, { level: 9 });
  const quality = body.length >= FAST_BROTLI_FROM ? 9 : 11;
  return brotliCompress(body, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length },
  });
}

/** Fayl o'zgarmagan bo'lsa xotiradagi siqilgan nusxa, aks holda yangidan siqiladi (bir vaqtdagi so'rovlar bitta siqishni kutadi) */
async function compressedFile(file, stat, encoding) {
  let entry = cache.get(file);
  if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
    entry = { mtimeMs: stat.mtimeMs, size: stat.size, variants: {} };
    cache.set(file, entry);
  }
  entry.variants[encoding] ??= fs.readFile(file).then((body) => compress(body, encoding));
  try {
    return await entry.variants[encoding];
  } catch (error) {
    delete entry.variants[encoding];
    throw error;
  }
}

/**
 * express.static oldidan qo'yiladi: siqib bo'lmaydigan so'rovni (rasm, video, brauzer siqishni qo'llamasa) unga o'tkazib yuboradi.
 * cacheControl — express.static bilan bir xil bo'lishi kerak (vendor uchun uzoq, kabinet uchun har safar tekshirish)
 */
export function compressStatic(root, { cacheControl = 'public, max-age=0' } = {}) {
  const base = path.resolve(root);
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let pathname;
    try {
      pathname = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const type = TEXT_TYPES[path.extname(pathname).toLowerCase()];
    if (!type || pathname.includes('\0') || /(^|\/)\./.test(pathname)) return next();
    const encoding = pickEncoding(req);
    if (!encoding) return next();
    const file = path.join(base, pathname);
    if (!file.startsWith(base + path.sep)) return next();

    let stat;
    try {
      stat = await fs.stat(file);
    } catch {
      return next();
    }
    if (!stat.isFile() || stat.size < MIN_BYTES || stat.size > MAX_BYTES) return next();

    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${encoding}"`;
    res.set({
      'Content-Type': type,
      'Content-Encoding': encoding,
      'Cache-Control': cacheControl,
      ETag: etag,
      'Last-Modified': stat.mtime.toUTCString(),
      Vary: 'Accept-Encoding',
    });
    if (req.fresh) {
      res.removeHeader('Content-Encoding');
      res.status(304).end();
      return;
    }
    let body;
    try {
      body = await compressedFile(file, stat, encoding);
    } catch (error) {
      console.warn(`Faylni siqib bo'lmadi (${pathname}):`, error.message);
      for (const header of ['Content-Type', 'Content-Encoding', 'Cache-Control', 'ETag', 'Last-Modified', 'Vary']) res.removeHeader(header);
      return next();
    }
    res.set('Content-Length', String(body.length));
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}

/**
 * API javoblari (res.json) ham siqiladi: 100 rasmli albomlar ro'yxati ~1 MB o'rniga ~100 KB.
 * Kichik javob va siqib bo'lmagan holat — odatdagi res.json
 */
export function compressJson(req, res, next) {
  const sendJson = res.json.bind(res);
  res.json = (data) => {
    const encoding = pickEncoding(req);
    const body = encoding && !res.headersSent ? Buffer.from(JSON.stringify(data) ?? '') : null;
    if (!body || body.length < JSON_MIN_BYTES) return sendJson(data);
    const done = (error, compressed) => {
      if (res.headersSent || res.destroyed) return;
      if (error) {
        sendJson(data);
        return;
      }
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': encoding,
        'Content-Length': String(compressed.length),
        Vary: 'Accept-Encoding',
      });
      res.end(req.method === 'HEAD' ? undefined : compressed);
    };
    if (encoding === 'br') zlib.brotliCompress(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: JSON_BROTLI_QUALITY } }, done);
    else zlib.gzip(body, { level: 6 }, done);
    return res;
  };
  next();
}
