/*
 * MindAR kompilyatori Node.js'da (CPU): asl OfflineCompiler (mind-ar 1.2.5) bilan bir xil, faqat rasm piksellari
 * `canvas` paketisiz — tashqaridan (ffmpeg) RGBA ko'rinishida beriladi
 */
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-cpu';
import { CompilerBase } from './compiler-base.js';
import { buildTrackingImageList } from './image-list.js';
import { extractTrackingFeatures } from './tracker/extract-utils.js';
import './detector/kernels/cpu/index.js';

// To'liq @tensorflow/tfjs paketi tensorlarga zanjirli metodlarni ulaydi (x.sub(y) === tf.sub(x, y)). Serverda faqat
// yadro (tfjs-core) — xuddi shu metodlar shu yerda ulanadi: MindAR kodi ishlatadigan har bir metod tf.<nomi>(this, ...)
for (const [name, op] of Object.entries(tf)) {
  if (typeof op !== 'function' || name in tf.Tensor.prototype || /^[A-Z]/.test(name)) continue;
  Object.defineProperty(tf.Tensor.prototype, name, {
    configurable: true,
    writable: true,
    value(...args) {
      this.throwIfDisposed();
      return op(this, ...args);
    },
  });
}

export class NodeCompiler extends CompilerBase {
  /** img: { width, height, rgba } — CompilerBase undan getImageData orqali piksellarni oladi */
  createProcessCanvas(img) {
    return { getContext: () => ({ drawImage() {}, getImageData: () => ({ data: img.rgba }) }) };
  }

  compileTrack({ progressCallback, targetImages, basePercent }) {
    const percentPerImage = (100 - basePercent) / targetImages.length;
    let percent = 0;
    const list = targetImages.map((targetImage) => {
      const imageList = buildTrackingImageList(targetImage);
      const percentPerAction = percentPerImage / imageList.length;
      return extractTrackingFeatures(imageList, () => {
        percent += percentPerAction;
        progressCallback(basePercent + percent);
      });
    });
    return Promise.resolve(list);
  }
}

export async function prepareBackend() {
  // "tfjs-node o'rnating" degan ogohlantirish har ishga tushishda logni to'ldirmasin (hisobga ta'sir qilmaydi)
  tf.env().set('PROD', true);
  await tf.setBackend('cpu');
  await tf.ready();
}
