import { monitorEventLoopDelay } from 'node:perf_hooks';
import { ipKey } from '../services/auth-service.js';
import { translateError } from '../utils/error-i18n.js';

/*
 * Botlardan himoya. Har so'rovda birinchi bo'lib ishlaydi — to'xtatilgan so'rov boshqa hech qanday ish boshlamaydi:
 *   1. Zaiflik qidiruvchi skanerlar (/wp-login.php, /.env, /.git ... yoki sqlmap, nikto kabi vositalar) —
 *      shunday IP 30 daqiqaga butunlay to'siladi;
 *   2. Bitta IP dan so'rovlar oqimi — daqiqalik cheklov (token savati), oshsa 429. Cheklovga qaramay to'xtamay
 *      urilaverishi ham botlik belgisi — u ham to'siladi;
 *   3. Server so'rovlarga ulgurmay qolsa (hodisalar sikli kechikmoqda) — yangi so'rovlarga qisqa 503,
 *      boshlangan video yuklashlar esa davom etadi.
 * Jadvallar xotirada va chegaralangan: minglab IP dan kelgan hujumda ham xotira o'smaydi
 */

const MINUTE_MS = 60_000;
// Bitta IP uchun: hamma so'rovlar (sahifa, rasm, video) va alohida API. Maktab sinfi bitta Wi-Fi (bitta IP) dan
// 30 ta telefonda QR ochsa ham, fotograf 100 ta rasm yuklasa ham yetadigan darajada keng
const LIMITS = {
  all: { capacity: 3000, perSecond: 50 },
  api: { capacity: 600, perSecond: 10 },
};
const STRIKE_WINDOW_MS = 10 * MINUTE_MS;
const STRIKES_TO_BAN = 8;
const REJECTS_TO_BAN = 2000;
const BAN_MS = 30 * MINUTE_MS;
const IDLE_MS = 10 * MINUTE_MS;
const MAX_TRACKED_IPS = 100_000;
// Hodisalar siklining o'rtacha kechikishi (soniya davomida) shundan oshsa — server haddan tashqari band
const OVERLOAD_MEAN_MS = 250;
const REPORT_MS = 10 * MINUTE_MS;

