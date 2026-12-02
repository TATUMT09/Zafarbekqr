import fs from 'node:fs/promises';
import os from 'node:os';
import { VIDEO_CRF, VIDEO_MAX_SIDE, VIDEO_PRESET } from '../config.js';
import { detectFfmpeg, ffmpegPath, ffprobePath, runProcess } from './ffmpeg.js';

// Hajm kamida shuncha ulushga kamaymasa, qayta kodlash sifatni pasaytirishga arzimaydi — asl video qoladi
const MIN_SAVING_RATIO = 0.1;
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);
// Barcha telefon brauzerlari muammosiz o'ynatadigan audio kodeklar
const WEB_AUDIO_CODECS = new Set(['aac', 'mp3']);
// Shu bitreytgacha AAC qayta kodlanmasdan ko'chiriladi — ovoz sifati umuman o'zgarmaydi
const MAX_COPY_AUDIO_BITRATE = 320_000;
// 1080p30 uchun bitreyt shifti (kichik o'lchamga piksel nisbatida kamayadi: 720p — ~1,2 Mbit/s). Bir vaqtda 50 ta
// mijoz video ko'rsa ham server interneti va telefonning mobil interneti bo'g'ilmasin. O'lchangan (Photo_House,
// 720p30, 47 s): CRF 24 + shu shift — 8,7 MB, SSIM 0,971 (telefonda surat ustida farq sezilmaydi); CRF 22 va 2,2 Mbit/s
// shiftga nisbatan fayl 40% kichik. CRF oddiy kadrlarda bundan ham kam ishlatadi; shift murakkab sahnalarda ishlaydi
const MAX_BITRATE_1080P30_KBPS = 2_700;
const MIN_BITRATE_KBPS = 800;
// ffmpeg serverdagi barcha yadrolarni egallamasin — boshqa saytlar uchun kamida 4 yadro bo'sh qoladi (jarayon baribir
// eng past ustuvorlikda). 12 yadroli serverda 8 ta: 4K (1 GB) video ~35% tezroq siqiladi — QR da yengil video tezroq
// (o'lchov 2026-10-29: 8 s 4K → 4 oqim 3,9 s, 8 oqim 2,5 s; dekodlash asosiy vaqtni oladi)
const FFMPEG_THREADS = String(Math.max(4, Math.min(8, (os.availableParallelism?.() || os.cpus().length) - 4)));
// Kadrlar tezligi shifti: AR'da 30 kadr yetarli. 60 kadrli telefon videosi ikki baravar og'ir — mobil internetda
// qotadi va telefon kamera + AR bilan birga uni chizishga ulgurmaydi
const MAX_FPS = 30;

function parseFrameRate(value) {
  const [numerator, denominator] = String(value || '').split('/').map(Number);
  return numerator > 0 && denominator > 0 ? numerator / denominator : 0;
}

function readRotation(stream) {
  const displayMatrix = stream.side_data_list?.find((item) => item.rotation !== undefined);
  const rotation = Number(displayMatrix?.rotation ?? stream.tags?.rotate ?? 0);
  return Number.isFinite(rotation) ? rotation : 0;
}

/** ffprobe ma'lumoti. width/height — telefonda ko'rinadigan o'lcham (portret burilish hisobga olingan) */
export async function probeVideo(filePath, { signal } = {}) {
  const { stdout } = await runProcess(ffprobePath, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath,
  ], { signal });
  const data = JSON.parse(stdout);
  const streams = data.streams || [];
  const videoStream = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!videoStream) throw new Error('Faylda video oqimi topilmadi');
  // Yangi iPhone'larda birinchi audio ffmpeg tanimaydigan formatda bo'lishi mumkin — taniladiganini olamiz
  const audioStream = streams.find((stream) => stream.codec_type === 'audio' && stream.codec_name && stream.codec_name !== 'none');

  const duration = Number(data.format?.duration) || Number(videoStream.duration) || 0;
  if (!(duration > 0) || !videoStream.width || !videoStream.height) {
    throw new Error('Video o\'lchami yoki davomiyligini aniqlab bo\'lmadi');
  }
  const rotation = readRotation(videoStream);
  const sideways = Math.abs(rotation) % 180 === 90;

  return {
    duration,
    video: {
      index: videoStream.index,
      codec: videoStream.codec_name,
      pixFmt: videoStream.pix_fmt || '',
      width: sideways ? videoStream.height : videoStream.width,
      height: sideways ? videoStream.width : videoStream.height,
      rotation,
      fps: parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate),
      transfer: videoStream.color_transfer || '',
      primaries: videoStream.color_primaries || '',
      matrix: videoStream.color_space || '',
    },
    audio: audioStream ? {
      index: audioStream.index,
      codec: audioStream.codec_name,
      channels: audioStream.channels || 2,
      sampleRate: Number(audioStream.sample_rate) || 0,
      bitRate: Number(audioStream.bit_rate) || 0,
    } : null,
  };
}

