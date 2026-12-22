export class RequestError extends Error {
  /**
   * @param {number} status HTTP-код ошибки.
   * @param {string} message Текст ошибки для пользователя.
   */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
