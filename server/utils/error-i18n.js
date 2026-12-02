/*
 * Server xato xabarlarining tarjimasi. Kabinet har so'rovda `X-Lang: uz | ru | en` sarlavhasini yuboradi —
 * markaziy error middleware javobdagi xabarni shu tilga o'giradi.
 * Xabarlar kodda o'zbekcha yoziladi va o'sha matn lug'atdagi kalit bo'ladi:
 *   - doimiy xabarlar — aniq moslik (EXACT);
 *   - ichiga son, nom yoki manzil qo'shiladiganlari — andozalar (PATTERNS), tartib bilan tekshiriladi.
 * Tarjimasi topilmagan xabar o'zbekcha qoladi. Yangi `new HttpError(...)` qo'shilsa — shu yerga ru va en ham qo'shing
 */

const LANGUAGES = ['ru', 'en'];

// [o'zbekcha (kodda qanday bo'lsa), ruscha, inglizcha]
const EXACT_ENTRIES = [
  // Kirish, parol, hisob
  ["Avval tizimga kiring", "Сначала войдите в систему", "Please sign in first"],
  ["Xavfsizlik uchun avval parolingizni yangilang", "В целях безопасности сначала смените пароль", "For security reasons, please change your password first"],
  ["Bu bo'lim faqat admin uchun", "Этот раздел доступен только администратору", "This section is available to the administrator only"],
  ["Email manzil noto'g'ri", "Неверный адрес электронной почты", "Invalid email address"],
  ["Bu login band", "Этот логин уже занят", "This login is already taken"],
  ["Ismingizni kiriting", "Введите ваше имя", "Please enter your name"],
  ["Bu email bilan allaqachon ro'yxatdan o'tilgan", "Этот email уже зарегистрирован", "This email is already registered"],
  ["Login yoki parol noto'g'ri", "Неверный логин или пароль", "Incorrect login or password"],
  ["Hisobingiz bloklangan. Admin bilan bog'laning", "Ваш аккаунт заблокирован. Свяжитесь с администратором", "Your account has been blocked. Please contact the administrator"],
  ["Yangi parol eskisidan farq qilsin", "Новый пароль должен отличаться от текущего", "The new password must be different from the current one"],
  ["Joriy parol noto'g'ri", "Неверный текущий пароль", "The current password is incorrect"],
  ["Juda ko'p urinish. Bir daqiqadan keyin qayta urining", "Слишком много попыток. Повторите через минуту", "Too many attempts. Please try again in a minute"],
  ["Juda ko'p urinish. Keyinroq qayta urining", "Слишком много попыток. Повторите позже", "Too many attempts. Please try again later"],
  // Parolni email orqali tiklash
  ["Kod noto'g'ri yoki muddati o'tgan. Yangi kod so'rang", "Неверный или просроченный код. Запросите новый код", "The code is incorrect or has expired. Please request a new code"],
  ["Email orqali tiklash hali sozlanmagan — admin bilan bog'laning", "Восстановление по email пока не настроено — свяжитесь с администратором", "Email recovery is not set up yet — please contact the administrator"],
  ["Xat yuborib bo'lmadi. Birozdan keyin qayta urinib ko'ring yoki admin bilan bog'laning", "Не удалось отправить письмо. Попробуйте позже или свяжитесь с администратором", "Could not send the email. Please try again later or contact the administrator"],
  // middleware/shield.js — botlardan himoya
  ["Juda ko'p so'rov. Birozdan keyin qayta urining", "Слишком много запросов. Повторите немного позже", "Too many requests. Please try again shortly"],
  ["Server hozir band. Bir necha soniyadan keyin qayta urining", "Сервер сейчас перегружен. Повторите через несколько секунд", "The server is busy right now. Please try again in a few seconds"],
  ["Kirish vaqtincha cheklangan. Keyinroq qayta urining", "Доступ временно ограничен. Повторите позже", "Access is temporarily restricted. Please try again later"],
  ["Parol juda uzun", "Пароль слишком длинный", "The password is too long"],
  ["Parol 123456, 111111 yoki qwerty kabi ketma-ket/takrorlanuvchi bo'lmasin", "Пароль не должен быть простой последовательностью или повтором, как 123456, 111111 или qwerty", "The password must not be a simple sequence or repetition like 123456, 111111 or qwerty"],
  ["Bu juda mashhur parol — boshqasini tanlang", "Это слишком распространённый пароль — выберите другой", "This password is too common — please choose another one"],
  ["Parol noto'g'ri", "Неверный пароль", "Incorrect password"],
  ["Bosh admin hisobini o'chirib bo'lmaydi", "Аккаунт главного администратора удалить нельзя", "The main administrator account cannot be deleted"],
  ["Hisob allaqachon o'chirilgan", "Аккаунт уже удалён", "The account has already been deleted"],
  ["Kutilayotgan to'lov so'rovingiz bor. Avval admin uni ko'rib chiqsin", "У вас есть ожидающий запрос на оплату. Дождитесь, пока администратор его рассмотрит", "You have a pending payment request. Please wait until the administrator reviews it"],
  ["Bu hisob o'chirilmagan", "Этот аккаунт не удалён", "This account has not been deleted"],
  ["Bu hisobning saqlash muddati o'tgan — tiklab bo'lmaydi", "Срок хранения этого аккаунта истёк — восстановить его нельзя", "This account's retention period has expired — it cannot be restored"],
  ["Foydalanuvchi topilmadi", "Пользователь не найден", "User not found"],
  ["O'chirilgan hisob — avval uni tiklang", "Аккаунт удалён — сначала восстановите его", "The account is deleted — restore it first"],
  ["Ism bo'sh bo'lmasin", "Имя не может быть пустым", "The name cannot be empty"],
  ["Bu email boshqa hisobda band", "Этот email уже используется в другом аккаунте", "This email is already used by another account"],

  // Albomlar va rasmlar
  ["Albom topilmadi", "Альбом не найден", "Album not found"],
  ["O'chirilgan albom topilmadi", "Удалённый альбом не найден", "Deleted album not found"],
  ["Albom egasining hisobi o'chirilgan — avval hisobni tiklang", "Аккаунт владельца альбома удалён — сначала восстановите аккаунт", "The album owner's account is deleted — restore the account first"],
  ["Albom nomini kiriting", "Введите название альбома", "Please enter the album name"],
  ["Sahifa topilmadi", "Страница альбома не найдена", "Album page not found"],
  ["O'chirilgan rasm topilmadi", "Удалённое фото не найдено", "Deleted photo not found"],
  ["Rasm va video ikkalasi ham kerak", "Нужны и фото, и видео", "Both a photo and a video are required"],
  ["Yangi rasm yoki video tanlang", "Выберите новое фото или видео", "Choose a new photo or video"],
  ["Bu rasm hozirgina o'zgartirildi yoki o'chirildi — sahifani yangilang", "Это фото только что изменили или удалили — обновите страницу", "This photo was just changed or deleted — please refresh the page"],
  ["Maska rasmi yuborilmadi", "Изображение маски не отправлено", "No mask image was sent"],
  ["Avval maska rasmini yuklang", "Сначала загрузите изображение маски", "Upload the mask image first"],
  ["Burilish 0, 90, 180 yoki 270 daraja bo'lsin", "Поворот должен быть 0, 90, 180 или 270 градусов", "Rotation must be 0, 90, 180 or 270 degrees"],
  ["Video oxiri noto'g'ri", "Неверное время окончания видео", "Invalid video end time"],
  ["Statistika faqat admin uchun", "Статистика доступна только администратору", "Statistics are available to the administrator only"],
  ["Logotip yuborilmadi", "Логотип не отправлен", "No logo was sent"],
  ["Avval albomga surat va video yuklang", "Сначала загрузите в альбом фото и видео", "Upload photos and videos to the album first"],

  // AR markerlar
  [".mind fayl yuborilmadi", "Файл .mind не отправлен", "No .mind file was sent"],
  ["Bitta rasm uchun bitta marker yuboring", "Отправьте один маркер для одного фото", "Send exactly one marker per photo"],
  ["targetOrder JSON formatida emas", "targetOrder не в формате JSON", "targetOrder is not valid JSON"],
  ["targetOrder albom sahifalariga mos emas", "targetOrder не соответствует страницам альбома", "targetOrder does not match the album pages"],
  ["Markerlar soni sahifalar soniga mos emas", "Количество маркеров не совпадает с количеством страниц", "The number of markers does not match the number of pages"],
  ["Marker fayli buzilgan (.mind)", "Файл маркеров повреждён (.mind)", "The marker file is corrupted (.mind)"],
  ["Markerlar juda ko'p", "Слишком много маркеров", "Too many markers"],

  // Fayllar va bo'laklab yuklash
  ["Chek rasm (JPG, PNG) yoki PDF bo'lishi kerak", "Чек должен быть изображением (JPG, PNG) или PDF", "The receipt must be an image (JPG, PNG) or a PDF"],
  ["Fayl buzilgan yoki rasm emas", "Файл повреждён или не является изображением", "The file is corrupted or is not an image"],
  ["Serverda joy vaqtincha yetarli emas. Birozdan keyin urinib ko'ring yoki admin bilan bog'laning", "На сервере временно не хватает места. Попробуйте позже или свяжитесь с администратором", "The server is temporarily out of space. Please try again later or contact the administrator"],
  ["Chek fayli buzilgan yoki rasm emas", "Файл чека повреждён или не является изображением", "The receipt file is corrupted or is not an image"],
  ["Video faylni o'qib bo'lmadi. Fayl buzilgan yoki video emas.", "Не удалось прочитать видеофайл. Файл повреждён или не является видео.", "Could not read the video file. The file is corrupted or is not a video."],
  ["Yuklash holati yangilandi, davom ettirilmoqda", "Состояние загрузки обновлено, загрузка продолжается", "Upload state updated, resuming"],
  ["Yuklash topilmadi yoki muddati o'tgan. Videoni qaytadan tanlang", "Загрузка не найдена или устарела. Выберите видео заново", "Upload not found or expired. Please select the video again"],
  ["Fayl hajmi noto'g'ri", "Неверный размер файла", "Invalid file size"],
  ["Bu fayl video emas yoki formati qo'llab-quvvatlanmaydi", "Этот файл не является видео или его формат не поддерживается", "This file is not a video or its format is not supported"],
  ["Bo'lak hajmi noto'g'ri", "Неверный размер части файла", "Invalid chunk size"],
  ["Bo'lak uzilib qoldi", "Передача части файла прервалась", "The chunk upload was interrupted"],
  ["Bo'lak to'liq kelmadi", "Часть файла получена не полностью", "The chunk was not received in full"],
  ["Video hali to'liq yuklanmagan", "Видео ещё не загружено полностью", "The video has not been fully uploaded yet"],

  // Havolalar
  ["Havola noto'g'ri", "Неверная ссылка", "Invalid link"],
  ["Havola https://, tel: yoki mailto: bilan boshlansin", "Ссылка должна начинаться с https://, tel: или mailto:", "The link must start with https://, tel: or mailto:"],
  ["Havola juda uzun", "Ссылка слишком длинная", "The link is too long"],

  // Admin xabarlari
  ["Xabar matnini yozing", "Введите текст сообщения", "Please enter the message text"],
  ["Fotograf topilmadi", "Фотограф не найден", "Photographer not found"],
  ["Xabar topilmadi", "Сообщение не найдено", "Message not found"],

  // Balans va to'lovlar
  ["Paketlar noto'g'ri", "Неверный список пакетов", "Invalid packages"],
  ["Albom egasi topilmadi", "Владелец альбома не найден", "Album owner not found"],
  ["Albom allaqachon aktiv", "Альбом уже активирован", "The album is already active"],
  ["Admin uchun balans kerak emas", "Администратору баланс не нужен", "The administrator does not need a balance"],
  ["Tasdiqlanmagan so'rovlaringiz ko'p. Admin tasdiqlashini kuting", "У вас слишком много неподтверждённых запросов. Дождитесь подтверждения администратора", "You have too many unconfirmed requests. Please wait for the administrator to confirm them"],
  ["Bunday paket yo'q", "Такого пакета нет", "No such package"],
  ["To'lov chekini yuklang", "Загрузите чек об оплате", "Please upload the payment receipt"],
  ["So'rov topilmadi", "Запрос не найден", "Request not found"],
  ["Bu so'rovga chek yuklanmagan", "К этому запросу не приложен чек", "No receipt was uploaded for this request"],
  ["So'rov allaqachon ko'rib chiqilgan", "Запрос уже рассмотрен", "The request has already been reviewed"],
  ["Miqdor 0 bo'lmasin", "Количество не может быть равно 0", "The amount cannot be 0"],
  ["Balans manfiy bo'lib qoladi", "Баланс станет отрицательным", "The balance would become negative"],

  // Umumiy (index.js va to'g'ridan-to'g'ri res.json qilinadiganlar)
  ["Serverda xatolik yuz berdi", "На сервере произошла ошибка", "A server error occurred"],
  ["Bunday API manzil yo'q", "Такого адреса API нет", "No such API endpoint"],
  ["Chek fayli topilmadi", "Файл чека не найден", "Receipt file not found"],
];