// Bu saytda hech qachon bo'lmagan, faqat zaiflik qidiruvchilar so'raydigan yo'llar
const PROBE_PATH = /\.(?:php\d?|aspx?|jsp|cgi|env|git|svn|hg|htaccess|htpasswd|ds_store|sql|bak|swp)(?:[/.]|$)|^\/(?:wp-|wordpress|phpmyadmin|pma\b|myadmin|cgi-bin|boaform|hnap1|actuator|solr|druid|telescope|_ignition|vendor\/phpunit|server-status|\.aws|\.ssh|\.vscode)|\.\.[/\\]|%2e%2e/i;
// Manzil ichidagi hujum (log4j, SQL inyeksiya, tizim fayllari)
const PROBE_URL = /\$\{jndi:|%24%7bjndi|<script|%3cscript|union(?:\s|\+|%20)+(?:all(?:\s|\+|%20)+)?select|\/etc\/passwd|%2fetc%2fpasswd/i;
const ATTACK_TOOLS = /\b(?:sqlmap|nikto|nmap|masscan|zgrab|nuclei|wpscan|dirbuster|gobuster|feroxbuster|ffuf|wfuzz|acunetix|netsparker|nessus|openvas|w3af|hydra|commix|xsstrike|whatweb|jaeles|havij|zmeu|fimap)\b/i;

const clients = new Map();
const counters = { limited: 0, blocked: 0, probes: 0, bans: 0, shed: 0 };
let lastSweep = 0;
let overloaded = false;

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
setInterval(() => {
  overloaded = loopDelay.mean / 1e6 > OVERLOAD_MEAN_MS;
  loopDelay.reset();
}, 1000).unref();

setInterval(() => {
  const { limited, blocked, probes, bans, shed } = counters;
  if (limited + blocked + probes + bans + shed === 0) return;
  console.log(`Himoya (10 daqiqa): ${probes} skaner so'rovi, ${bans} IP to'sildi, to'silgan IP lardan ${blocked} so'rov, `
    + `${limited} so'rov cheklovdan oshdi, server band paytida ${shed}`);
  Object.keys(counters).forEach((key) => { counters[key] = 0; });
}, REPORT_MS).unref();

/** nginx orqali kelmagan (serverning o'zidan) so'rov — haqiqiy mijoz IP si yo'q, cheklanmaydi */
function isLocal(ip) {
  return !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

/** Video bo'lagi: yuklash boshlangan, server band bo'lsa ham davom etsin (mijoz baribir qayta yuboradi) */
function isUploadChunk(req) {
  return req.method === 'PUT' && req.path.startsWith('/api/cabinet/uploads/');
}

/**
 * Bo'sh turgan IP lar vaqti-vaqti bilan o'chiriladi. Juda ko'p IP (taqsimlangan hujum) bo'lsa — eng eskilari,
 * avval to'silmaganlari; Map tartibi — oxirgi faollik tartibi (har so'rovda yozuv oxiriga o'tadi)
 */
function sweep(now) {
  if (now - lastSweep < MINUTE_MS && clients.size < MAX_TRACKED_IPS) return;
  lastSweep = now;
  for (const [key, client] of clients) {
    if (client.bannedUntil <= now && now - client.seen > IDLE_MS) clients.delete(key);
  }
  const target = MAX_TRACKED_IPS * 0.75;
  for (const [key, client] of clients) {
    if (clients.size <= target) break;
    if (client.bannedUntil <= now) clients.delete(key);
  }
  for (const [key] of clients) {
    if (clients.size <= target) break;
    clients.delete(key);
  }
}

function clientFor(key, now) {
  let client = clients.get(key);
  if (client) {
    clients.delete(key);
  } else {
    client = {
      all: { tokens: LIMITS.all.capacity, at: now },
      api: { tokens: LIMITS.api.capacity, at: now },
      rejected: 0, strikes: 0, strikeSince: 0, bannedUntil: 0, seen: now,
    };
  }
  client.seen = now;
  clients.set(key, client);
  return client;
}

/** Savatdan bitta so'rov oladi; savat vaqt o'tishi bilan to'ladi. Bo'sh bo'lsa — keyingi so'rovgacha necha soniya */
function take(bucket, limit, now) {
  bucket.tokens = Math.min(limit.capacity, bucket.tokens + ((now - bucket.at) / 1000) * limit.perSecond);
  bucket.at = now;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return 0;
  }
  return Math.max(1, Math.ceil((1 - bucket.tokens) / limit.perSecond));
}

function ban(client, now) {
  if (client.bannedUntil <= now) counters.bans += 1;
  client.bannedUntil = now + BAN_MS;
}

function isProbe(req) {
  return PROBE_PATH.test(req.path) || PROBE_URL.test(req.originalUrl);
}

/**
 * API ga — kabinet tilidagi JSON xato; sahifa va fayllarga — uch tilda qisqa matn (bitta mobil IP ni bot bilan
 * bo'lishgan oddiy odam ham nima bo'lganini tushunsin)
 */
function reply(req, res, status, message, retryAfter) {
  res.set('Connection', 'close');
  if (retryAfter) res.set('Retry-After', String(retryAfter));
  if (req.path.startsWith('/api/')) {
    res.status(status).json({ error: translateError(message, req.get('x-lang')) });
  } else {
    res.status(status).type('text/plain; charset=utf-8')
      .send([message, translateError(message, 'ru'), translateError(message, 'en')].join('\n'));
  }
}

export function shield(req, res, next) {
  const now = Date.now();
  const local = isLocal(req.ip);
  let client = null;
  if (!local) {
    sweep(now);
    client = clientFor(ipKey(req.ip), now);
    if (ATTACK_TOOLS.test(req.get('user-agent') || '')) ban(client, now);
    if (client.bannedUntil > now) {
      counters.blocked += 1;
      reply(req, res, 403, 'Kirish vaqtincha cheklangan. Keyinroq qayta urining');
      return;
    }
    if (isProbe(req)) {
      counters.probes += 1;
      if (now - client.strikeSince > STRIKE_WINDOW_MS) {
        client.strikes = 0;
        client.strikeSince = now;
      }
      client.strikes += 1;
      if (client.strikes >= STRIKES_TO_BAN) ban(client, now);
      res.set('Connection', 'close').status(404).end();
      return;
    }
  }

  if (overloaded && !isUploadChunk(req)) {
    counters.shed += 1;
    reply(req, res, 503, 'Server hozir band. Bir necha soniyadan keyin qayta urining', 3);
    return;
  }

  if (client) {
    const wait = take(client.all, LIMITS.all, now) || (req.path.startsWith('/api/') ? take(client.api, LIMITS.api, now) : 0);
    if (wait) {
      counters.limited += 1;
      client.rejected += 1;
      if (client.rejected >= REJECTS_TO_BAN) ban(client, now);
      reply(req, res, 429, 'Juda ko\'p so\'rov. Birozdan keyin qayta urining', wait);
      return;
    }
  }
  next();
}
