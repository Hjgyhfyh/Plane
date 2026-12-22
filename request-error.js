export class RequestError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {Record<string, unknown>} [params]
   * @param {string} [message]
   */
  constructor(status, code, params = {}, message = code) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.code = code;
    this.params = params;
  }
}
