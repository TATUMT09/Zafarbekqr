# NEXTLABEL Photo Studio

Foto albom uchun "jonli surat" tizimi (brend: NEXTLABEL Photo Studio logotipi — kabinet sarlavhasi, ilova belgisi, mijoz sahifasi; QR o'rtasida — oltin kvadratda qalin «QR», fotograf o'z logotipini qo'ysa — uniki). Albomdagi suratga telefon kamerasini tutsangiz, surat ustida unga biriktirilgan video o'ynaydi.
Ilova o'rnatish shart emas: albomga bosilgan QR kod brauzerda ochiladi (Android Chrome, iPhone Safari).

> **Repozitoriylar:** bu — backend (Node.js server). Frontend (kabinet va mijoz sahifasi) alohida: [TATUMT09/ZafarbekqrFrontend](https://github.com/TATUMT09/ZafarbekqrFrontend). Ishga tushirish uchun frontend fayllari shu loyihaning `public/` papkasiga qo'yiladi (server ularni o'zi beradi).

## Qanday ishlaydi

1. **Admin panel** (`/admin/`): albom yaratiladi, har bir sahifa uchun **surat + video** yuklanadi. Server videoni fonda sifatni saqlagan holda siqadi (pastda: [Video siqish](#video-siqish)).
2. **Markerlar** sahifa yuklangandan keyin avtomatik tayyorlanadi (yoki "Markerlarni tayyorlash" tugmasi). Brauzer [MindAR](https://github.com/hiukim/mind-ar-js) yordamida **faqat markeri yo'q (yangi) rasmlarni** ishlaydi va har birini serverga alohida yuboradi; server albomning umumiy `.mind` faylini ulardan qayta kodlamasdan yig'adi (`server/utils/mind-file.js`) va brotli bilan siqilgan nusxasini ham yozadi (telefon ~2,5 baravar kam yuklaydi). Rasm o'chirilganda fayl serverda o'zi qayta yig'iladi. Eski albomlarda markerlar umumiy fayldan ajratib olinadi — qayta ishlanmaydi. Kamera suratni shu fayl orqali taniydi.
   Bitta albom (bitta QR) ga **100 tagacha** rasm + video (`MAX_PAGES_PER_ALBUM`): maktab sinfi uchun bitta QR, kamera qaysi o'quvchining rasmiga qaratilsa — o'shaning videosi.
3. Admin panel albom uchun **QR kod** beradi. Uni chop etib, albomga qo'yasiz.
4. Mijoz QR ni skanerlaydi, "Boshlash"ni bosadi va kamerani istalgan sahifaga qaratadi. Shu sahifaning videosi surat ustida o'ynaydi.

## Ishga tushirish

```bash
npm install
cp .env.example .env     # Windows: copy .env.example .env
# .env ichida ADMIN_PASSWORD ni o'zgartiring
npm start
```

Admin panel: <http://localhost:3000/admin/>

Node.js **22.9+** kerak.

## Telefonda sinash (HTTPS majburiy)

Telefon brauzeri kamerani faqat `https://` manzilda ochadi. Kompyuterdagi serverni telefonda sinash uchun tunnel ishlating:

```bash
cloudflared tunnel --url http://localhost:3000
# yoki: ngrok http 3000
```

Berilgan `https://....trycloudflare.com` manzilni `.env` dagi `PUBLIC_URL` ga yozing va serverni qayta ishga tushiring. Shunda QR kod shu manzil bilan yaratiladi.

## Serverga joylash (VPS)

nextlabel.uz uchun tayyor qadamlar: [deploy/DEPLOY.md](deploy/DEPLOY.md) (pm2 konfiguratsiyasi, nginx bloki va `install.sh` skripti).

- `npm start` jarayonini `pm2` yoki systemd orqali doimiy ishlating. `.env` da `HOST=127.0.0.1` qo'ying.
- Oldiga nginx + Let's Encrypt (certbot) qo'ying. Nginx'da katta video yuklash uchun:

```nginx
client_max_body_size 250m;
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

- `data/` (baza) va `uploads/` (surat, video, markerlar) papkalarini zaxiralab boring.

## Yaxshi natija uchun maslahatlar

**Suratlar**
- Aynan albomga bosiladigan suratni yuklang (kesilmagan, xuddi shu kompozitsiyada).
- Detalli va kontrastli suratlar yaxshi taniladi. Bir tekis fon (osmon, oq devor) yomon taniladi.
- Albomdagi suratlar bir-biriga juda o'xshash bo'lmasin.

**Videolar**
- Istalgan telefon videosini yuklang (MP4, MOV, HEVC, 4K) — server uni o'zi siqadi va barcha telefonlarda ochiladigan MP4 (H.264 + AAC) ga keltiradi. Qo'lda siqish shart emas.
- AR'da video surat chegarasiga aniq tushadi (Stories AR kabi). Nisbat farq qilsa, videoning ortiqcha chetlari teng kesiladi — kabinetda sahifa kartasida bu haqda ogohlantirish chiqadi. Kesilmasligi uchun videoni surat nisbatida tayyorlang (masalan, ikkalasi ham 3:2).

**Marker tayyorlash**
- Rasm + video ro'yxat tagidagi "Yangi rasm va video qo'shish" maydonidan qo'shiladi (Stories AR'dagi "Добавьте фото" qatori kabi); markeri avtomatik tayyorlanadi, o'chirilganda serverning o'zi yangilaydi. QR kod o'zgarmaydi.
- Bu jarayon brauzerda bajariladi: har bir sahifa uchun taxminan 5–15 soniya. Tugaguncha sahifani yopmang.
- WebGL yoqilgan bo'lishi kerak (oddiy Chrome yoki Edge'da yoqilgan bo'ladi).

## Kabinet imkoniyatlari

- **Katta videolar (1000 MB gacha).** Video brauzerdan 8 MB lik bo'laklarda yuboriladi: nginx chegarasi xalaqit bermaydi, internet uzilsa o'zi qayta urinadi. Sahifa yangilansa, xuddi shu faylni qayta tanlang — yuklash to'xtagan joyidan davom etadi. Yarim qolgan yuklashlar 24 soatdan keyin o'chadi.
- **Paketli yuklash.** Ko'p surat va video birdaniga tanlanadi va nomi bo'yicha juftlanadi (`24.jpg ↔ 24.mp4`, `IMG_0234.jpg ↔ VID_0234.mp4`). Juftlanmaganlari uchun videoni ro'yxatdan qo'lda tanlash mumkin. Markerlar oxirida bir marta tayyorlanadi.
- **Suratni videodan olish.** Videoning istalgan kadrini surat qilish va chop etish uchun to'liq sifatda yuklab olish. Chop etilgan surat aynan video kadri bo'lsa, jonlanish chegarasiz ko'rinadi.
- **Rasm va video kartasi** bosilsa alohida oyna ochiladi: rasm va video, holati (aktiv / test N kun / tugagan) va uchta amal — «O'zgartirish», «Sozlamalar», «O'chirish». Kartaning o'zida tugmalar yo'q.
- **O'zgartirish** — rasm va/yoki videoni almashtirish (faqat keraklisi tanlanadi; nom, matn, havola va maska saqlanadi, QR o'zgarmaydi). O'zgartirilgan rasm **yangi hisoblanadi**: aktiv albomda test muddati bilan ishlaydi va «Yangi rasmlarni aktivlashtirish» orqali balansdan 1 AR-foto yechiladi; aktivlashtirilmasa, test tugagach QR'dan chiqadi. Hali to'lanmagan rasmni almashtirish testni uzaytirmaydi. Rasm o'zgarsa faqat shu rasmning markeri qayta tayyorlanadi, faqat video o'zgarsa — marker kerak emas. Eski versiyasi admin «O'chirilganlar»ida 30 kun saqlanadi (o'zgarmagan fayllar yangisiga qattiq havola bilan o'tadi — disk ikki baravar band bo'lmaydi).
- **Sahifa sozlamalari** (kartani bosib → «Sozlamalar»): sahifa nomi, AR'da ko'rinadigan matn, havola tugmasi (Instagram, Telegram, sayt, telefon raqami) va video maskasi — oval, yumaloq burchak yoki o'z shaklingiz (PNG/JPG: oq yoki shaffof bo'lmagan joyda video). Ko'rinish AR'dagidek chiziladi.
- **Videoni kesish va burish** (o'sha oynada): boshlanishi, oxiri va 90° qadamlab burish. Fayl o'zgarmaydi — AR va kabinet faqat tanlangan qismni burilgan holda aylantirib ko'rsatadi: sifat yo'qolmaydi, qayta siqish kutilmaydi, istalgan payt asl holiga qaytariladi.
- **Hisobni o'chirish** («Profilim», parol bilan tasdiqlanadi): fotograf uchun hammasi yo'qoladi (kira olmaydi, QR ochilmaydi, email bo'shaydi). Aslida albomlar admin «O'chirilganlar» bo'limida 30 kun saqlanadi — adashib o'chirilgan bo'lsa admin tiklaydi; kutilayotgan to'lov so'rovi bo'lsa o'chirilmaydi.
- **QR kod:** tagida chapda albom raqami (`№ 1001` — murojaatda albomni shu raqam bilan topasiz, kabinetda raqam bilan qidiriladi), o'ngda ingichka xira brend yozuvi (admin «Sozlamalar»da, standart `nextlabel`). Rangini «QR rangi» bo'limida tanlaysiz: 6 ta to'q rang, oq / krem / och oltin / shaffof fon yoki o'z rangingiz — tanlov albomga saqlanadi; telefon o'qimaydigan darajada och rang server tomonidan rad etiladi. Fayl nomi `qr-1001 Albom nomi.png`. Yuklab olingan fayl kabinetdagi ko'rinishda: to'q ko'k fon, oq yumaloq karta, oltin burchaklar (shaffof QR — ramkasiz).
- **QR o'rtasidagi logotip:** albom egasining logotipi («Profilim»), u bo'lmasa — platforma logotipi (admin «Sozlamalar» → «QR kod»: yuklanmagan bo'lsa yoki «Logotipsiz» bosilsa — oltin «QR» belgisi). Kim ochishidan qat'i nazar egasining logotipi turadi. Logotip ostidagi nuqtalar butunicha olinadi, bo'sh joy logotip shakliga mos (QR maydonining ~6,5%).
- **Parolni unutganda:** kirish sahifasidagi «Parolni unutdingizmi?» admin aloqasini ko'rsatadi (Sozlamalar → aloqa); yangi parolni admin «Fotograflar»da o'rnatadi.
- **Statistika (faqat admin ko'radi, fotografga ko'rsatilmaydi):** QR ochilishlar, AR boshlanishlar, suratlar jonlanishi, noyob qurilmalar, QR yuklab olishlar, 30 kunlik grafik va jadval, har bir sahifa necha marta jonlangani. Bitta qurilmaning qayta-qayta ochishi sanalmaydi, shaxsiy ma'lumot saqlanmaydi.
- **Profilim:** ism, telefon, parolni almashtirish va studiya brendi — mijoz QR ochganda studiya nomi va logotipini ko'radi, logotip QR o'rtasiga ham qo'yiladi (QR eng yuqori xato tuzatish darajasida yasaladi).
- **Ko'ruvchi sahifa** telefon tiliga qarab o'zbek, rus yoki ingliz tilida ochiladi (`?lang=ru` bilan majburlash mumkin).

## AR aniqligi (video surat ustida qanday turadi)

Ko'ruvchi sahifa ([public/view/viewer.js](public/view/viewer.js)) MindAR ustiga uchta tuzatish qo'yadi:

- **Haqiqiy kamera burchagi.** MindAR har doim "kadr balandligi bo'yicha 45°" deb hisoblaydi (kompyuter veb-kamerasi uchun). Tik ushlangan telefonning asosiy kamerasi esa uzun tomoni bo'yicha ~67° ko'radi. Bu 1.6 barobar xato surat qiya qaralganda videoni qiyshaytirib, kichraytirib qo'yardi. Endi controller yaratilishi bilan haqiqiy burchak (`CAMERA_FOV_DEG`) qo'yiladi.
- **To'g'ri silliqlash.** MindAR'ning o'z filtri 4×4 matritsaning har bir sonini alohida silliqlaydi: harakatda burilishlar aralashib, video qiyshayadi, kichrayadi va orqada qoladi. Endi joylashuv va burilish alohida silliqlanadi (One Euro filtri, burilish uchun slerp). Tinch turganda video titramaydi, telefon qimirlasa darhol ergashadi.
- **Kadr bilan sinxron.** Surat kuzatilayotganda ekranda MindAR aynan tahlil qilgan kamera kadri ko'rsatiladi va video shu kadr uchun topilgan joyda chiziladi. Jonli kamera tahlildan 1–2 kadr oldinda yurgani uchun telefon qimirlaganda video suratdan "suzib" qolardi. Albom videosining o'zi esa baribir ekran chastotasida silliq o'ynaydi.

Video suratni to'liq qoplaydi (Stories AR kabi), 0.25 soniyada yumshoq paydo bo'ladi.

Sinov sharoiti:
- Soxta telefon kamerasi: 720×1280, 67°, surat stol ustida, har kadrda shovqin.
- Video qoplamasi skrinshotda suratning haqiqiy chegarasi bilan solishtirildi.
- Xato — burchaklar siljishi, surat kengligiga nisbatan:

| Holat | Oldin: o'rtacha / eng katta | Keyin: o'rtacha / eng katta |
|---|---|---|
| Ro'paradan | 0.27% / 0.46% | 0.32% / 0.42% |
| 30° qiya | 1.44% / 2.00% | 0.28% / 0.35% |
| 40° qiya | 1.86% / 3.30% | 0.24% / 0.37% |
| Qo'lda chayqalish (±7°, masofa ±12%) | 1.82% / 4.74% | 0.36% / 1.97% |

Telefon kamerasi 67° emas, 60° yoki 75° bo'lsa ham, xato matematik modelda 2–3.5 barobar kam chiqdi (40° qiyalikda 1.15–2.50% o'rniga 0.57–0.71%).

## Fotograflar, balans va to'lov

Tizim Stories AR kabi ishlaydi: fotograflar o'zlari ro'yxatdan o'tadi va har biri faqat o'z albomlarini ko'radi.

- **Bosh admin** — login `admin` (yoki `.env` dagi `ADMIN_LOGIN`) va `ADMIN_PASSWORD`. Admin hamma albomlarni ko'radi, uning o'z albomlari bepul va doim aktiv. Bo'limlar: **Fotograflar** (batafsil: albomlari, to'lovlari, balans tarixi; ma'lumotlarini tahrirlash, balans, parolni tiklash, bloklash, o'chirish va tiklash), **To'lovlar** (so'rovlarni tasdiqlash), **Sozlamalar** (paketlar va narxlar, karta raqami, test kunlari, aloqa, QR brend yozuvi), **O'chirilganlar** (fotograflar o'chirgan albom, rasm va hisoblar — 30 kun ichida tiklash yoki butunlay o'chirish; fotograflar bu bo'limni ko'rmaydi).
- **Admin paroli** «Profilim»da almashtiriladi (bazaga xesh bo'lib yoziladi, boshqa qurilmalardagi kirishlar bekor bo'ladi). Unutilsa: serverdagi `.env` da `ADMIN_PASSWORD` ni yangisiga almashtirib, ilovani qayta ishga tushiring (`pm2 restart ar-album`) — bazadagi parol bekor bo'ladi va `.env` dagisi ishlaydi.
- **Parol talabi:** kamida 6 ta belgi (admin uchun ham); faqat 123456, 111111, qwerty kabi butunlay ketma-ket yoki takrorlanuvchi va eng mashhur parollar rad etiladi. Xato sababi shaklning o'zida ko'rsatiladi. Admin tiklagan yoki eski zaif parol bilan kirgan foydalanuvchi avval parolini yangilaydi — shungacha kabinet yopiq. Kirish: IP dan daqiqasiga 10, bitta hisobga 8 urinish.
- **Test**: fotografning yangi albomi `Sozlamalar`dagi kun soni (standart 14) bepul ishlaydi. Keyin "Muddati tugagan" bo'ladi va QR ochilmaydi.
- **Aktivlashtirish** — har bir albom (QR) o'zicha, boshqa albomlarga tegilmaydi (bitta akkauntdan bir necha montajchi ishlaydi): albomdagi har bir surat — 1 AR-foto. Aktiv albom muddatsiz ishlaydi. Unga keyin qo'shilgan surat **darhol pullik emas** — u ham o'z test muddati (sozlamadagi kunlar, 14) bilan ishlaydi; «Yangi rasmlarni aktivlashtirish» shu albomning yangi suratlarini to'laydi (har biri 1 AR-foto). Testi tugagan yangi surat QR'da ko'rinmaydi (eskilari ishlayveradi), aktivlashtirilgach qaytadi. O'chirilgan aktiv surat uchun AR-foto qaytarilmaydi.
- **Narx**: 1 AR-foto (albomdagi bitta surat + video) — 5 000 so'm; paketlar 100 / 200 / 300 ta = 500 ming / 1 mln / 1,5 mln so'm (admin «Sozlamalar»da o'zgartiradi).
- **Balansni to'ldirish (hozircha qo'lda)**: fotograf paketni tanlaydi, ko'rsatilgan kartaga pul o'tkazadi, **to'lov chekini (skrinshot yoki PDF) yuklaydi** va "To'lov qildim" ni bosadi → admin «To'lovlar» bo'limida chekni ko'rib, pul kelganini tekshirib tasdiqlaydi → balans avtomatik to'ladi. Cheklar `data/receipts` da saqlanadi (ochiq havola yo'q, faqat admin API orqali). Bitta chek ikki marta qabul qilinmaydi (fayl xeshi solishtiriladi; rad etilgan so'rovning cheki qayta yuborilishi mumkin). Katta hajm uchun "individual" so'rov ham bor (chek'siz, narx kelishiladi). Payme/Click keyinroq shu oqimga ulanadi.
- Har bir amal (to'ldirish, aktivlashtirish, surat, admin tuzatishi) "Balans tarixi"ga yoziladi.

Kirish tokenlari imzolangan — server qayta ishga tushsa ham hech kim qayta kirmaydi. Parol tiklansa yoki foydalanuvchi bloklansa, uning eski kirishlari darhol bekor bo'ladi.

## Video siqish

Admin video yuklaganda:

1. Fayl `uploads/<albom>/` ga yoziladi va `ffprobe` bilan tekshiriladi — buzilgan fayl darhol rad etiladi.
2. Sahifa **darhol** asl video bilan ishlay boshlaydi; siqish fonda, navbat bilan, eng past CPU ustuvorligida boradi (serverdagi boshqa saytlar sekinlashmaydi).
3. FFmpeg videoni `uploads/.processing/` dagi vaqtinchalik faylga siqadi: H.264 (High), `CRF 22`, `preset slow`, AAC ovoz (asl AAC qayta kodlanmasdan ko'chiriladi), `+faststart`.
   - Kadrlar tezligi va nisbat saqlanadi; kichik videolar kattalashtirilmaydi. Portret videolar to'g'ri burilgan holda yoziladi.
   - Uzun tomoni 1920 dan katta video (4K) 1080p ga kichraytiriladi — telefonda farq ko'rinmaydi, fayl ~4 baravar kichik (`VIDEO_MAX_SIDE`).
   - HDR videolar (iPhone — HLG, Samsung HDR10+ — PQ) BT.2408 bo'yicha oddiy ekranga moslanadi (oq rang = 203 nit), aks holda ranglar xira va qorong'i chiqadi.
   - GPS joylashuv kabi metama'lumotlar olib tashlanadi (video QR orqali ochiq tarqaladi).
4. Natija tekshiriladi: kodek, davomiylik (±2%), tomonlar nisbati, ovoz bor-yo'qligi va butun fayl xatosiz dekodlanishi.
5. Hajm solishtiriladi. Kamida 10% kichraygan bo'lsa — siqilgan fayl olinadi. Aks holda **asl video saqlanadi** (faqat qayta kodlashsiz `faststart` qilinadi). Asl video telefonlarda ochilmaydigan formatda (HEVC, 10-bit, 4K) bo'lsa — moslashtirilgan fayl olinadi.
6. Tanlangan fayl albom papkasiga ko'chiriladi, **shundan keyingina** bazadagi manzil yangilanadi, eski fayl esa baza yozilgandan keyin o'chiriladi. Istalgan bosqichda xato bo'lsa sahifa asl video bilan ishlashda davom etadi.

Siqish butunlay avtomatik va kabinetda ko'rinmaydi. Server qayta ishga tushsa, tugallanmagan siqishlar navbatga qaytadan qo'yiladi; siqish funksiyasidan oldin yuklangan eski videolar ham ishga tushishda avtomatik siqiladi.

Video o'lchami 1080p gacha saqlanadi (4K — 1080p ga tushiriladi, telefonda farq ko'rinmaydi). AR sahifada esa video surat chegarasiga aniq tushadi: suratni to'liq qoplaydi va undan chiqmaydi, nisbat farq qilsa ortiqcha chetlari teng kesiladi (cho'zilmaydi, siqilmaydi).

### Bazada saqlanishi

Video fayl bazaga yozilmaydi — u `uploads/` da turadi, bazada (`data/db.json`) manzili va metama'lumoti:

Sinovdagi haqiqiy yozuv (iPhone uslubidagi HEVC HDR portret video):

```json
{
  "id": "z1YnU9kIyfLh",
  "image": "ji_qXBnqeuMS/image-S0JnknIgs8q9.jpg",
  "video": "ji_qXBnqeuMS/video-KyuWv2SUzkdb.mp4",
  "videoInfo": {
    "albumId": "ji_qXBnqeuMS",
    "status": "ready",
    "result": "converted",
    "originalName": "iphone-hevc-hdr-portrait.mov",
    "originalFormat": "MOV · HEVC · AAC",
    "originalSize": 16622151,
    "fileName": "video-KyuWv2SUzkdb.mp4",
    "format": "MP4 · H264 · AAC",
    "size": 18964849,
    "width": 1080, "height": 1920, "duration": 12, "fps": 30,
    "crf": 20, "preset": "slow",
    "processingSeconds": 122,
    "processedAt": "2026-10-24T12:58:32.045Z"
  }
}
```

`status`: `queued` → `processing` → `ready` (yoki `failed` — asl video ishlayveradi; `skipped` — FFmpeg yo'q). `result`: `compressed` (kichraydi), `converted` (telefonlarga moslash uchun qayta kodlandi), `original` (asl sifat saqlandi).

### Sozlamalar (`.env`)

| O'zgaruvchi | Standart | Ma'nosi |
|---|---|---|
| `MAX_VIDEO_MB` | `1000` | Bitta video uchun maksimal hajm. Brauzer 8 MB lik bo'laklarda yuboradi |
| `VIDEO_CRF` | `22` | Sifat (16–28). Kichikroq — sifatliroq va kattaroq fayl |
| `VIDEO_PRESET` | `slow` | Sekin server uchun `medium` |
| `VIDEO_MAX_SIDE` | `1920` | Uzun tomoni shundan katta video kichraytiriladi (4K → 1080p). 0 — o'lcham o'zgarmaydi |
| `FFMPEG_PATH`, `FFPROBE_PATH` | — | Bo'sh qolsa npm paketidagi (`ffmpeg-static`) yoki tizimdagi ffmpeg |

### CRF va o'lcham qanday tanlangan ("Video hajmi")

Maqsad — serverda eng kam joy, telefonda ko'rganda sifat farqi sezilmasin. Haqiqiy videolar `preset slow` bilan siqilib,
1080p etalonga nisbatan VMAF bilan o'lchandi: birinchi son — qattiq "TV" modeli, ikkinchisi — telefon modeli
(VMAF ≥ 95 — ko'z bilan farqlab bo'lmaydi; telefon modelida 100 — umuman farq yo'q). Kadrlar tartib raqami bo'yicha juftlangan.

| Video | Asl | Avvalgi: o'lcham asl, CRF 20 | 1080p, CRF 20 | **1080p, CRF 22 (hozirgi)** | 1080p, CRF 24 |
|---|---|---|---|---|---|
| Telefon 4K, 40 Mbit/s, 8 s | 38.1 MB | 31.3 MB · 100 | 8.0 MB · 99.7 / 100 | **6.9 MB · 99.5 / 100** | 6.1 MB · 98.9 / 100 |
| Telefon 1080p, 25 Mbit/s, 10 s (mayda detalli) | 30.0 MB | 9.6 MB · 95.6 | 9.6 MB · 95.6 / 100 | **7.3 MB · 93.6 / 100** | 5.7 MB · 90.9 / 99.8 |
| Allaqachon siqilgan 1080p, 5.6 Mbit/s | 6.9 MB | qayta kodlansa kattalashadi — **asl saqlanadi** | | | |

Asosiy yutuq — 4K ni 1080p ga tushirish: telefon ekrani ~1080 piksel, AR video uning bir qismida, shuning uchun 4K ning ortiqcha
piksellari baribir ko'rinmaydi. CRF 22 esa CRF 20 ga nisbatan yana 14–24% tejaydi, telefon modelida sifat 100 da qoladi.
Misol: 1000 MB lik 4K video taxminan **~180 MB**, 1000 MB lik yuqori bitreytli 1080p video **~240 MB** bo'lib saqlanadi (700 MB lik — ~125 / ~170 MB).
Allaqachon siqilgan videolar qayta kodlanganda kattalashadi — tizim bunday holda asl faylni saqlaydi.

### Sinov natijalari (to'liq jarayon, HTTP API orqali)

| Yuklangan video | Natija | Hajm | Sifat |
|---|---|---|---|
| Telefon yozuvi 1080p, 25 Mbit/s | siqildi | 30.0 → 9.6 MB (−68%) | VMAF 95.6 |
| Eksport qilingan 1080p, 5.6 Mbit/s + AAC | asl saqlandi | 20.7 MB | o'zgarmagan |
| iPhone uslubidagi HEVC 10-bit HDR, portret `.mov` | H.264 ga moslandi | 15.9 → 18.1 MB (+14%) | portret, ranglar SDR |
| 4K, 40 Mbit/s (3 s) | siqildi, 3840×2160 saqlandi | 14.8 → 12.2 MB (−18%) | VMAF 99.9 |
| Allaqachon siqilgan (oddiy va portret) | asl saqlandi | 8.9 MB | o'zgarmagan, burilish saqlangan |
| HDR HLG (BT.2408) / PQ, 720p | siqildi | 9.1 → 2.8 / 5.9 → 2.8 MB | asl SDR'ga nisbatan VMAF 95.9 / 94.6 |
| Buzilgan fayl | rad etildi (HTTP 400) | — | — |

Hamma holatda: davomiylik va nisbat o'zgarmagan, `faststart` bor, HTTP Range (206) ishlaydi, asl fayl almashtirilgandan keyin o'chirilgan, bazadagi hajm diskdagiga teng.
HEVC → H.264 da hajm biroz o'sishi tabiiy (HEVC samaraliroq kodek), lekin H.264 barcha telefonlarda ochiladi va HDR ranglari to'g'rilanadi.

## Tuzilma

```
server/
  index.js                 Express ilova, statik fayllar, xatolar
  config.js                .env sozlamalari
  db/database.js           JSON-fayl baza (data/db.json): albomlar, foydalanuvchilar, to'lovlar, studiya brendlari
  db/*-repository.js       Albom, foydalanuvchi, to'lov va profil yozuvlari
  services/album-service.js  Albom/sahifa/marker mantiqi, sahifa sozlamalari (matn, havola, maska)
  services/auth-service.js   Ro'yxatdan o'tish, kirish, parolni almashtirish, imzolangan tokenlar
  services/billing-service.js  Test muddati, aktivlashtirish, balans, to'ldirish so'rovlari
  services/chunked-upload-service.js  1000 MB gacha videolarni bo'laklab yuklash (uzilsa davom etadi)
  services/stats-service.js  Ko'rishlar statistikasi (data/stats.json, 15 soniyada bir yoziladi)
  services/profile-service.js  Profil va studiya brendi (nom, havola, logotip)
  services/ffmpeg.js       ffmpeg/ffprobe topish va ishga tushirish
  services/video-service.js  Video tekshirish, siqish, natijani tanlash
  services/video-processor.js  Fondagi navbat, bazani xavfsiz yangilash
  routes/auth-routes.js    /api/auth/* (ro'yxatdan o'tish, kirish, parol)
  routes/cabinet-routes.js /api/cabinet/* (albomlar, yuklashlar, statistika, profil, balans)
  routes/admin-routes.js   /api/admin/* (faqat bosh admin)
  routes/public-routes.js  /api/albums/:id va hodisalar (ko'ruvchi uchun)
  middleware/              auth (token, rol), upload (multer)
public/
  admin/                   Kabinet (vanilla JS): admin.js, core.js, billing.js, superadmin.js,
                           stats.js (statistika), page-tools.js (kadr, sozlamalar, paket), profile.js
  shared/mask.js           Video maskasi — kabinet va AR bir xil chizadi
  view/                    AR ko'ruvchi (three.js + MindAR), o'zbek/rus/ingliz tilida
  vendor/                  three.js va MindAR fayllari (CDN'siz, versiya papka nomida)
```

## Cheklovlar

- Bir vaqtda bitta sahifa kuzatiladi (albom varag'ida bitta video).
- To'lov hozircha qo'lda tasdiqlanadi (Payme/Click integratsiyasi yo'q). Parolni unutgan fotografga yangi parolni admin o'rnatadi (fotograf parolini «Profilim»da o'zi almashtira oladi).
- three.js (0.160.0) va MindAR (1.2.5) o'z serverimizdan beriladi (`public/vendor/`, 1 yillik kesh) — tashqi CDN'ga bog'liq emas. Versiyani yangilash: yangi papka yuklanadi va `public/view/index.html` dagi importmap hamda `admin.js` dagi `MINDAR_COMPILER_URL` o'zgartiriladi.
