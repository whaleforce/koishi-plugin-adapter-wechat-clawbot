import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Credentials } from './types'
import type { Config } from './config'
import { translate } from './i18n'

export interface CredentialAuthority {
  source: 'login'
  previousConfigHash?: string
}

export interface State {
  version: 1
  accountId: string
  cursor: string
  contexts: Record<string, string>
  seen: string[]
  credentials?: Credentials
  credentialAuthority?: CredentialAuthority
}

function isRecord(value: any): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validCredentials(value: any): value is Credentials {
  return isRecord(value) && typeof value.token === 'string' && !!value.token
    && typeof value.accountId === 'string' && !!value.accountId
    && typeof value.baseUrl === 'string' && !!value.baseUrl
    && (value.userId === undefined || typeof value.userId === 'string')
}

function validAuthority(value: any): value is CredentialAuthority {
  return isRecord(value) && value.source === 'login'
    && (value.previousConfigHash === undefined || /^[a-f\d]{64}$/i.test(value.previousConfigHash))
}

export class StateError extends Error {}

export class StateStore {
  state: State = { version: 1, accountId: '', cursor: '', contexts: {}, seen: [] }
  readonly directory: string
  private timer?: NodeJS.Timeout
  private dirty = false
  private writes: Promise<void> = Promise.resolve()

  constructor(baseDir: string, public config: Config, private logger: any, public locale = 'zh-CN') {
    const dir = config.stateDir || join(baseDir, 'data', 'adapter-wechat-clawbot', config.id)
    this.directory = dir
  }

  private get file() {
    return join(this.directory, 'state.json')
  }

  async load() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    try {
      const raw = await readFile(this.file, 'utf8')
      const value = JSON.parse(raw) as State
      if (!isRecord(value)
        || value.version !== 1 || typeof value.accountId !== 'string' || typeof value.cursor !== 'string'
        || !isRecord(value.contexts) || Object.values(value.contexts).some(v => typeof v !== 'string')
        || !Array.isArray(value.seen) || !value.seen.every(v => typeof v === 'string')
        || (value.credentials !== undefined && !validCredentials(value.credentials))
        || (value.credentialAuthority !== undefined && !validAuthority(value.credentialAuthority))) {
        throw new StateError(translate(this.locale, 'wechat-clawbot.error.stateInvalid'))
      }
      this.state = value
    } catch (error: any) {
      if (error?.code === 'ENOENT') return
      if (!(error instanceof StateError) && !(error instanceof SyntaxError)) throw error
      if (this.config.resetStateOnCorrupt) {
        const backup = join(this.directory, 'state.corrupt-' + Date.now() + '.json')
        await rename(this.file, backup).catch(() => {})
        this.logger.warn('state.json 损坏，已备份到 ' + backup + '，将重建')
        this.state = { version: 1, accountId: '', cursor: '', contexts: {}, seen: [] }
        return
      }
      throw new StateError(translate(this.locale, 'wechat-clawbot.error.stateReadFailed'))
    }
  }

  changed() {
    this.dirty = true
    this.timer ||= setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(error => this.logger.warn(error))
    }, 1000)
  }

  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    this.writes = this.writes.catch(() => {}).then(async () => {
      if (!this.dirty) return
      this.dirty = false
      const temp = join(this.directory, 'state-' + randomUUID() + '.tmp')
      try {
        await writeFile(temp, JSON.stringify(this.state), { mode: 0o600 })
        await rename(temp, this.file)
      } catch (error) {
        this.dirty = true
        throw error
      } finally {
        await rm(temp, { force: true })
      }
    })
    return this.writes
  }

  async reset(accountId: string, credentials?: Credentials) {
    const previous = this.state
    const preserveAuthority = credentials && previous.credentials
      && previous.credentials.token === credentials.token
      && previous.credentials.accountId === credentials.accountId
      ? previous.credentialAuthority
      : undefined
    this.state = { version: 1, accountId, cursor: '', contexts: {}, seen: [], credentials, credentialAuthority: preserveAuthority }
    this.changed()
    await this.flush()
  }

  setCredentials(credentials?: Credentials, credentialAuthority?: CredentialAuthority) {
    this.state.credentials = credentials
    if (credentials) this.state.accountId = credentials.accountId
    this.state.credentialAuthority = credentialAuthority
    this.changed()
  }

  markCredentialFallback(previousConfigHash?: string) {
    if (!this.state.credentials) return
    this.state.credentialAuthority = { source: 'login', previousConfigHash }
    this.changed()
  }

  setCursor(cursor: string) {
    if (cursor === this.state.cursor) return
    this.state.cursor = cursor
    this.changed()
  }

  context(userId: string, token?: string) {
    const key = 'user:' + userId
    if (token !== undefined) {
      delete this.state.contexts[key]
      this.state.contexts[key] = token
      const keys = Object.keys(this.state.contexts)
      if (keys.length > 1000) delete this.state.contexts[keys[0]]
      this.changed()
    }
    return this.state.contexts[key]
  }

  remember(key: string) {
    if (this.state.seen.includes(key)) return false
    this.state.seen.push(key)
    if (this.state.seen.length > this.config.maxSeen) this.state.seen.splice(0, this.state.seen.length - this.config.maxSeen)
    this.changed()
    return true
  }

  hasSeen(key: string) {
    return this.state.seen.includes(key)
  }
}
