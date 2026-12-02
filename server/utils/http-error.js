/**
 * HTTP status kodi bilan xato — markaziy error middleware shu kodni javobga qo'yadi.
 * details — javobga qo'shiladigan qo'shimcha maydonlar (masalan, bo'laklab yuklashda serverdagi joriy holat)
 */
export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    if (details) this.details = details;
  }
}
