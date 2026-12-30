import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import QRCode from 'qrcode'

import { LoginFlow } from './login'
import { localeFromAcceptLanguage, normalizeLocale, translate } from './i18n'
import { pageHtml } from './page'
import type { WeixinClawbotBot } from './bot'

interface Entry {
  url: string
  dispose?: () => void
}

interface Session {
  token: string
  flow: LoginFlow
  entry: Entry
  controller: AbortController
  closed: boolean
  refreshCount: number
  locale: string
  pinResolve?: () => void
  pinTimer?: NodeJS.Timeout
  timer?: NodeJS.Timeout
}

function buildBase(ctx: any) {
  const server = (ctx as any).server
  const config = server?.config as any
  return config?.selfUrl || (server?.port ? server.selfUrl : 'http://127.0.0.1:' + (config?.port || 5140))
}

/** server-temp 生成二维码地址时必须依赖 server.selfUrl；缺失时在发起登录前给出明确错误。 */
function requireServerSelfUrl(ctx: any, locale: string) {
  const value = ctx?.server?.config?.selfUrl
  if (!value || !String(value).trim()) {
    throw new Error(translate(locale, 'wechat-clawbot.login.tempSelfUrlRequired'))
  }
  return String(value).trim()
}

function readTokenRequest(koa: any): { body: Record<string, any>; token: string } | undefined {
  try {
    const raw = koa?.request?.body
    const body = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw
    if (!body || typeof body !== 'object' || Array.isArray(body)) return
    const token = body.token
    if (typeof token !== 'string' || !token || token.length > 256) return
    return { body, token }
  } catch {
    return
  }
}

type LoginListener = (data?: any) => Promise<{ url: string }>

interface SharedRegistry {
  entries: Map<string, WebLogin>
  entry?: { dispose?: () => void }
  legacyListener?: LoginListener
}

// Console 服务可能在插件之前重建，注册表必须与具体 Console 实例绑定。
const registries = new WeakMap<object, SharedRegistry>()

function consoleRegistryKey(console: any) {
  return console.ctx || console
}

function getRegistry(ctx: any): SharedRegistry {
  const console = ctx.console
  const key = consoleRegistryKey(console)
  let registry = registries.get(key)
  if (!registry) {
    registry = { entries: new Map() }
    registries.set(key, registry)
  }
  return registry
}

export class WebLogin {
  private session?: Session
  private closedState?: { token: string; state: 'closed' | 'expired' | 'success'; key: string }

  constructor(public bot: WeixinClawbotBot) {}

  private get ctx() {
    return this.bot.ctx
  }

  private get basePath() {
    return '/wechat-clawbot/' + encodeURIComponent(this.bot.config.id)
  }

  private get locale() {
    const root = (this.bot as any).ctx?.root ?? (this.bot as any).ctx
    const locales = root?.config?.i18n?.locales as string[] | undefined
    return normalizeLocale(locales?.[0]) || 'zh-CN'
  }

  get avatarUrl() {
    return buildBase(this.ctx) + this.basePath + '/avatar?v=2'
  }

  private starting?: { controller: AbortController; promise: Promise<string> }

  async start(locale?: string): Promise<string> {
    const target = normalizeLocale(locale) || this.locale
    requireServerSelfUrl(this.ctx, target)
    if (this.session && !this.session.closed) {
      if (this.session.locale !== target) {
        this.session.locale = target
        this.session.flow.setLocale(target)
      }
      return buildBase(this.ctx) + this.basePath + '/login?token=' + this.session.token + '&lang=' + encodeURIComponent(target)
    }
    if (this.starting) return this.starting.promise
    const controller = new AbortController()
    const task = { controller, promise: Promise.resolve().then(() => this.startInternal(controller, target)) }
    this.starting = task
    try {
      return await task.promise
    } finally {
      // 旧任务结束不能清除之后创建的新任务。
      if (this.starting === task) this.starting = undefined
    }
  }

  private createFlow(locale: string) {
    return new LoginFlow(this.bot.api, this.bot.config, () => {
      return this.bot.store.state.credentials ? [this.bot.store.state.credentials.token] : []
    }, locale)
  }

