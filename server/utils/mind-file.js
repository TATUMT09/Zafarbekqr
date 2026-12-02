/*
 * MindAR .mind fayli — msgpack: { v: 2, dataList: [marker1, marker2, …] }.
 * Har bir rasmning markeri alohida saqlanadi, albomning umumiy fayli esa ularning baytlarini
 * qayta kodlamasdan ketma-ket ulash bilan yig'iladi. Shunda yangi rasm qo'shilganda brauzer faqat
 * o'sha rasmni ishlaydi, o'chirishda esa umuman ishlamaydi.
 */
import { HttpError } from './http-error.js';

const invalid = () => new HttpError(400, 'Marker fayli buzilgan (.mind)');
// Bitta faylda markerlar soni chegarasi (albomda eng ko'pi 300 ta rasm)
const MAX_MARKERS = 1000;

/** msgpack qiymatining uzunligini tekshirib, undan keyingi pozitsiyani qaytaradi (ichma-ich qiymatlar bilan) */
function skipValues(buffer, start, count) {
  let offset = start;
  let pending = count;
  const need = (bytes) => {
    if (offset + bytes > buffer.length) throw invalid();
  };
  while (pending > 0) {
    need(1);
    const type = buffer[offset];
    offset += 1;
    pending -= 1;
    if (type <= 0x7f || type >= 0xe0 || type === 0xc0 || type === 0xc2 || type === 0xc3) continue;
    if (type >= 0x80 && type <= 0x8f) { pending += (type & 0x0f) * 2; continue; }
    if (type >= 0x90 && type <= 0x9f) { pending += type & 0x0f; continue; }
    if (type >= 0xa0 && type <= 0xbf) { need(type & 0x1f); offset += type & 0x1f; continue; }
    let length;
    switch (type) {
      case 0xc4: case 0xd9: need(1); length = buffer.readUInt8(offset); offset += 1; break;
      case 0xc5: case 0xda: need(2); length = buffer.readUInt16BE(offset); offset += 2; break;
      case 0xc6: case 0xdb: need(4); length = buffer.readUInt32BE(offset); offset += 4; break;
      case 0xc7: need(2); length = buffer.readUInt8(offset) + 1; offset += 1; break;
      case 0xc8: need(3); length = buffer.readUInt16BE(offset) + 1; offset += 2; break;
      case 0xc9: need(5); length = buffer.readUInt32BE(offset) + 1; offset += 4; break;
      case 0xca: case 0xce: case 0xd2: length = 4; break;
      case 0xcb: case 0xcf: case 0xd3: length = 8; break;
      case 0xcc: case 0xd0: length = 1; break;
      case 0xcd: case 0xd1: length = 2; break;
      case 0xd4: length = 2; break;
      case 0xd5: length = 3; break;
      case 0xd6: length = 5; break;
      case 0xd7: length = 9; break;
      case 0xd8: length = 17; break;
      case 0xdc: need(2); pending += buffer.readUInt16BE(offset); offset += 2; continue;
      case 0xdd: need(4); pending += buffer.readUInt32BE(offset); offset += 4; continue;
      case 0xde: need(2); pending += buffer.readUInt16BE(offset) * 2; offset += 2; continue;
      case 0xdf: need(4); pending += buffer.readUInt32BE(offset) * 2; offset += 4; continue;
      default: throw invalid();
    }
    need(length);
    offset += length;
  }
  return offset;
}

function readMapSize(buffer, offset) {
  const type = buffer[offset];
  if (type >= 0x80 && type <= 0x8f) return [type & 0x0f, offset + 1];
  if (type === 0xde) return [buffer.readUInt16BE(offset + 1), offset + 3];
  throw invalid();
}

function readArraySize(buffer, offset) {
  const type = buffer[offset];
  if (type >= 0x90 && type <= 0x9f) return [type & 0x0f, offset + 1];
  if (type === 0xdc) return [buffer.readUInt16BE(offset + 1), offset + 3];
  if (type === 0xdd) return [buffer.readUInt32BE(offset + 1), offset + 5];
  throw invalid();
}

function readString(buffer, offset) {
  const type = buffer[offset];
  if (type >= 0xa0 && type <= 0xbf) return [buffer.toString('utf8', offset + 1, offset + 1 + (type & 0x1f)), offset + 1 + (type & 0x1f)];
  if (type === 0xd9) return [buffer.toString('utf8', offset + 2, offset + 2 + buffer[offset + 1]), offset + 2 + buffer[offset + 1]];
  throw invalid();
}

/** .mind faylini o'qiydi: versiya va har bir markerning bayt bo'lagi (nusxa olinmaydi) */
export function parseMind(buffer) {
  try {
    return parseMindUnsafe(buffer);
  } catch (error) {
    // Kesilgan fayl o'qishda RangeError beradi — u ham "buzilgan fayl"
    if (error instanceof HttpError) throw error;
    throw invalid();
  }
}

function parseMindUnsafe(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw invalid();
  let version = null;
  let items = null;
  let [entries, offset] = readMapSize(buffer, 0);
  for (; entries > 0; entries -= 1) {
    const [key, afterKey] = readString(buffer, offset);
    offset = afterKey;
    if (key === 'v') {
      const type = buffer[offset];
      if (type > 0x7f) throw invalid();
      version = type;
      offset += 1;
    } else if (key === 'dataList') {
      const [count, afterHeader] = readArraySize(buffer, offset);
      // Soxta katta son bilan xotira va server band qilinmasin
      if (count > MAX_MARKERS) throw invalid();
      offset = afterHeader;
      items = [];
      for (let index = 0; index < count; index += 1) {
        const end = skipValues(buffer, offset, 1);
        items.push(buffer.subarray(offset, end));
        offset = end;
      }
    } else {
      offset = skipValues(buffer, offset, 1);
    }
  }
  if (offset !== buffer.length || version === null || !items) throw invalid();
  return { version, items };
}

/** Markerlar bo'laklaridan MindAR o'qiydigan .mind faylini yig'adi (MindAR eksporti bilan bir xil tuzilma) */
export function buildMind(version, items) {
  const count = items.length;
  let arrayHeader;
  if (count <= 15) arrayHeader = Buffer.from([0x90 | count]);
  else if (count <= 0xffff) arrayHeader = Buffer.from([0xdc, count >> 8, count & 0xff]);
  else throw new HttpError(400, 'Markerlar juda ko\'p');
  const header = Buffer.concat([
    Buffer.from([0x82, 0xa1, 0x76, version, 0xa8]),
    Buffer.from('dataList', 'latin1'),
    arrayHeader,
  ]);
  return Buffer.concat([header, ...items]);
}