/** Bazaga yoziladigan qisqa tavsif, masalan { format: 'MOV · HEVC · AAC', width: 1080, ... } */
export function summarizeVideo(info, container) {
  return {
    format: [container, info.video.codec, info.audio?.codec].filter(Boolean).join(' · ').toUpperCase(),
    width: info.video.width,
    height: info.video.height,
    duration: Math.round(info.duration * 100) / 100,
    fps: Math.round(info.video.fps * 100) / 100,
  };
}

function exceedsMaxSide({ video }) {
  return VIDEO_MAX_SIDE > 0 && Math.max(video.width, video.height) > VIDEO_MAX_SIDE;
}

// 29,97 / 30,0 kabi qiymatlar shiftdan oshgan hisoblanmaydi
function exceedsMaxFps({ video }) {
  return video.fps > MAX_FPS + 0.5;
}

/** Telefon brauzerlari qayta kodlashsiz o'ynata oladigan videomi */
function isWebFriendly(source) {
  const { video, audio } = source;
  return video.codec === 'h264'
    && ['yuv420p', 'yuvj420p'].includes(video.pixFmt)
    && !HDR_TRANSFERS.has(video.transfer)
    && !exceedsMaxSide(source)
    && !exceedsMaxFps(source)
    && (!audio || WEB_AUDIO_CODECS.has(audio.codec));
}