  /** 完整取得二维码和临时资源后再提交，失败时不影响旧会话。 */
  private async createEntry(flow: LoginFlow, signal: AbortSignal): Promise<Entry> {
    await flow.begin(signal)
    signal.throwIfAborted()
    if (flow.imgUrl) return { url: flow.imgUrl }
    const temp = (this.ctx as any).server?.temp
    if (!temp) throw new Error(translate(flow.locale, 'wechat-clawbot.login.tempRequired'))
    if (!temp.selfUrl) throw new Error(translate(flow.locale, 'wechat-clawbot.login.tempSelfUrlRequired'))
    const png = await QRCode.toBuffer(flow.imgContent, { width: 320, margin: 2, errorCorrectionLevel: 'H' })
    signal.throwIfAborted()
    const entry: Entry = await temp.create(png)
    if (signal.aborted) {
      entry.dispose?.()
      signal.throwIfAborted()
    }
    return entry
  }

  private async startInternal(controller: AbortController, locale: string): Promise<string> {
    const initialLocale = normalizeLocale(locale) || this.locale
    this.closedState = undefined
    const token = randomBytes(32).toString('hex')
    const flow = this.createFlow(initialLocale)
    const entry = await this.createEntry(flow, controller.signal)
    const session: Session = {
      token, flow, entry, controller, closed: false, refreshCount: 0, locale: initialLocale,
    }
    const temp = (this.ctx as any).server?.temp
    const tempTtl = flow.imgUrl ? this.bot.config.loginTtl : (Number(temp?.config?.maxAge) || this.bot.config.loginTtl)
    session.timer = setTimeout(() => this.close(session, 'sessionExpired', 'expired'), Math.min(this.bot.config.loginTtl, tempTtl))
    session.timer.unref?.()
    this.session = session
    void this.poll(session)
    return buildBase(this.ctx) + this.basePath + '/login?token=' + token + '&lang=' + encodeURIComponent(initialLocale)
  }

  status(token: string, locale = this.locale) {
    const lang = normalizeLocale(locale) || this.locale
    const session = this.session
    if (!session || session.closed || session.token !== token) {
      if (this.closedState?.token === token) {
        const key = this.closedState.key
        const message = translate(lang, 'wechat-clawbot.login.' + key)
        return { state: this.closedState.state, message, needPin: false, qrUrl: '', expiresAt: 0, terminal: true, reason: key }
      }
      return { state: 'closed', message: translate(lang, 'wechat-clawbot.login.closedText'), needPin: false, qrUrl: '', expiresAt: 0, terminal: true, reason: 'closed' }
    }
    if (session.locale !== lang) {
      session.locale = lang
      session.flow.setLocale(lang)
    }
    return {
      state: session.flow.view.status,
      message: session.flow.view.message,
      needPin: session.flow.view.needPin,
      qrUrl: session.entry.url,
      expiresAt: session.flow.view.expiresAt,
      terminal: false,
    }
  }

  private wakePin(session: Session) {
    if (session.pinTimer) clearTimeout(session.pinTimer)
    session.pinTimer = undefined
    const resolve = session.pinResolve
    session.pinResolve = undefined
    resolve?.()
  }

  verify(token: string, code: string) {
    const session = this.session
    if (!session || session.closed || session.token !== token) throw new Error(translate(session?.locale || this.locale, 'wechat-clawbot.login.closed'))
    session.flow.verify(code)
    this.wakePin(session)
  }

  cancel(token: string) {
    const session = this.session
    if (!session || session.closed || session.token !== token) return
    this.close(session, 'cancelled')
  }

  async refresh(token: string) {
    const session = this.session
    if (!session || session.closed || session.token !== token) throw new Error(translate(session?.locale || this.locale, 'wechat-clawbot.login.closed'))
    this.wakePin(session)
    await this.replaceQr(session)
  }

  private async replaceQr(session: Session) {
    const flow = this.createFlow(session.locale)
    const entry = await this.createEntry(flow, session.controller.signal)
    // createEntry 会释放在关闭后才创建完成的临时资源。
    session.controller.signal.throwIfAborted()
    const oldFlow = session.flow
    const oldEntry = session.entry
    session.flow = flow
    session.entry = entry
    oldEntry.dispose?.()
    oldFlow.close()
  }

  dispose() {
    this.starting?.controller.abort()
    if (this.session) this.close(this.session, 'pluginStopped')
    this.closedState = undefined
  }