// billing-service wholeNumber(value, label, …) → "<label> noto'g'ri"
const INVALID_FIELDS = {
  'Test kunlari': ['Неверное число тестовых дней', 'Invalid number of test days'],
  'Paketdagi N coin soni': ['Неверное количество N coin в пакете', 'Invalid number of N coin in the package'],
  'Paket narxi': ['Неверная цена пакета', 'Invalid package price'],
  'N coin soni': ['Неверное количество N coin', 'Invalid number of N coin'],
  Miqdor: ['Неверное количество', 'Invalid amount'],
};

// album-service parseDimension(value, 'width' | 'height')
const DIMENSIONS = { width: ['ширина', 'width'], height: ['высота', 'height'] };

// multer xabarlari (index.js: "Yuklashda xatolik: <multer xabari>"); inglizchasi o'zicha qoladi
const MULTER_RU = {
  'Too many parts': 'слишком много частей',
  'File too large': 'файл слишком большой',
  'Too many files': 'слишком много файлов',
  'Field name too long': 'слишком длинное имя поля',
  'Field value too long': 'слишком длинное значение поля',
  'Too many fields': 'слишком много полей',
  'Unexpected file field': 'неожиданное поле файла',
  'Field name missing': 'не указано имя поля',
  'Field name nesting too deep': 'слишком глубокая вложенность имени поля',
  'Field name array index too large': 'слишком большой индекс массива в имени поля',
  'File stream was destroyed': 'поток файла был прерван',
  'Invalid field name': 'недопустимое имя поля',
};

