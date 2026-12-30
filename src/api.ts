import { randomBytes } from 'node:crypto'
import { HTTP } from 'koishi'
import JSONBig from 'json-bigint'
import type { Credentials, QRCodeResponse, QRStatusResponse, SendMessageResponse, UpdatesResponse, UploadUrlRequest, UploadUrlResponse } from './types'
import { translate } from './i18n'

const json = JSONBig({ storeAsString: true, protoAction: 'ignore', constructorAction: 'ignore' })

export const API_URL = 'https://ilinkai.weixin.qq.com'
export const CDN_URL = 'https://novac2c.cdn.weixin.qq.com/c2c'

export class ApiError extends Error {
  constructor(public code: number | string, operation: string, locale = 'zh-CN') {
    super(translate(locale, 'wechat-clawbot.error.' + operation, [code]))
    this.name = 'ApiError'
  }
}

export function safeError(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && error.message) return error.message
  return '操作失败，请检查连接后重试。'
}

export function weixinUrl(value: string, locale = 'zh-CN'): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.endsWith('.weixin.qq.com')) {
    throw new ApiError('INVALID_HOST', 'connectFailed', locale)
  }
  return url.pathname === '/' && !url.search ? url.origin : url.toString()
}

export function encodeClientVersion(version: string): string {
  const parts = version.split('.')
  const major = Number(parts[0])
  const minor = Number(parts[1])
  const patch = Number(parts[2])
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return '0'
  return String((major << 16) | (minor << 8) | patch)
}

function randomUin(): string {
  return Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64')
}

export interface RequestOptions {
  signal?: AbortSignal
  timeout?: number
  baseUrl?: string
  anonymous?: boolean
  get?: boolean
  channelVersion?: string
  botAgent?: string
  routeTag?: string
}

export class WeixinApi {
  credentials?: Credentials

  constructor(public http: any, public timeout = 15000, public clientVersion = '2.4.10', public locale = 'zh-CN') {}

  async request<T>(path: string, data?: unknown, options: RequestOptions = {}): Promise<T> {
    const base = options.baseUrl || this.credentials?.baseUrl || API_URL
    const target = new URL(path.replace(/^\//, ''), base.endsWith('/') ? base : base + '/')
    if (options.routeTag) {
      target.searchParams.set('_cradle_hostname', options.routeTag.startsWith('g') ? options.routeTag : 'g' + options.routeTag)
    }
    const headers: Record<string, string> = {
      'iLink-App-Id': 'bot',
      'iLink-App-ClientVersion': encodeClientVersion(this.clientVersion),
    }
    if (options.routeTag) headers.SKRouteTag = options.routeTag
    if (!options.get) {
      headers['Content-Type'] = 'application/json'
      headers.AuthorizationType = 'ilink_bot_token'
      headers['X-WECHAT-UIN'] = randomUin()
    }
    if (!options.anonymous) {
      if (!this.credentials) throw new ApiError('NOT_LOGGED_IN', 'connectFailed', this.locale)
      headers.Authorization = 'Bearer ' + this.credentials.token
      if (data && typeof data === 'object') {
        data = Object.assign({}, data, {
          base_info: {
            channel_version: options.channelVersion || '2.4.10',
            bot_agent: options.botAgent || 'Koishi/4.18',
          },
        })
      }
    }
    const url = target.toString()
    const parentSignal = options.signal
    const controller = new AbortController()
    const forwardAbort = () => controller.abort(parentSignal?.reason)
    if (parentSignal?.aborted) forwardAbort()
    else parentSignal?.addEventListener('abort', forwardAbort, { once: true })
    try {
      const result = await this.http(url, {
        method: options.get ? 'GET' : 'POST',
        data: options.get ? undefined : data,
        headers,
        signal: controller.signal,
        timeout: options.timeout || this.timeout,
        redirect: 'error',
        validateStatus: (status: number) => status >= 200 && status < 300,
        responseType: async (raw: any) => json.parse(await raw.text()),
      })
      const body = result.data as any
      for (const code of [body?.ret, body?.errcode]) {
        if (typeof code === 'number' && code !== 0) throw new ApiError(code, 'apiRequestFailed', this.locale)
      }
      return body as T
    } catch (error) {
      if (parentSignal?.aborted) throw parentSignal.reason
      if (error instanceof ApiError) throw error
      if (HTTP.Error.is(error)) throw new ApiError(error.code || error.response?.status || 'NETWORK', 'apiRequestFailed', this.locale)
      throw new ApiError('INVALID_RESPONSE', 'apiRequestFailed', this.locale)
    } finally {
      parentSignal?.removeEventListener('abort', forwardAbort)
    }
  }

  getQRCode(tokens: string[], signal?: AbortSignal) {
    return this.request<QRCodeResponse>('ilink/bot/get_bot_qrcode?bot_type=3', {
      local_token_list: tokens.slice(-10),
    }, { anonymous: true, baseUrl: API_URL, signal })
  }

  getQRStatus(qrcode: string, baseUrl: string, signal?: AbortSignal, code?: string, routeTag?: string) {
    const params = new URLSearchParams({ qrcode })
    if (code) params.set('verify_code', code)
    return this.request<QRStatusResponse>('ilink/bot/get_qrcode_status?' + params.toString(), undefined, {
      anonymous: true, get: true, baseUrl, timeout: 35000, signal, routeTag,
    })
  }

  getUpdates(cursor: string, timeout: number, signal?: AbortSignal, channelVersion?: string, botAgent?: string, routeTag?: string) {
    return this.request<UpdatesResponse>('ilink/bot/getupdates', { get_updates_buf: cursor }, {
      timeout, signal, channelVersion, botAgent, routeTag,
    })
  }

  sendMessage(msg: Record<string, unknown>, signal?: AbortSignal, channelVersion?: string, botAgent?: string, routeTag?: string, timeout?: number) {
    return this.request<SendMessageResponse>('ilink/bot/sendmessage', { msg }, { signal, channelVersion, botAgent, routeTag, timeout })
  }

  getUploadUrl(body: UploadUrlRequest, signal?: AbortSignal, channelVersion?: string, botAgent?: string, routeTag?: string, timeout?: number) {
    return this.request<UploadUrlResponse>('ilink/bot/getuploadurl', body, { signal, channelVersion, botAgent, routeTag, timeout })
  }

  /** 获取 typing_ticket，作为发送“正在输入”状态的前置凭证。 */
  getConfig(ilinkUserId: string, contextToken: string | undefined, signal?: AbortSignal, channelVersion?: string, botAgent?: string, routeTag?: string) {
    return this.request<{ ret?: number; errmsg?: string; typing_ticket?: string }>('ilink/bot/getconfig', {
      ilink_user_id: ilinkUserId,
      context_token: contextToken,
    }, { signal, channelVersion, botAgent, routeTag })
  }

  /** 上报输入状态；status 1/2 对应开始/结束输入。 */
  sendTyping(ilinkUserId: string, typingTicket: string, status: 1 | 2, signal?: AbortSignal, channelVersion?: string, botAgent?: string, routeTag?: string) {
    return this.request('ilink/bot/sendtyping', {
      ilink_user_id: ilinkUserId,
      typing_ticket: typingTicket,
      status,
    }, { signal, channelVersion, botAgent, routeTag })
  }

  notify(path: 'start' | 'stop', signal?: AbortSignal, channelVersion?: string, botAgent?: string, routeTag?: string) {
    return this.request('ilink/bot/msg/notify' + path, {}, { signal, channelVersion, botAgent, routeTag })
  }
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const abort = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