  private close(session: Session, key: string, state: 'closed' | 'expired' | 'success' = 'closed') {
    if (session.closed) return
    const message = translate(session.locale, 'wechat-clawbot.login.' + key)
    session.closed = true
    if (session.timer) clearTimeout(session.timer)
    session.controller.abort()
    session.entry.dispose?.()
    this.wakePin(session)
    session.flow.close()
    if (this.session === session) {
      this.session = undefined
      this.closedState = { token: session.token, state, key }
    }
    this.bot.logger.info('登录页会话已关闭：' + message)
  }

  private async poll(session: Session) {
    const signal = session.controller.signal
    let failures = 0
    let lastWarn = 0
    while (!session.closed && !signal.aborted) {
      try {
        const qrcode = session.flow.qrcode
        const status = await session.flow.poll(signal)
        signal.throwIfAborted()
        if (session.flow.qrcode !== qrcode) continue
        failures = 0
        lastWarn = 0
        session.flow.handleStatus(status)
        if (status.status === 'confirmed') {
          session.flow.view = { ...session.flow.view, status: 'applying', message: translate(session.locale, 'wechat-clawbot.login.applying'), needPin: false, messageKey: 'applying' }
          try {
            signal.throwIfAborted()
            const credentials = session.flow.credentials(status)
            await this.bot.worker.applyCredentials(credentials, true)
          } catch (error) {
            session.flow.view = { ...session.flow.view, status: 'error', message: translate(session.locale, 'wechat-clawbot.login.saveFailed'), messageKey: 'saveFailed' }
            throw error
          }
          this.close(session, 'loginSuccess', 'success')
          return
        }
        if (status.status === 'expired' || status.status === 'verify_code_blocked') {
          if (this.bot.config.autoRefreshQr && session.refreshCount < this.bot.config.qrRefreshLimit) {
            session.refreshCount++
            await this.replaceQr(session)
            continue
          }
          this.close(session, status.status === 'verify_code_blocked' ? 'blocked' : 'sessionExpired', status.status === 'expired' ? 'expired' : 'closed')
          return
        }
        if (status.status === 'need_verifycode' || status.status === 'confirmed_but_need_verifycode') {
          await new Promise<void>(resolve => {
            session.pinResolve = resolve
            session.pinTimer = setTimeout(() => {
              session.pinTimer = undefined
              session.pinResolve = undefined
              resolve()
            }, 30000)
          })
          continue
        }
        if (status.status === 'binded_redirect') {
          await this.bot.syncConfig()
          this.close(session, 'binded')
          return
        }
        await new Promise(resolve => setTimeout(resolve, 1000))
      } catch (error: any) {
        if (signal.aborted) return
        failures++
        const now = Date.now()
        // 连续失败时只保留首次与每 30 秒一条日志，避免刷屏
        if (!lastWarn || now - lastWarn >= 30000) {
          lastWarn = now
          const suffix = failures > 1 ? `（连续 ${failures} 次）` : ''
          this.bot.logger.warn('登录轮询失败' + suffix + '：' + (error?.message || error))
        }
        // 指数退避：2s → 4s → 8s → 16s → 30s
        const backoff = Math.min(30000, 1000 * 2 ** Math.min(failures, 5))
        await new Promise(resolve => setTimeout(resolve, backoff))
      }
    }
  }

  /** 依次读取显式 lang、语言偏好 Cookie、浏览器 Accept-Language，最后回落到插件配置 locale。 */
  private pickLocale(koa: any, persist = false) {
    const query = normalizeLocale(String(koa?.query?.lang || ''))
    if (query) {
      if (persist) {
        try {
          koa.cookies?.set?.('wechat-clawbot-locale', query, { path: '/', maxAge: 31536000, sameSite: 'lax' })
        } catch {}
      }
      return query
    }
    const cookie = normalizeLocale(koa?.cookies?.get?.('wechat-clawbot-locale'))
    if (cookie) return cookie
    const header = koa?.request?.header?.['accept-language'] || koa?.headers?.['accept-language']
    return localeFromAcceptLanguage(header) || this.locale
  }

  private badRequest(koa: any, message?: string) {
    koa.status = 400
    koa.type = 'application/json'
    koa.body = { ok: false, message: message || translate(this.pickLocale(koa), 'wechat-clawbot.login.submitFailed') }
  }

