import { API_URL, WeixinApi, ApiError, weixinUrl } from './api'
import type { Config } from './config'
import { normalizeLocale, translate } from './i18n'
import type { QRStatusResponse } from './types'

export interface LoginView {
  status: string
  message: string
  needPin: boolean
  expiresAt: number
  /** 当前消息对应的字典键，切换语言时用于即时重译。 */
  messageKey?: string
  messageParams?: any[]
}

export class LoginFlow {
  qrcode = ''
  imgContent = ''
  imgUrl = ''
  baseUrl = API_URL
  private code?: string
  view!: LoginView
  public locale: string

  constructor(public api: WeixinApi, public config: Config, private getTokens: () => string[], locale = 'zh-CN') {
    this.locale = normalizeLocale(locale) || 'zh-CN'
    this.view = { status: 'idle', message: this.t('idle'), needPin: false, expiresAt: 0, messageKey: 'idle' }
  }

  private t(key: string, params?: any[]) {
    return translate(this.locale, 'wechat-clawbot.login.' + key, params)
  }

  /** 页面语言切换时同步登录流程的动态状态文案。 */
  setLocale(locale: string) {
    const next = normalizeLocale(locale) || 'zh-CN'
    if (next === this.locale) return
    this.locale = next
    const key = this.view?.messageKey
    if (key) {
      this.view = { ...this.view, message: this.t(key, this.view.messageParams) }
    }
  }

  async begin(signal?: AbortSignal) {
    this.code = undefined
    this.qrcode = ''
    this.imgContent = ''
    this.imgUrl = ''
    this.view = { status: 'loading', message: this.t('loading'), needPin: false, expiresAt: 0, messageKey: 'loading' }
    const qr = await this.api.getQRCode(this.getTokens(), signal)
    if (!qr.qrcode || !qr.qrcode_img_content) throw new ApiError('INVALID_QR', 'qrFailed', this.locale)
    this.qrcode = qr.qrcode
    const content = qr.qrcode_img_content
    const isImageUrl = /^data:image\//i.test(content)
      || /^https?:\/\/[^\s]+\.(?:png|jpe?g|gif|webp)(?:[?#]|$)/i.test(content)
    if (isImageUrl) {
      this.imgUrl = content
      this.imgContent = ''
    } else {
      this.imgContent = content
      this.imgUrl = ''
    }
    this.baseUrl = API_URL
    this.view = {
      status: 'wait',
      message: this.t('pageHint'),
      needPin: false,
      expiresAt: Date.now() + 5 * 60 * 1000,
      messageKey: 'pageHint',
    }
    return this
  }

  verify(code: string) {
    if (!/^[a-zA-Z0-9]{1,32}$/.test(code.trim())) throw new Error(this.t('verifyRequired'))
    this.code = code.trim()
  }

  async poll(signal?: AbortSignal): Promise<QRStatusResponse> {
    if (!this.qrcode) throw new ApiError('NO_QRCODE', 'loginFailed', this.locale)
    const code = this.code
    this.code = undefined
    const status = await this.api.getQRStatus(this.qrcode, this.baseUrl, signal, code, this.config.skRouteTag)
    return status
  }

  handleStatus(status: QRStatusResponse) {
    if (status.status === 'scaned_but_redirect') {
      if (!status.redirect_host) throw new ApiError('MISSING_REDIRECT', 'loginFailed', this.locale)
      const host = String(status.redirect_host).trim()
      this.baseUrl = weixinUrl(host.includes('://') ? host : 'https://' + host, this.locale)
    }
    if (status.status === 'need_verifycode' || status.status === 'confirmed_but_need_verifycode') {
      this.view = { ...this.view, status: 'need_pin', message: this.t('needPin'), needPin: true, messageKey: 'needPin' }
      return
    }
    if (status.status === 'scaned' || status.status === 'scaned_but_redirect') {
      this.view = { ...this.view, status: 'scaned', message: this.t('scaned'), needPin: false, messageKey: 'scaned' }
      return
    }
    if (status.status === 'wait') {
      this.view = { ...this.view, status: 'wait', message: this.t('wait'), needPin: false, messageKey: 'wait' }
      return
    }
    if (status.status === 'confirmed') {
      this.view = { ...this.view, status: 'confirmed', message: this.t('confirmed'), needPin: false, messageKey: 'confirmed' }
      return
    }
    if (status.status === 'expired' || status.status === 'verify_code_blocked') {
      this.view = { ...this.view, status: status.status, message: status.status === 'expired' ? this.t('expired') : this.t('blocked'), needPin: false, messageKey: status.status === 'expired' ? 'expired' : 'blocked' }
      return
    }
    if (status.status === 'binded_redirect') {
      this.view = { ...this.view, status: 'binded_redirect', message: this.t('binded'), needPin: false, messageKey: 'binded' }
      return
    }
    this.view = { ...this.view, status: status.status || 'unknown', message: this.t('unknown', [status.status || 'unknown']), needPin: false, messageKey: 'unknown', messageParams: [status.status || 'unknown'] }
  }

  credentials(status: QRStatusResponse) {
    if (!status.bot_token || !status.ilink_bot_id) throw new ApiError('MISSING_CREDENTIALS', 'loginFailed', this.locale)
    return {
      token: status.bot_token,
      accountId: status.ilink_bot_id,
      baseUrl: weixinUrl(status.baseurl || this.baseUrl, this.locale),
      userId: status.ilink_user_id,
    }
  }

  close() {
    this.qrcode = ''
    this.imgContent = ''
    this.imgUrl = ''
    this.code = undefined
    this.view = { status: 'closed', message: this.t('closed'), needPin: false, expiresAt: 0, messageKey: 'closed' }
  }
}