/** O'lcham VIDEO_MAX_SIDE gacha, kadrlar tezligi MAX_FPS gacha kamaytiriladi; kichiklari asl holicha qoladi */
function buildVideoFilters(source, canToneMap) {
  const { video } = source;
  const filters = [];
  // Avval kadrlar tashlanadi — keyingi filtrlar ikki baravar kam ishlaydi
  if (exceedsMaxFps(source)) filters.push(`fps=${MAX_FPS}`);
  if (exceedsMaxSide(source)) {
    // Faqat kichraytiriladi, nisbat saqlanadi; yuv420p uchun tomonlar juft son bo'lishi shart
    filters.push(`scale=w='min(iw,${VIDEO_MAX_SIDE})':h='min(ih,${VIDEO_MAX_SIDE})'`
      + ':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos');
  } else if (video.width % 2 !== 0 || video.height % 2 !== 0) {
    // H.264 (yuv420p) toq o'lchamni qabul qilmaydi — faqat shunday kamdan-kam holda 1 piksel kesiladi
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  if (HDR_TRANSFERS.has(video.transfer) && canToneMap) {
    // HDR (iPhone HLG, Samsung HDR10+ PQ) → oddiy ekran. Oq rang BT.2408 bo'yicha 203 nit deb olinadi.
    // Sinovda (SDR → HDR → SDR) bu usul asl ranglarni VMAF 97–98 bilan qaytardi; keng tarqalgan
    // "tonemap=hable" retsepti esa rasmni qoraytirib, ranglarni so'ndirdi (VMAF < 35) — shuning uchun ishlatilmaydi
    filters.push(`zscale=tin=${video.transfer}:pin=${video.primaries || 'bt2020'}:min=${video.matrix || 'bt2020nc'}`
      + ':t=bt709:p=bt709:m=bt709:r=tv:npl=203');
  }
  filters.push('format=yuv420p');
  return filters.join(',');
}

function audioArgs(audio) {
  if (!audio) return ['-an'];
  if (audio.codec === 'aac' && audio.channels <= 2 && (!audio.bitRate || audio.bitRate <= MAX_COPY_AUDIO_BITRATE)) {
    return ['-c:a', 'copy'];
  }
  const channels = Math.min(audio.channels, 2);
  return [
    '-c:a', 'aac', '-b:a', channels === 1 ? '128k' : '192k', '-ac', String(channels),
    ...(audio.sampleRate > 48000 ? ['-ar', '48000'] : []),
  ];
}

function maxBitrateKbps(source) {
  const { video } = source;
  const scale = exceedsMaxSide(source) ? VIDEO_MAX_SIDE / Math.max(video.width, video.height) : 1;
  // Natija doim MAX_FPS dan oshmaydi — 60 kadrli video uchun shiftni oshirish shart emas
  const pixelRatio = (video.width * scale * video.height * scale) / (1920 * 1080);
  return Math.max(MIN_BITRATE_KBPS, Math.round(MAX_BITRATE_1080P30_KBPS * pixelRatio));
}

function encodeArgs(source, inputPath, outputPath, canToneMap) {
  const { video, audio } = source;
  const maxrate = maxBitrateKbps(source);
  const toneMapped = HDR_TRANSFERS.has(video.transfer) && canToneMap;
  return [
    // Birinchi -threads — dekoder (4K HEVC ham), -filter_threads — kichraytirish/HDR filtrlari, ikkinchisi — x264
    '-hide_banner', '-nostdin', '-y', '-filter_threads', FFMPEG_THREADS, '-threads', FFMPEG_THREADS, '-i', inputPath,
    '-map', `0:${video.index}`, ...(audio ? ['-map', `0:${audio.index}`] : []),
    // Telefon videolaridagi GPS joylashuv kabi ma'lumotlar QR orqali ochiq tarqalmasin
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', buildVideoFilters(source, canToneMap),
    '-c:v', 'libx264', '-preset', VIDEO_PRESET, '-crf', String(VIDEO_CRF), '-profile:v', 'high', '-threads', FFMPEG_THREADS,
    '-maxrate', `${maxrate}k`, '-bufsize', `${maxrate * 2}k`,
    ...(toneMapped ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : []),
    ...audioArgs(audio),
    // moov atomi fayl boshida bo'ladi — telefon videoni to'liq yuklamasdan o'ynay boshlaydi
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    outputPath,
  ];
}

/** Qayta kodlashsiz yig'ish: sifat 100% o'zgarmaydi, faqat moov boshga o'tadi va metama'lumot tozalanadi */
function remuxArgs({ video, audio }, inputPath, outputPath) {
  return [
    '-hide_banner', '-nostdin', '-y', '-i', inputPath,
    '-map', `0:${video.index}`, ...(audio ? ['-map', `0:${audio.index}`] : []),
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-c', 'copy', '-movflags', '+faststart',
    outputPath,
  ];
}

/** Natijani asl video bilan solishtiradi va butunlay dekodlab ko'radi. Muammo bo'lsa xato tashlaydi */
async function verifyOutput(outputPath, source, signal) {
  const output = await probeVideo(outputPath, { signal });
  const problems = [];
  if (output.video.codec !== 'h264') problems.push(`kodek ${output.video.codec}`);
  if (Math.abs(output.duration - source.duration) > Math.max(0.5, source.duration * 0.02)) {
    problems.push(`davomiylik ${source.duration.toFixed(2)}s → ${output.duration.toFixed(2)}s`);
  }
  const sourceAspect = source.video.width / source.video.height;
  const outputAspect = output.video.width / output.video.height;
  if (Math.abs(outputAspect - sourceAspect) / sourceAspect > 0.02) {
    problems.push(`nisbat ${source.video.width}x${source.video.height} → ${output.video.width}x${output.video.height}`);
  }
  if (source.audio && !output.audio) problems.push('ovoz yo\'qolgan');
  if (problems.length > 0) throw new Error(`Siqilgan video tekshiruvdan o'tmadi: ${problems.join(', ')}`);

  // Buzilgan kadr bo'lsa ffmpeg -xerror bilan xato qaytaradi
  await runProcess(ffmpegPath, ['-v', 'error', '-xerror', '-threads', FFMPEG_THREADS, '-i', outputPath, '-f', 'null', '-'], { signal, lowPriority: true });
  return output;
}

/**
 * Videoni siqadi, tekshiradi va saqlash uchun eng maqbul faylni tanlaydi.
 * Asl faylga tegmaydi: natija `${tempBase}-*.mp4` vaqtinchalik faylda (filePath: null — asl fayl o'zgarishsiz qoladi).
 */
export async function optimizeVideo({ inputPath, tempBase, signal, onProgress }) {
  const ffmpeg = await detectFfmpeg();
  if (!ffmpeg.available) throw new Error(`FFmpeg ishlamayapti: ${ffmpeg.reason}`);

  const source = await probeVideo(inputPath, { signal });
  const sourceSize = (await fs.stat(inputPath)).size;
  const encodedPath = `${tempBase}-encoded.mp4`;
  const totalMicroseconds = source.duration * 1e6;

  await runProcess(ffmpegPath, encodeArgs(source, inputPath, encodedPath, ffmpeg.canToneMap), {
    signal,
    lowPriority: true,
    onStdoutLine: (line) => {
      const match = line.match(/^out_time_us=(\d+)/);
      if (match) onProgress?.(Math.min(95, (Number(match[1]) / totalMicroseconds) * 95));
    },
  });
  onProgress?.(96);
  const encoded = await verifyOutput(encodedPath, source, signal);
  const encodedSize = (await fs.stat(encodedPath)).size;
  const webFriendly = isWebFriendly(source);

  // Sezilarli kichraydi — yoki asl video telefonlarda ochilmasligi/qotishi mumkin (HEVC, 4K, HDR...)
  if (encodedSize <= sourceSize * (1 - MIN_SAVING_RATIO) || !webFriendly) {
    return {
      result: encodedSize < sourceSize ? 'compressed' : 'converted',
      filePath: encodedPath, size: encodedSize, info: encoded, source, sourceSize,
    };
  }

  // Siqish foyda bermadi va asl video telefonlarda yaxshi ochiladi — asl sifatni saqlaymiz
  await fs.rm(encodedPath, { force: true });
  const remuxedPath = `${tempBase}-original.mp4`;
  try {
    await runProcess(ffmpegPath, remuxArgs(source, inputPath, remuxedPath), { signal, lowPriority: true });
    const remuxed = await verifyOutput(remuxedPath, source, signal);
    return {
      result: 'original', filePath: remuxedPath, size: (await fs.stat(remuxedPath)).size, info: remuxed, source, sourceSize,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn('Asl videoni qayta yig\'ib bo\'lmadi, fayl o\'zgarishsiz qoladi:', error.message);
    await fs.rm(remuxedPath, { force: true });
    return { result: 'original', filePath: null, size: sourceSize, info: source, source, sourceSize };
  }
}