const NUMBER = '(-?\\d+(?:[.,]\\d+)?)';
const pick = (table, key, index) => (Object.hasOwn(table, key) ? table[key][index] : null);

/** Andozalar: ru/en funksiyasi null qaytarsa — keyingi andoza tekshiriladi, oxiri — asl xabar */
const PATTERNS = [
  {
    // billing-service: activateAlbum / activateNewPages
    re: new RegExp(`^Balans yetarli emas: ${NUMBER} N coin kerak, balansingizda ${NUMBER}$`),
    ru: (need, have) => `Недостаточно средств на балансе: нужно ${need} N coin, у вас ${have}`,
    en: (need, have) => `Insufficient balance: ${need} N coin needed, you have ${have}`,
  },
  {
    // billing-service: createTopup — chek qayta yuborilgan
    re: /^Bu chek avval yuborilgan \(so'rov #([^)]*)\)\. Har bir to'lov uchun o'z chekini yuklang$/,
    ru: (code) => `Этот чек уже был отправлен (запрос #${code}). Для каждой оплаты загружайте отдельный чек`,
    en: (code) => `This receipt has already been submitted (request #${code}). Please upload a separate receipt for each payment`,
  },
  {
    // album-service: assertPageSlot
    re: /^Bitta albomga \(bitta QR ga\) (\d+) tagacha rasm va video qo'yiladi\. Davomi uchun yangi albom yarating$/,
    ru: (max) => `В один альбом (один QR) можно добавить не более ${max} фото с видео. Для остальных создайте новый альбом`,
    en: (max) => `One album (one QR) can hold up to ${max} photos with videos. Create a new album for the rest`,
  },
  {
    // album-service: parseDimension
    re: /^Rasm o'lchami noto'g'ri: (.+)$/,
    ru: (label) => `Неверный размер изображения: ${pick(DIMENSIONS, label, 0) ?? label}`,
    en: (label) => `Invalid image size: ${pick(DIMENSIONS, label, 1) ?? label}`,
  },
  {
    // album-service: normalizeVideoEdit
    re: new RegExp(`^Kesilgan qism kamida ${NUMBER} soniya bo'lsin$`),
    ru: (seconds) => `Обрезанный фрагмент должен длиться не менее ${seconds} с`,
    en: (seconds) => `The trimmed clip must be at least ${seconds} seconds long`,
  },
  {
    // chunked-upload-service: createUpload
    re: new RegExp(`^Video juda katta: ${NUMBER} MB\\. Eng ko'pi ${NUMBER} MB$`),
    ru: (size, max) => `Видео слишком большое: ${size} MB. Максимум ${max} MB`,
    en: (size, max) => `The video is too large: ${size} MB. The maximum is ${max} MB`,
  },
  {
    // upload.js: verifyPageImage
    re: new RegExp(`^Rasm juda katta \\(maksimal ${NUMBER} MB\\)$`),
    ru: (max) => `Фото слишком большое (максимум ${max} MB)`,
    en: (max) => `The photo is too large (maximum ${max} MB)`,
  },
  {
    // album-service: createAlbum
    re: new RegExp(`^Albomlar soni chegarasiga yetdi \\(${NUMBER}\\)\\. Keraksizlarini o'chiring$`),
    ru: (max) => `Достигнут предел количества альбомов (${max}). Удалите ненужные`,
    en: (max) => `You have reached the album limit (${max}). Delete the ones you no longer need`,
  },
  {
    // index.js: multer LIMIT_FILE_SIZE
    re: new RegExp(`^Fayl juda katta \\(maksimal ${NUMBER} MB\\)$`),
    ru: (max) => `Файл слишком большой (максимум ${max} MB)`,
    en: (max) => `The file is too large (maximum ${max} MB)`,
  },
  {
    // middleware/upload.js: fileFilter — "<maydon> (<mime turi>)"
    re: /^Fayl turi qo'llab-quvvatlanmaydi: (.*)$/s,
    ru: (detail) => `Тип файла не поддерживается: ${detail}`,
    en: (detail) => `Unsupported file type: ${detail}`,
  },
  {
    // index.js: boshqa multer xatolari
    re: /^Yuklashda xatolik: (.*)$/s,
    ru: (detail) => `Ошибка загрузки: ${Object.hasOwn(MULTER_RU, detail) ? MULTER_RU[detail] : detail}`,
    en: (detail) => `Upload error: ${detail}`,
  },
  {
    // message-service: cleanText
    re: /^Xabar juda uzun \(ko'pi bilan (\d+) belgi\)$/,
    ru: (max) => `Сообщение слишком длинное (не более ${max} символов)`,
    en: (max) => `The message is too long (maximum ${max} characters)`,
  },
  {
    // auth-service: passwordProblem
    re: /^Parol kamida (\d+) ta belgidan iborat bo'lsin$/,
    ru: (min) => `Пароль должен содержать не менее ${min} символов`,
    en: (min) => `The password must be at least ${min} characters long`,
  },
  {
    // account-service: restoreAccount
    re: /^(.+) manzili bilan yangi hisob ochilgan — bu hisobni tiklab bo'lmaydi$/,
    ru: (email) => `На адрес ${email} уже зарегистрирован новый аккаунт — этот аккаунт восстановить нельзя`,
    en: (email) => `A new account has been registered with ${email} — this account cannot be restored`,
  },
  {
    // billing-service: wholeNumber — "<label> noto'g'ri" (doimiy "… noto'g'ri" xabarlari EXACT da)
    re: /^(.+) noto'g'ri$/,
    ru: (label) => pick(INVALID_FIELDS, label, 0),
    en: (label) => pick(INVALID_FIELDS, label, 1),
  },
  // express.json (body-parser) va Express router xabarlari — inglizcha keladi
  {
    re: /^request entity too large$/i,
    ru: () => 'Слишком большой запрос',
    en: () => 'The request is too large',
  },
  {
    re: /\bin JSON at position\b|\bis not valid JSON\b|^Unexpected end of JSON input$/,
    ru: () => 'Неверный формат JSON в запросе',
    en: () => 'Invalid JSON in the request',
  },
  {
    re: /^Failed to decode param\b/,
    ru: () => 'Неверный адрес запроса',
    en: () => 'Invalid request URL',
  },
];

/** Tipografik apostrof va bo'shliqlar farqi moslikni buzmasin */
function normalize(text) {
  return text.replace(/[‘’ʻʼ`]/g, '\'').replace(/\s+/g, ' ').trim();
}

const EXACT = new Map(EXACT_ENTRIES.map(([uz, ru, en]) => [normalize(uz), { ru, en }]));

/** "ru", "RU", "ru-RU" → "ru"; boshqasi — null (o'zbekcha) */
function targetLanguage(lang) {
  if (typeof lang !== 'string') return null;
  const code = lang.trim().toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.includes(code) ? code : null;
}

/**
 * Xato xabarini so'ralgan tilga o'giradi. lang — X-Lang sarlavhasi (uz | ru | en); ru/en bo'lmasa yoki
 * tarjima topilmasa — xabar o'zgarishsiz qaytadi. Hech qachon xato tashlamaydi
 */
export function translateError(message, lang) {
  try {
    const target = targetLanguage(lang);
    if (!target || typeof message !== 'string' || !message) return message;
    const key = normalize(message);
    const exact = EXACT.get(key);
    if (exact) return exact[target];
    for (const pattern of PATTERNS) {
      const match = pattern.re.exec(key);
      if (!match) continue;
      const translated = pattern[target](...match.slice(1));
      if (translated) return translated;
    }
  } catch (error) {
    // Tarjima javobni hech qachon buzmasin — asl xabar qaytadi
    console.warn('Xato xabarini tarjima qilib bo\'lmadi:', error?.message);
  }
  return message;
}
