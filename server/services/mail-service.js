import crypto from 'node:crypto';
import tls from 'node:tls';
import { MAIL_FROM_NAME, SMTP_HOST, SMTP_PASS, SMTP_PORT, SMTP_USER } from '../config.js';
import { HttpError } from '../utils/http-error.js';

/*
 * Xat yuborish (parolni tiklash kodi). Gmail SMTP ga to'g'ridan-to'g'ri TLS orqali (465-port) — qo'shimcha kutubxonasiz.
 * Login — nextlabeluz@gmail.com, parol — Google hisobidagi "Ilova paroli" (App Password, 16 belgi), ikkalasi faqat
 * serverdagi .env da: SMTP_USER, SMTP_PASS. Berilmagan bo'lsa xat yuborilmaydi (isMailConfigured() — false)
 */

const TIMEOUT_MS = 20_000;

export function isMailConfigured() {
  return Boolean(SMTP_USER && SMTP_PASS);
}

/** "=?UTF-8?B?...?=" — sarlavhada o'zbek/rus harflari buzilmasin */
const encodeHeader = (text) => `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
/** quoted-printable: lotin matn o'qiladigan holda qoladi, faqat boshqa harflar =XX (spam filtrlari base64 matnga shubhaliroq) */
function quotedPrintable(text) {
  return text.replace(/\r?\n/g, '\n').split('\n').map((line) => {
    let encoded = '';
    for (const byte of Buffer.from(line, 'utf8')) {
      encoded += (byte >= 33 && byte <= 126 && byte !== 61) || byte === 32 ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
    encoded = encoded.replace(/ $/, '=20');
    // Qator 76 belgidan oshmasin: "=" bilan yumshoq bo'linadi (=XX ning o'rtasidan emas)
    const parts = [];
    while (encoded.length > 75) {
      let cut = 75;
      if (encoded[cut - 1] === '=') cut -= 1;
      else if (encoded[cut - 2] === '=') cut -= 2;
      parts.push(`${encoded.slice(0, cut)}=`);
      encoded = encoded.slice(cut);
    }
    parts.push(encoded);
    return parts.join('\r\n');
  }).join('\r\n');
}

/**
 * Faqat oddiy matn (HTML bezaksiz, havolasiz) — Gmail yangi manzildan kelgan avtomatik xatni kamroq spamga tushiradi:
 * shaxsiy xatga o'xshaydi
 */
function buildMessage({ to, subject, text }) {
  return [
    `From: ${encodeHeader(MAIL_FROM_NAME)} <${SMTP_USER}>`,
    `To: <${to}>`,
    `Reply-To: <${SMTP_USER}>`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${SMTP_USER.split('@')[1] || 'nextlabel.uz'}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    quotedPrintable(text),
    '',
  ].join('\r\n');
}

/** Bitta SMTP suhbati: har buyruqqa server javobini kutadi (ko'p qatorli javob "250-" bilan davom etadi) */
function smtpSession(steps) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST });
    socket.setEncoding('utf8');
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('SMTP javob bermadi')));
    let buffer = '';
    const replies = [];
    let waiting = null;
    let failure = null;
    const deliver = () => {
      if (!waiting) return;
      if (failure) waiting.reject(failure);
      else if (replies.length) waiting.resolve(replies.shift());
      else return;
      waiting = null;
    };
    socket.on('data', (chunk) => {
      buffer += chunk;
      // Javob tugadi: oxirgi to'liq qatorda kod va bo'shliq ("250 OK"), oldingilari "250-..."
      const lines = buffer.split('\r\n');
      const last = lines.at(-2);
      if (!buffer.endsWith('\r\n') || !last || last[3] !== ' ') return;
      replies.push(buffer);
      buffer = '';
      deliver();
    });
    socket.on('error', (error) => {
      failure = error;
      deliver();
    });
    socket.on('close', () => {
      failure ??= new Error('SMTP ulanishi uzildi');
      deliver();
    });
    const read = () => new Promise((resolveReply, rejectReply) => {
      waiting = { resolve: resolveReply, reject: rejectReply };
      deliver();
    });
    const expect = (reply, code) => {
      // Parol yoki manzil xatosi — xabarda faqat server javobi (maxfiy ma'lumot yo'q)
      if (!reply.startsWith(String(code))) throw new Error(`SMTP: ${reply.trim().split('\r\n').at(-1)}`);
    };
    (async () => {
      expect(await read(), 220);
      for (const [command, code] of steps) {
        socket.write(`${command}\r\n`);
        expect(await read(), code);
      }
      // Xat qabul qilindi — xayrlashuv javobini kutish shart emas
      socket.end('QUIT\r\n');
      resolve();
    })().catch((error) => {
      socket.destroy();
      reject(error);
    });
  });
}

/* ---------- Kodli xat (parolni tiklash, emailni tasdiqlash) — 3 tilda ---------- */

const CODE_MAIL_TEXT = {
  uz: {
    hello: (name) => `Assalomu alaykum, ${name}!`,
    expires: 'Kod 15 daqiqa amal qiladi. Uni hech kimga aytmang.',
    reset: {
      subject: (code) => `${code} — NEXTLABEL parolni tiklash kodi`,
      body: 'NEXTLABEL kabinetida parolni tiklash uchun kod:',
      ignore: 'Agar siz so\'ramagan bo\'lsangiz — bu xatga e\'tibor bermang, parolingiz o\'zgarmaydi.',
    },
    register: {
      subject: (code) => `${code} — NEXTLABEL tasdiqlash kodi`,
      body: 'NEXTLABEL kabinetida ro\'yxatdan o\'tishni tasdiqlash uchun kod:',
      ignore: 'Agar siz ro\'yxatdan o\'tmagan bo\'lsangiz — bu xatga e\'tibor bermang, hisob ochilmaydi.',
    },
  },
  ru: {
    hello: (name) => `Здравствуйте, ${name}!`,
    expires: 'Код действует 15 минут. Никому его не сообщайте.',
    reset: {
      subject: (code) => `${code} — код восстановления пароля NEXTLABEL`,
      body: 'Код для восстановления пароля в кабинете NEXTLABEL:',
      ignore: 'Если вы не запрашивали восстановление — просто проигнорируйте это письмо, пароль не изменится.',
    },
    register: {
      subject: (code) => `${code} — код подтверждения NEXTLABEL`,
      body: 'Код для подтверждения регистрации в кабинете NEXTLABEL:',
      ignore: 'Если вы не регистрировались — просто проигнорируйте это письмо, аккаунт не будет создан.',
    },
  },
  en: {
    hello: (name) => `Hello, ${name}!`,
    expires: 'The code is valid for 15 minutes. Do not share it with anyone.',
    reset: {
      subject: (code) => `${code} — NEXTLABEL password reset code`,
      body: 'Your NEXTLABEL dashboard password reset code:',
      ignore: 'If you did not request this, just ignore this email — your password will not change.',
    },
    register: {
      subject: (code) => `${code} — NEXTLABEL confirmation code`,
      body: 'Your code to confirm registration in the NEXTLABEL dashboard:',
      ignore: 'If you did not sign up, just ignore this email — no account will be created.',
    },
  },
};

/**
 * purpose: 'reset' | 'register'; lang — kabinet tili (X-Lang), boshqasi — o'zbekcha. Kod sarlavhada ham — xatni
 * ochmasdan ko'rinadi. Matnda havola yo'q (yangi manzildan havolali avtomatik xat spamga ko'proq tushadi)
 */
export function codeMail({ to, name, code, lang, purpose }) {
  const language = CODE_MAIL_TEXT[String(lang || '').slice(0, 2).toLowerCase()] || CODE_MAIL_TEXT.uz;
  const t = { ...language, ...language[purpose] };
  const text = `${t.hello(name || to)}\n\n${t.body}\n\n${code}\n\n${t.expires}\n${t.ignore}\n\nNEXTLABEL`;
  return { to, subject: t.subject(code), text };
}

// Gmail kuniga ~500 xatdan keyin yuborishni 24 soatga to'xtatadi — undan oldin o'zimiz to'xtaymiz (bot oqimida ham
// oxirgi kun xatlari ketib turadi va Gmail hisobi bloklanmaydi)
const DAILY_LIMIT = 450;
const DAY_MS = 24 * 60 * 60 * 1000;
const sentTimes = [];

export async function sendMail(message) {
  if (!isMailConfigured()) throw new HttpError(503, 'Email orqali tiklash hali sozlanmagan — admin bilan bog\'laning');
  const now = Date.now();
  while (sentTimes.length && now - sentTimes[0] > DAY_MS) sentTimes.shift();
  if (sentTimes.length >= DAILY_LIMIT) {
    console.error(`Xat yuborilmadi: kunlik chegara (${DAILY_LIMIT}) to'ldi`);
    throw new HttpError(503, 'Xat yuborib bo\'lmadi. Birozdan keyin qayta urinib ko\'ring yoki admin bilan bog\'laning');
  }
  sentTimes.push(now);
  const steps = [
    ['EHLO nextlabel.uz', 250],
    ['AUTH LOGIN', 334],
    [Buffer.from(SMTP_USER).toString('base64'), 334],
    [Buffer.from(SMTP_PASS).toString('base64'), 235],
    [`MAIL FROM:<${SMTP_USER}>`, 250],
    [`RCPT TO:<${message.to}>`, 250],
    ['DATA', 354],
    // Nuqta bilan boshlangan qator ikkilanadi (SMTP qoidasi), oxirida yolg'iz nuqta
    [`${buildMessage(message).replace(/\r\n\./g, '\r\n..')}\r\n.`, 250],
  ];
  try {
    await smtpSession(steps);
    // Yetkazilmadi degan shikoyatda tekshirish uchun: Gmail qabul qildi (manzil qisman yashirilgan)
    const [local, domain] = String(message.to).split('@');
    console.log(`Xat yuborildi (Gmail qabul qildi): ${local.slice(0, 2)}***@${domain} — ${message.subject}`);
  } catch (error) {
    console.error('Xat yuborilmadi:', error.message);
    throw new HttpError(503, 'Xat yuborib bo\'lmadi. Birozdan keyin qayta urinib ko\'ring yoki admin bilan bog\'laning');
  }
}
