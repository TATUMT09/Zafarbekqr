import * as messageRepository from '../db/message-repository.js';
import * as userRepository from '../db/user-repository.js';
import { HttpError } from '../utils/http-error.js';
import { generateId } from '../utils/ids.js';

/*
 * Admin xabarlari fotograflarga: bittasiga yoki hammaga. Fotograf kabinetida ko'radi (albomlar sahifasi tepasida
 * va hisob menyusidagi «Xabarlar»da), o'qiganini belgilaydi — admin kim o'qiganini ko'radi.
 * "Hammaga" xabari faqat o'sha paytda ro'yxatdan o'tgan fotograflarga — yangi kelganlarga eski e'lonlar chiqmaydi
 */

export const TO_ALL = 'all';
const MAX_LENGTH = 2000;

function cleanText(text) {
  // Qator ko'chishi qoladi, boshqa boshqaruv belgilari olib tashlanadi
  const value = String(text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  if (!value) throw new HttpError(400, 'Xabar matnini yozing');
  if (value.length > MAX_LENGTH) throw new HttpError(400, `Xabar juda uzun (ko'pi bilan ${MAX_LENGTH} belgi)`);
  return value;
}

const isFor = (message, user) => message.to === user.id || (message.to === TO_ALL && message.createdAt >= user.createdAt);

export async function sendMessage({ to, text }) {
  const recipient = to === TO_ALL ? TO_ALL : String(to || '');
  if (recipient !== TO_ALL) {
    const user = await userRepository.findUserById(recipient);
    if (!user || user.deletedAt) throw new HttpError(404, 'Fotograf topilmadi');
  }
  return messageRepository.pushMessage({ id: generateId(), to: recipient, text: cleanText(text), createdAt: new Date().toISOString(), readBy: {} });
}

/** Fotografning xabarlari (yangisi birinchi) */
export async function listForUser(user) {
  const messages = await messageRepository.listMessages();
  return messages.filter((message) => isFor(message, user)).map((message) => ({
    id: message.id,
    text: message.text,
    createdAt: message.createdAt,
    toAll: message.to === TO_ALL,
    read: Boolean(message.readBy?.[user.id]),
  }));
}

/** ids berilmasa — hammasi o'qildi */
export async function markRead(user, ids) {
  const wanted = Array.isArray(ids) ? new Set(ids.map(String)) : null;
  const now = new Date().toISOString();
  let changed = false;
  for (const message of await messageRepository.listMessages()) {
    if (!isFor(message, user) || message.readBy?.[user.id] || (wanted && !wanted.has(message.id))) continue;
    message.readBy = { ...message.readBy, [user.id]: now };
    changed = true;
  }
  if (changed) await messageRepository.persist();
}

/** Admin uchun: yuborilgan xabarlar — kimga, kim o'qigan */
export async function listSent() {
  const [messages, users] = await Promise.all([messageRepository.listMessages(), userRepository.listUsers()]);
  const names = new Map(users.map((user) => [user.id, user.name]));
  return messages.map((message) => {
    const toAll = message.to === TO_ALL;
    const recipients = toAll ? users.filter((user) => !user.deletedAt && isFor(message, user)).length : 1;
    return {
      id: message.id,
      text: message.text,
      createdAt: message.createdAt,
      toAll,
      toName: toAll ? 'Hammaga' : names.get(message.to) || 'O\'chirilgan fotograf',
      recipients,
      readCount: Object.keys(message.readBy || {}).length,
    };
  });
}

export async function deleteMessage(messageId) {
  if (!(await messageRepository.removeMessage(messageId))) throw new HttpError(404, 'Xabar topilmadi');
}
