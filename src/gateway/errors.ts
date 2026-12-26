/** Rendered in OpenAI's error shape so existing SDKs raise their usual exceptions. */
export class ApiError extends Error {
  status: number
  code: string
  headers: Record<string, string>
  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.headers = headers
  }
  body() {
    const type = this.status === 401 ? 'authentication_error' : this.status === 429 ? 'rate_limit_error' : this.status >= 500 ? 'api_error' : 'invalid_request_error'
    return { error: { message: this.message, type, code: this.code, param: null } }
  }
}
