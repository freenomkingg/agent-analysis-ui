export type ApiErrorPayload = {
  error?: string
  message?: string
  [key: string]: unknown
}

export class ApiRequestError<T = ApiErrorPayload> extends Error {
  readonly status: number
  readonly data: T | undefined

  constructor(message: string, status = 0, data?: T) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.data = data
  }
}

type ApiRequestOptions = RequestInit & {
  action?: string
  connectionMessage?: string
  fallbackMessage?: string
}

function payloadMessage(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const data = payload as ApiErrorPayload
  return typeof data.error === 'string' && data.error.trim()
    ? data.error.trim()
    : typeof data.message === 'string'
      ? data.message.trim()
      : ''
}

async function request(input: RequestInfo | URL, options: ApiRequestOptions = {}) {
  const {
    action = '请求',
    connectionMessage = `无法连接后端，${action}未发出，请确认 npm run dev 已启动`,
    fallbackMessage,
    ...init
  } = options

  let response: Response
  try {
    response = await fetch(input, init)
  } catch (cause) {
    throw new ApiRequestError(connectionMessage, 0, { cause: String(cause) })
  }

  const text = await response.text()
  let data: unknown
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = undefined
    }
  }

  if (!response.ok) {
    const message = payloadMessage(data) || text.trim() || fallbackMessage || `${action}失败（HTTP ${response.status}）`
    throw new ApiRequestError(message, response.status, data as ApiErrorPayload | undefined)
  }
  return { response, text, data }
}

export async function requestJson<T>(input: RequestInfo | URL, options: ApiRequestOptions = {}): Promise<T> {
  const result = await request(input, options)
  if (result.data === undefined) {
    throw new ApiRequestError(
      `${options.action || '请求'}返回了无效 JSON（HTTP ${result.response.status}）`,
      result.response.status
    )
  }
  return result.data as T
}

export async function requestText(input: RequestInfo | URL, options: ApiRequestOptions = {}): Promise<string> {
  return (await request(input, options)).text
}

export function jsonRequest(body: unknown, options: RequestInit = {}): RequestInit {
  const headers = new Headers(options.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  return {
    ...options,
    method: options.method || 'POST',
    headers,
    body: JSON.stringify(body)
  }
}
