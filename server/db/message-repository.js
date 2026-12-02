import { loadDb, persist } from './database.js';

/** Admin xabarlari: { id, to: userId | 'all', text, createdAt, readBy: { [userId]: vaqt } } — yangisi boshida */
export async function listMessages() {
  const db = await loadDb();
  return db.messages;
}

export async function pushMessage(message) {
  const db = await loadDb();
  db.messages.unshift(message);
  await persist();
  return message;
}

export async function removeMessage(messageId) {
  const db = await loadDb();
  const index = db.messages.findIndex((message) => message.id === messageId);
  if (index < 0) return false;
  db.messages.splice(index, 1);
  await persist();
  return true;
}

export { persist };
