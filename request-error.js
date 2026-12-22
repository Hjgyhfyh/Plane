export class RequestError extends Error {
  /**
   * @param {number} status HTTP-код ошибки.
   * @param {string} message Текст ошибки для пользователя.
   * @param {{code?: string, retryAt?: number|null, scope?: string|null, transient?: boolean, resumeAfter?: number|null}} [details]
   */
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.code = details.code;
    this.retryAt = details.retryAt;
    this.scope = details.scope;
    this.transient = details.transient;
    this.resumeAfter = details.resumeAfter;
  }
}