  register(ctx: any) {
    const server = (ctx as any).server
    if (!server) throw new Error(translate(this.locale, 'wechat-clawbot.login.serverRequired'))
    const dir = typeof __dirname !== 'undefined' ? __dirname : fileURLToPath(new URL('.', import.meta.url))
    let avatar: Buffer | undefined
    try {
      avatar = readFileSync(resolve(dir, '../assets/69c1710c329fc963.png'))
    } catch (error: any) {
      this.bot.logger.warn('读取默认头像失败：' + (error?.message || error))
    }
    server.get(this.basePath + '/login', async (koa: any) => {
      const token = String(koa.query.token || '')
      const closed = !this.session || this.session.closed || this.session.token !== token
      const locale = this.pickLocale(koa, true)
      if (!closed) {
        this.session!.locale = locale
        this.session!.flow.setLocale(locale)
      }
      koa.set('Cache-Control', 'no-store')
      koa.type = 'text/html; charset=utf-8'
      koa.body = pageHtml(token, closed, this.basePath, locale)
    })
    server.get(this.basePath + '/status', async (koa: any) => {
      koa.set('Cache-Control', 'no-store')
      koa.type = 'application/json'
      koa.body = this.status(String(koa.query.token || ''), this.pickLocale(koa))
    })
    server.get(this.basePath + '/avatar', async (koa: any) => {
      if (!avatar) { koa.status = 404; return }
      koa.set('Cache-Control', 'public, max-age=86400')
      koa.type = 'image/png'
      koa.body = avatar
    })
    server.post(this.basePath + '/verify', async (koa: any) => {
      const data = readTokenRequest(koa)
      if (!data || typeof data.body.code !== 'string') return this.badRequest(koa)
      try {
        this.verify(data.token, data.body.code)
      } catch (error: any) {
        return this.badRequest(koa, error?.message)
      }
      koa.body = { ok: true }
    })
    server.post(this.basePath + '/cancel', async (koa: any) => {
      const data = readTokenRequest(koa)
      if (!data) return this.badRequest(koa)
      this.cancel(data.token)
      koa.body = { ok: true }
    })
    server.post(this.basePath + '/refresh', async (koa: any) => {
      const data = readTokenRequest(koa)
      if (!data) return this.badRequest(koa)
      try {
        await this.refresh(data.token)
      } catch (error: any) {
        return this.badRequest(koa, error?.message)
      }
      koa.body = { ok: true }
    })
    this.joinShared(dir)
  }

  private joinShared(dir: string) {
    this.ctx.inject(['console'], (ctx: any) => {
      const console = ctx.console
      const registry = getRegistry(ctx)
      const id = this.bot.config.id
      registry.entries.set(id, this)
      const ownEvent = 'wechat-clawbot/login/' + encodeURIComponent(id)
      const ownListener: LoginListener = async data => ({ url: await this.start(data?.locale) })
      console.addListener(ownEvent, ownListener, { authority: 4 })
      if (!registry.entry) {
        registry.entry = console.addEntry({
          dev: resolve(dir, '../client/index.ts'),
          prod: resolve(dir, '../dist'),
        })
      }
      if (!registry.legacyListener) {
        const legacyListener: LoginListener = async data => {
          const target = data?.id ? registry.entries.get(data.id) : [...registry.entries.values()][0]
          if (!target) throw new Error(translate(data?.locale || this.locale, 'wechat-clawbot.login.noInstance'))
          return { url: await target.start(data?.locale) }
        }
        registry.legacyListener = legacyListener
        console.addListener('wechat-clawbot/login', legacyListener, { authority: 4 })
      }
      ctx.on('dispose', () => {
        if (registry.entries.get(id) === this) registry.entries.delete(id)
        // 旧实例的延迟销毁不能移除同名新实例的监听器。
        if (console.listeners[ownEvent]?.callback === ownListener) delete console.listeners[ownEvent]
        if (registry.entries.size) return
        registry.entry?.dispose?.()
        registry.entry = undefined
        if (console.listeners['wechat-clawbot/login']?.callback === registry.legacyListener) {
          delete console.listeners['wechat-clawbot/login']
        }
        registry.legacyListener = undefined
        registries.delete(consoleRegistryKey(console))
      })
    })
  }
}