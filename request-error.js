export class RequestError extends Error {
  constructor(status, code, params = {}, message = code) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.code = code;
    this.params = params;
  }
}
