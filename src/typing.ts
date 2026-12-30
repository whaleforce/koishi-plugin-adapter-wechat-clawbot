import type { WeixinClawbotBot } from './bot'
import { safeError } from './api'

interface Ticket {
  ticket: string
  expires: number
}

/**
 * iLink 输入状态：
 * - getConfig 获取 typing_ticket
 * - sendTyping(status=1) 开始输入
 * - sendTyping(status=2) 取消输入（回复完成或超时）
 *
 * Koishi/Satori 没有统一的 typing 接口，这个管理器由适配器自己驱动。
 */
export class TypingManager {
  private tickets = new Map<string, Ticket>()
  private timers = new Map<string, NodeJS.Timeout>()
  private versions = new Map<string, number>()
  private active = new Set<string>()
  private disposed = false

  constructor(private bot: WeixinClawbotBot) {}

  private bump(userId: string) {
    const version = (this.versions.get(userId) || 0) + 1
    this.versions.set(userId, version)
    return version
  }

  private clearTimer(userId: string) {
    const timer = this.timers.get(userId)
    if (timer) clearTimeout(timer)
    this.timers.delete(userId)
  }

  private log(message: string, error: unknown) {
    this.bot.logger.debug?.(message + '：' + safeError(error))
  }

  private async getTicket(userId: string, contextToken?: string) {
    const cached = this.tickets.get(userId)
    if (cached && cached.expires > Date.now()) return cached.ticket
    const config = this.bot.config
    try {
      const result = await this.bot.api.getConfig(
        userId, contextToken || this.bot.store.context(userId), undefined,
        config.channelVersion, config.botAgent, config.skRouteTag,
      )
      if (!result.typing_ticket) return
      this.tickets.set(userId, { ticket: result.typing_ticket, expires: Date.now() + 5 * 60 * 1000 })
      return result.typing_ticket
    } catch (error) {
      this.tickets.delete(userId)
      this.log('获取 typing_ticket 失败', error)
      return
    }
  }

  private async setTyping(userId: string, status: 1 | 2) {
    const config = this.bot.config
    const ticket = await this.getTicket(userId)
    if (!ticket) return
    try {
      await this.bot.api.sendTyping(
        userId, ticket, status, undefined,
        config.channelVersion, config.botAgent, config.skRouteTag,
      )
    } catch (error) {
      this.tickets.delete(userId)
      this.log(status === 1 ? '上报输入状态失败' : '取消输入状态失败', error)
    }
  }

  /** 收到用户消息：上报“正在输入”，并启动 5 秒无回复定时器。 */
  async received(userId: string, contextToken?: string) {
    if (!this.bot.config.typingIndicator || this.disposed) return
    const version = this.bump(userId)
    this.clearTimer(userId)
    this.active.add(userId)
    try {
      const config = this.bot.config
      const ticket = await this.getTicket(userId, contextToken)
      if (!ticket) {
        if (this.versions.get(userId) === version) this.active.delete(userId)
        return
      }
      if (this.disposed || this.versions.get(userId) !== version || !this.active.has(userId)) return
      await this.bot.api.sendTyping(
        userId, ticket, 1, undefined,
        config.channelVersion, config.botAgent, config.skRouteTag,
      )
      if (this.disposed || this.versions.get(userId) !== version || !this.active.has(userId)) {
        if (!this.active.has(userId)) await this.setTyping(userId, 2)
        return
      }
      const timer = setTimeout(() => { void this.stop(userId) }, this.bot.config.typingTimeout || 5000)
      timer.unref?.()
      this.timers.set(userId, timer)
    } catch (error) {
      if (this.versions.get(userId) === version) this.active.delete(userId)
      this.tickets.delete(userId)
      this.log('上报输入状态失败', error)
    }
  }

  /** 发送回复：立即取消输入状态，避免“还在输入”的错觉。 */
  async reply(userId: string) {
    if (!this.bot.config.typingIndicator || this.disposed) return
    this.bump(userId)
    this.clearTimer(userId)
    if (!this.active.delete(userId)) return
    await this.setTyping(userId, 2)
  }

  private async stop(userId: string) {
    if (this.disposed) return
    this.bump(userId)
    this.clearTimer(userId)
    if (!this.active.delete(userId)) return
    await this.setTyping(userId, 2)
  }

  suspend() {
    for (const userId of [...this.versions.keys()]) this.bump(userId)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.active.clear()
  }

  dispose() {
    this.disposed = true
    this.suspend()
    this.tickets.clear()
  }
}
