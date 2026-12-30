import { createHash } from 'node:crypto'
import { Bot, Universal } from 'koishi'
import { WeixinApi, weixinUrl } from './api'
import { Config } from './config'
import { StateStore } from './store'
import { MediaStore } from './media'
import { WeixinClawbotAdapter } from './adapter'
import { registerLocales, translate } from './i18n'
import { WeixinMessageEncoder } from './message'
import { WebLogin } from './web'
import { TypingManager } from './typing'
import type { Credentials } from './types'

function errorText(ctx: any, key: string) {
  const locale = ctx?.root?.config?.i18n?.locales?.[0]
  return translate(locale, 'wechat-clawbot.error.' + key)
}

function configCredentialHash(credentials: Credentials) {
  const fields = [credentials.token, credentials.accountId, credentials.baseUrl, credentials.userId || '']
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export class WeixinClawbotBot extends Bot<any, Config> {
  static inject = ['http', 'database', 'server', 'server.temp', 'auth']
  static Config = Config
  static MessageEncoder = WeixinMessageEncoder as any
  static usage = '连接微信 ClawBot 私聊。配置页点击“扫码登录”打开登录页；仅支持私聊。'

  api: WeixinApi
  store: StateStore
  media: MediaStore
  worker: WeixinClawbotAdapter
  web: WebLogin
  typing: TypingManager
  replyContexts = new WeakMap<object, { userId: string; token?: string; generation: number }>()
  private disposed = false
  identitySource: 'config' | 'state' | 'none' = 'none'

  private get locale() {
    const root = (this.ctx as any)?.root ?? this.ctx
    return root?.config?.i18n?.locales?.[0]
  }

  constructor(ctx: any, config: Config) {
    const duplicate = ctx.bots.find((bot: any) => bot.platform === 'wechat-clawbot' && (
      bot.config.id === config.id
      || (!!config.accountId && bot.config.accountId === config.accountId)
      || (!!config.token && bot.config.token === config.token)
    ))
    if (duplicate) {
      throw new Error(errorText(ctx, 'duplicateInstance'))
    }
    super(ctx, config, 'wechat-clawbot')
    registerLocales(ctx)
    ctx.on('ready', () => {
      const autoAuthorize = (ctx.root as any)?.config?.autoAuthorize
      if (!this.config.autoRegisterUsers && !autoAuthorize) {
        this.logger.warn('autoAuthorize=0 且 autoRegisterUsers=false：bind/权限设置可能不可用')
      }
    })
    this.selfId = config.accountId || 'pending-' + config.id
    this.user = { id: this.selfId, name: config.name }
    const locale = (ctx.root as any)?.config?.i18n?.locales?.[0]
    this.api = new WeixinApi(ctx.http, config.apiTimeout, config.channelVersion.split('/')[0], locale)
    this.store = new StateStore(ctx.baseDir, config, this.logger, locale)
    this.media = new MediaStore(this, config)
    this.worker = new WeixinClawbotAdapter(ctx, this)
    this.typing = new TypingManager(this)
    this.web = new WebLogin(this)
    this.web.register(ctx)
    this.user = { ...this.user, avatar: this.web.avatarUrl }
  }

  private getConfiguredCredentials(): Credentials | undefined {
    return this.config.token && this.config.accountId ? {
      token: this.config.token,
      accountId: this.config.accountId,
      baseUrl: this.config.baseUrl,
      userId: this.config.userId,
    } : undefined
  }

  /** 把缺失的凭证与 debug 配置补写进 koishi.yml 中对应的配置节点。 */
  private fillConfigNode(node: any) {
    let changed = false
    const credentials = this.store.state.credentials
    if (credentials) {
      for (const key of ['token', 'accountId', 'baseUrl', 'userId'] as const) {
        const value = credentials[key]
        // 只补空值，绝不覆盖用户在配置页填写的凭证
        if (value && !node[key]) {
          node[key] = value
          changed = true
        }
      }
    }
    const debug = (this.config.debug || {}) as any
    // 仅在配置里已经有 debug 段时补齐缺失键，不再自动创建 debug 占位。
    if (node.debug && typeof node.debug === 'object' && !Array.isArray(node.debug)) {
      for (const key of Object.keys(debug)) {
        if (!(key in node.debug)) {
          node.debug[key] = debug[key]
          changed = true
        }
      }
    }
    return changed
  }

  /** 启动时把 state.json 中的凭证和生效的 debug 配置同步到 koishi.yml。 */
  async syncConfig() {
    try {
      if (!this.config.persistToConfig) return false
      const ctx: any = this.ctx
      const loader: any = ctx.loader || ctx.get?.('loader') || ctx.root?.loader
      if (!loader?.writable) return false
      const node = findPluginConfig(loader.config?.plugins, this.config.id)
      if (!node) return false
      if (!this.fillConfigNode(node)) return false
      await loader.writeConfig(true)
      this.logger.info('[debug] 已同步凭证/debug 配置到 koishi.yml（' + this.config.id + '）')
      return true
    } catch (error: any) {
      this.logger.warn('同步配置失败：' + (error?.message || error))
      return false
    }
  }

  restoreIdentity() {
    const configured = this.getConfiguredCredentials()
    const stored = this.store.state.credentials
    const authority = this.store.state.credentialAuthority
    const preferStored = !!stored && (!this.config.persistToConfig || (authority?.source === 'login' && (
      !configured || (!!authority.previousConfigHash && authority.previousConfigHash === configCredentialHash(configured))
    )))
    const candidates: Array<['config' | 'state', Credentials | undefined]> = preferStored
      ? [['state', stored], ['config', configured]]
      : [['config', configured], ['state', stored]]
    const normalize = (value?: Credentials) => {
      if (!value) return undefined
      try { return { ...value, baseUrl: weixinUrl(value.baseUrl, this.locale) } }
      catch (error: any) {
        this.logger.warn('无效的 baseUrl，忽略凭证：' + error.message)
        return undefined
      }
    }
    let credentials: Credentials | undefined
    this.identitySource = 'none'
    for (const [source, value] of candidates) {
      credentials = normalize(value)
      if (credentials) {
        this.identitySource = source
        break
      }
    }
    this.api.credentials = credentials
    if (credentials) {
      this.selfId = credentials.accountId
      this.user = { id: credentials.accountId, name: this.config.name, avatar: this.web.avatarUrl }
    }
    return credentials
  }

  async writeCredentials(credentials: Credentials, persist = this.config.persistToConfig) {
    const normalized = { ...credentials, baseUrl: weixinUrl(credentials.baseUrl, this.locale) }
    const previousConfig = this.getConfiguredCredentials()
    const previousConfigHash = previousConfig ? configCredentialHash(previousConfig) : undefined
    const conflict = (this.ctx as any).bots?.find((bot: any) => bot !== this
      && bot.platform === 'wechat-clawbot'
      && (bot.selfId === normalized.accountId
        || bot.config.accountId === normalized.accountId
        || bot.config.token === normalized.token))
    if (conflict) throw new Error(errorText(this.ctx, 'duplicateAccount'))
    this.config.token = normalized.token
    this.config.accountId = normalized.accountId
    this.config.baseUrl = normalized.baseUrl
    this.config.userId = normalized.userId || ''
    this.api.credentials = normalized
    this.store.setCredentials(normalized)
    if (!persist) {
      this.store.markCredentialFallback(previousConfigHash)
      return false
    }
    try {
      const loader: any = this.ctx.get('loader')
      if (!loader || !loader.writable) throw new Error(errorText(this.ctx, 'configNotWritable'))
      const node = findPluginConfig(loader.config?.plugins, this.config.id)
      if (!node) throw new Error(errorText(this.ctx, 'configNodeMissing'))
      node.token = normalized.token
      node.accountId = normalized.accountId
      node.baseUrl = normalized.baseUrl
      node.userId = normalized.userId || ''
      this.fillConfigNode(node)
      await loader.writeConfig(true)
      return true
    } catch (error: any) {
      this.store.markCredentialFallback(previousConfigHash)
      this.logger.warn('koishi.yml 写入失败，已保留 state.json 备用：' + (error?.message || error))
      return false
    }
  }

  async createDirectChannel(userId: string) {
    return { id: 'private:' + userId, type: Universal.Channel.Type.DIRECT }
  }

  async getChannel(id: string) {
    if (!id.startsWith('private:')) throw new Error(errorText(this.ctx, 'privateOnly'))
    return { id, type: Universal.Channel.Type.DIRECT }
  }

  async stop() {
    this.typing.suspend()
    this.web.dispose()
    if (this.isActive) return super.stop()
    await this.worker.disconnect()
  }

  dispose() {
    if (this.disposed) return Promise.resolve()
    this.disposed = true
    this.typing.dispose()
    // Bot.dispose() 会调用下面的 stop()，登录会话只在这里关闭一次。
    return super.dispose()
  }
}

export function findPluginConfig(value: any, id: string): any {
  if (!value || typeof value !== 'object') return
  for (const key of Object.keys(value)) {
    if (key.startsWith('$')) continue
    const entry = value[key]
    const name = key.replace(/^~/, '').split(':')[0]
    if (name === 'adapter-wechat-clawbot' || name === 'koishi-plugin-adapter-wechat-clawbot') {
      if (entry && typeof entry === 'object' && (!id || entry.id === id || !entry.id)) return entry
    }
    const found = findPluginConfig(entry, id)
    if (found) return found
  }
}
