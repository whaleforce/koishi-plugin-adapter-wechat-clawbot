import { Adapter, Universal } from 'koishi'
import { ApiError, delay, safeError } from './api'
import { translate } from './i18n'
import { decodeMessage, messageKey } from './message'
import type { Credentials } from './types'
import type { WeixinClawbotBot } from './bot'

export class WeixinClawbotAdapter extends Adapter<any, WeixinClawbotBot> {
  static reusable = true
  generation = 0
  private controller?: AbortController
  private task: Promise<void> = Promise.resolve()
  private operations: Promise<unknown> = Promise.resolve()
  private initialized?: Promise<void>

  constructor(ctx: any, public bot: WeixinClawbotBot) {
    super(ctx)
    bot.adapter = this
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const result = this.operations.then(action, action)
    this.operations = result.catch(() => {})
    return result
  }

  private init() {
    return this.initialized ||= (async () => {
      await this.bot.store.load()
      const credentials = this.bot.restoreIdentity()
      if (credentials) {
        if (this.bot.store.state.accountId !== credentials.accountId) {
          await this.bot.store.reset(credentials.accountId, credentials)
        } else if (this.bot.identitySource === 'config') {
          this.bot.store.setCredentials(credentials)
        }
      }
      await this.bot.syncConfig()
      await this.bot.media.cleanup()
    })().catch(error => {
      this.initialized = undefined
      throw error
    })
  }

  private async stopWorker() {
    this.bot.media.stopCleanup()
    this.generation++
    this.controller?.abort()
    await this.task
    this.controller = undefined
    await this.bot.store.flush()
  }

  async connect() {
    return this.serial(async () => {
      await this.init()
      await this.stopWorker()
      if (!this.bot.api.credentials) {
        this.bot.status = Universal.Status.OFFLINE
        this.bot.logger.info('未配置凭证，请到插件配置页点击“扫码登录”')
        return
      }
      this.resume()
    })
  }

  async disconnect() {
    this.controller?.abort()
    return this.serial(async () => {
      await this.bot.api.notify('stop').catch(() => {})
      await this.stopWorker()
    })
  }

  resume() {
    if (this.controller && !this.controller.signal.aborted) return
    const controller = new AbortController()
    this.controller = controller
    this.bot.status = Universal.Status.CONNECT
    this.bot.media.startCleanup()
    this.task = this.poll(controller.signal).catch(error => {
      if (controller.signal.aborted) return
      this.bot.offline(new Error(safeError(error)))
      this.bot.logger.warn(safeError(error))
    })
  }

  async applyCredentials(credentials: Credentials, persist: boolean) {
    await this.serial(async () => {
      await this.init()
      await this.stopWorker()
      const ok = await this.bot.writeCredentials(credentials, persist)
      if (persist && !ok && this.bot.config.persistToConfig) this.bot.logger.warn('凭证已保存在 state.json，koishi.yml 写入失败')
      this.bot.restoreIdentity()
      await this.bot.store.reset(credentials.accountId, credentials)
      this.resume()
    })
  }

  sendSignal() {
    if (!this.controller || this.controller.signal.aborted || this.bot.status !== Universal.Status.ONLINE) {
      const locale = (this.bot.ctx as any).root?.config?.i18n?.locales?.[0]
      throw new Error(translate(locale, 'wechat-clawbot.error.notConnected'))
    }
    return this.controller.signal
  }

  private async poll(signal: AbortSignal) {
    let timeout = this.bot.config.pollTimeout
    let failures = 0
    let lastWarn = 0
    await this.bot.api.notify('start', signal).catch(() => {})
    while (!signal.aborted) {
      try {
        const response = await this.bot.api.getUpdates(
          this.bot.store.state.cursor, timeout + 5000, signal,
          this.bot.config.channelVersion, this.bot.config.botAgent, this.bot.config.skRouteTag,
        )
        signal.throwIfAborted()
        this.bot.online()
        failures = 0
        lastWarn = 0
        if (Number.isFinite(response.longpolling_timeout_ms) && response.longpolling_timeout_ms! > 0) {
          timeout = Math.min(120000, response.longpolling_timeout_ms!)
        }
        for (const raw of response.msgs || []) {
          signal.throwIfAborted()
          if (!raw || typeof raw !== 'object') continue
          const key = messageKey(raw)
          if (this.bot.store.hasSeen(key)) continue
          try {
            const session = await decodeMessage(this.bot, raw, signal)
            signal.throwIfAborted()
            if (!session) continue
            if (raw.from_user_id) this.bot.store.context(raw.from_user_id, raw.context_token)
            this.bot.dispatch(session)
            this.bot.store.remember(key)
          } catch (error) {
            signal.throwIfAborted()
            // 单条坏消息不能阻塞整个轮询和后续消息。
            this.bot.logger.warn('消息处理失败：' + safeError(error))
            this.bot.store.remember(key)
          }
        }
        if (typeof response.get_updates_buf === 'string') this.bot.store.setCursor(response.get_updates_buf)
        await delay(100, signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ApiError && error.code === 'ETIMEDOUT') {
          await delay(100, signal)
          continue
        }
        failures++
        const expired = error instanceof ApiError && error.code === -14
        this.bot.status = Universal.Status.RECONNECT
        // 连续失败时只保留首次与每 30 秒一条日志，避免刷屏
        const now = Date.now()
        if (!lastWarn || now - lastWarn >= 30000) {
          lastWarn = now
          const suffix = failures > 1 ? `（连续 ${failures} 次）` : ''
          this.bot.logger.warn('轮询失败' + suffix + '：' + safeError(error))
        }
        await delay(expired ? 3600000 : Math.min(60000, 1000 * 2 ** Math.min(failures, 6)), signal)
      }
    }
  }
}
