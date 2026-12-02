# MindAR kompilyatori (server uchun)

Manba: [mind-ar 1.2.5](https://github.com/hiukim/mind-ar-js) `src/image-target` (MIT, `LICENSE`). Faqat marker (.mind)
tayyorlash uchun kerakli fayllar olingan — telefon kabineti markerni o'zi tayyorlamaydi, server tayyorlaydi
(`server/services/marker-builder.js`, `server/workers/marker-worker.js`).

Asl koddan farqlar (natija o'zgarmaydi — to'liq `@tensorflow/tfjs` + asl kod bilan baytma-bayt solishtirilgan):

- `@tensorflow/tfjs` o'rniga `@tensorflow/tfjs-core` + `@tensorflow/tfjs-backend-cpu`; WebGL yadrolari olib tashlangan.
- `compiler-base.js`, `detector/detector.js`: `x.reshape(...)`, `x.cast(...)` → `tf.reshape(x, ...)`, `tf.cast(x, ...)`;
  qolgan zanjirli metodlar `node-compiler.js` da `tf.<nom>(this, ...)` ko'rinishida ulanadi.
- `detector/kernels/cpu/fakeShader.js`: mathjs (`zeros`/`map`/`flatten`) o'rniga oddiy tsikl — xuddi shu tartib va
  hisob, ~3 baravar tez.
- `node-compiler.js` — yangi: `canvas` paketisiz `OfflineCompiler`, piksellar tashqaridan (ffmpeg) beriladi.
