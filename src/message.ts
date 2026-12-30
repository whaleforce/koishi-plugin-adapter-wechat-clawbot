import { basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { h, MessageEncoder, Universal } from 'koishi'
import { itemKind } from './types'
import type { IncomingMessage, MessageItem } from './types'
import type { WeixinClawbotBot } from './bot'
import { translate } from './i18n'

function sessionLocale(session?: any) {
  const sessionLocales = Array.isArray(session?.locales) ? session.locales : []
  const userLocales = Array.isArray(session?.user?.locales) ? session.user.locales : []
  return sessionLocales[0] || userLocales[0] || undefined
}

function i18n(bot: WeixinClawbotBot, key: string, params?: any[], session?: any) {
  const locale = sessionLocale(session) || (bot.ctx as any).root?.config?.i18n?.locales?.[0]
  return translate(locale, 'wechat-clawbot.' + key, params)
}

export const PRIVATE_PREFIX = 'private:'

function safeFileName(value?: string) {
  if (!value) return
  const base = basename(String(value)).replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return base && base !== '.' && base !== '..' ? base.slice(0, 120) : undefined
}

function mediaPath(element: any): string | undefined {
  if (!element) return
  const src = element.attrs?.src
  if (typeof src === 'string' && src.startsWith('file:')) return fileURLToPath(src)
  for (const child of element.children || []) {
    const found = mediaPath(child)
    if (found) return found
  }
}

export function messageKey(raw: IncomingMessage) {
  const id = raw.message_id ?? raw.client_id ?? raw.seq
  if (id !== undefined && id !== null && id !== '') return String(raw.from_user_id) + ':' + String(id)
  const stable = {
    from_user_id: raw.from_user_id,
    create_time_ms: raw.create_time_ms,
    item_list: (raw.item_list || []).map(item => ({
      type: item.type,
      text: item.text_item?.text,
      msg_id: item.msg_id,
      file_name: item.file_item?.file_name,
    })),
  }
  return String(raw.from_user_id) + ':' + createHash('sha256').update(JSON.stringify(stable)).digest('hex')
}

async function ensureUser(bot: WeixinClawbotBot, session: any) {
  if (!bot.config.autoRegisterUsers || !bot.ctx.database || !session.userId) return
  try {
    const pid = String(session.userId)
    const existing = await bot.ctx.database.getUser(session.platform, pid, ['id'])
    if (existing) return
    const global = await session.resolve((bot.ctx.root as any).config.autoAuthorize)
    const authority = global || bot.config.defaultAuthority
    await bot.ctx.database.createUser(session.platform, pid, {
      name: session.username || pid,
      authority,
      locales: session.locales,
    })
  } catch (error: any) {
    bot.logger.warn('注册用户失败：' + (error?.message || error))
  }
}

export async function decodeMessage(bot: WeixinClawbotBot, raw: IncomingMessage, signal: AbortSignal) {
  if (!raw.from_user_id || raw.group_id || raw.message_type !== 1 || raw.message_state === 1) return
  const userId = String(raw.from_user_id)
  const session = bot.session({
    type: 'message',
    timestamp: raw.create_time_ms || Date.now(),
    user: { id: userId, name: userId },
    channel: { id: PRIVATE_PREFIX + userId, type: Universal.Channel.Type.DIRECT },
    message: { id: String(raw.message_id ?? raw.client_id ?? messageKey(raw)) },
  })
  session.isDirect = true
  void bot.typing.received(userId, raw.context_token)
  const rawTypes = (raw.item_list || []).map(itemKind).filter(Boolean)
  const unknownTypes = rawTypes.filter(type => type! > 5)
  if (bot.config.debug.enabled && bot.config.debug.specialItems && unknownTypes.length) {
    bot.logger.info('[debug] 特殊消息类型：' + unknownTypes.join(','))
    for (const item of raw.item_list || []) {
      if (itemKind(item) > 5) bot.logger.info('[debug] 特殊消息 item=' + JSON.stringify(item).slice(0, 1500))
    }
  }
  if (bot.config.debug.enabled && bot.config.debug.quote && (raw.item_list || []).some(item => item.ref_msg)) bot.logger.info('[debug] 收到引用消息')
  const elements: any[] = []
  const voiceTexts: string[] = []
  const echoes: { type: number; path: string; name?: string }[] = []
  for (const item of raw.item_list || []) {
    const kind = itemKind(item)
    if (kind === 3 && bot.config.voiceTranscription && item.voice_item?.text) {
      voiceTexts.push(item.voice_item.text)
      if (bot.config.debug.enabled && bot.config.debug.voiceText) bot.logger.info('[debug] 语音转写长度：' + item.voice_item.text.length)
    }
    if (kind === 1 && item.text_item?.text) {
      if (bot.config.debug.enabled && bot.config.debug.inboundText) bot.logger.info('[debug] 文本长度：' + item.text_item.text.length + '，内容：' + item.text_item.text.slice(0, 200))
      elements.push(h.text(item.text_item.text))
    } else if ([2, 3, 4, 5].includes(kind)) {
      const auto = kind === 4 ? bot.config.autoDownloadFile : bot.config.autoDownloadMedia
      const hasVoiceTranscription = kind === 3 && bot.config.voiceTranscription && !!item.voice_item?.text
      if (!auto && !hasVoiceTranscription) {
        const label = i18n(bot, 'media.' + (kind === 2 ? 'image' : kind === 3 ? 'voice' : kind === 4 ? 'file' : 'video'), undefined, session)
        if (bot.config.debug.enabled && bot.config.debug.media) bot.logger.info('[debug] 自动下载关闭，跳过媒体 type=' + kind + ' label=' + label)
        elements.push(h.text('[' + label + ']'))
      } else try {
        const media = await bot.media.receive(item, signal, sessionLocale(session))
        elements.push(media || h.text(i18n(bot, 'message.unreadable', undefined, session)))
        const stored = mediaPath(media)
        if (stored) echoes.push({ type: kind, path: stored, name: item.file_item?.file_name })
      } catch (error: any) {
        signal.throwIfAborted()
        bot.logger.warn('读取附件失败：' + (error?.message || error))
        elements.push(h.text(i18n(bot, 'message.unreadable', undefined, session)))
      }
    } else if (kind > 5 && kind !== 11 && kind !== 12) {
      const text = item.text_item?.text || (item as any).emoji_item?.text || (item as any).sticker_item?.text
        || (item as any).unsupported_item?.text
      elements.push(h.text(text || i18n(bot, 'message.unknown', undefined, session)))
    }
    const quote = item.ref_msg
    if (quote) {
      session.event.message!.quote = {
        id: quote.svr_id,
        elements: [h.text(quote.message_item?.text_item?.text || quote.title || i18n(bot, 'message.quote', undefined, session))],
      }
    }
  }
  if (!elements.length) return
  session.elements = elements
  bot.replyContexts.set(session, { userId, token: raw.context_token, generation: bot.worker.generation })
  const { context_token, ...visible } = raw
  session.setInternal('wechat-clawbot', visible)
  await ensureUser(bot, session)
  const echoPeer = bot.config.userId ? userId === bot.config.userId : userId !== bot.selfId
  if (echoes.length && bot.config.debug.enabled && bot.config.debug.media && !(bot.config.debug.mediaEcho && echoPeer)) {
    bot.logger.info('[debug] 媒体回环跳过 types=' + echoes.map(item => item.type).join(',')
      + ' enabled=' + bot.config.debug.enabled + ' mediaEcho=' + bot.config.debug.mediaEcho + ' peer=' + echoPeer)
  }
  if (echoes.length && bot.config.debug.enabled && bot.config.debug.mediaEcho && echoPeer) {
    for (const entry of echoes) {
      if (entry.type === 3) {
        bot.logger.info('[debug] 语音回环已停用（iLink 暂不支持出站语音）')
        continue
      }
      const src = pathToFileURL(entry.path).href
      const name = safeFileName(entry.name || bot.media.fileNames.get(entry.path))
      const element = entry.type === 2 ? h.image(src)
        : entry.type === 5 ? h.video(src)
        : h.file(src, { title: name || basename(entry.path) })
      bot.logger.info('[debug] 媒体回环 type=' + entry.type + ' name=' + basename(entry.path))
      await bot.sendMessage(session.channelId, element, null, { session } as any)
        .then(() => bot.logger.info('[debug] 媒体回环成功 type=' + entry.type))
        .catch((error: any) => bot.logger.warn('[debug] 媒体回环失败 type=' + entry.type + '：' + (error?.message || error)))
    }
  }
  if (voiceTexts.length && bot.config.debug.enabled && bot.config.debug.voiceConfirm) {
    const content = i18n(bot, 'message.voiceConfirm', [voiceTexts.join('\n')], session)
    await bot.sendMessage(session.channelId, content, null, { session } as any).catch((error: any) => bot.logger.warn('语音转写确认发送失败：' + (error?.message || error)))
  }
  return session
}

export class WeixinMessageEncoder extends MessageEncoder<any, WeixinClawbotBot> {
  private text = ''
  private userId = ''
  private token = ''
  private signal!: AbortSignal

  async prepare() {
    if (!this.channelId.startsWith(PRIVATE_PREFIX)) throw new Error(i18n(this.bot, 'error.privateOnly', undefined, this.options.session))
    this.userId = this.channelId.slice(PRIVATE_PREFIX.length)
    const context = this.options.session && this.bot.replyContexts.get(this.options.session)
    if (context && context.generation !== this.bot.worker.generation) {
      throw new Error(i18n(this.bot, 'error.connectionUpdated', undefined, this.options.session))
    }
    this.token = (context?.userId === this.userId ? context.token : undefined) || this.bot.store.context(this.userId)
    if (!this.token) throw new Error(i18n(this.bot, 'error.sendFirst', undefined, this.options.session))
    this.signal = this.bot.worker.sendSignal()
  }

  private async sendItem(item: MessageItem, elements: any[]) {
    const clientId = randomUUID()
    this.signal.throwIfAborted()
    const response = await this.bot.api.sendMessage({
      from_user_id: '',
      to_user_id: this.userId,
      client_id: clientId,
      message_type: 2,
      message_state: 2,
      context_token: this.token,
      item_list: [item],
    }, this.signal, this.bot.config.channelVersion, this.bot.config.botAgent, this.bot.config.skRouteTag, this.bot.config.sendTimeout)
    void this.bot.typing.reply(this.userId)
    const responseId = response?.message_id
    const id = responseId !== undefined && responseId !== null && String(responseId) ? String(responseId) : clientId
    const message = { id, elements }
    this.results.push(message as any)
    const session = this.bot.session({
      type: 'send',
      channel: { id: this.channelId, type: Universal.Channel.Type.DIRECT },
      message,
    } as any)
    session.app.emit(session, 'send', session)
  }

  async flush() {
    const text = this.text
    this.text = ''
    const size = this.bot.config.textChunkSize
    const chars = Array.from(text)
    for (let index = 0; index < chars.length; index += size) {
      const chunk = chars.slice(index, index + size).join('')
      if (chunk) {
        if (this.bot.config.debug.enabled && this.bot.config.debug.outboundChunks) this.bot.logger.info('[debug] 出站文本分片长度：' + chunk.length)
        await this.sendItem({ type: 1, text_item: { text: chunk } }, [h.text(chunk)])
      }
    }
  }

  async visit(element: any) {
    const { type, attrs, children } = element as any
    if (type === 'text') this.text += attrs.content
    else if (type === 'br') this.text += '\n'
    else if (type === 'at') this.text += '@' + (attrs.name || attrs.id || '')
    else if (type === 'quote') {
      const quoted = (children || []).map((child: any) => child.attrs?.content || child.attrs?.name || child.attrs?.id || '').join('')
      this.text += i18n(this.bot, 'message.quotePrefix', undefined, this.options.session) + (quoted || attrs.name || attrs.id || i18n(this.bot, 'message.quote', undefined, this.options.session)) + '\n'
    } else if (['emoji', 'sharp', 'face'].includes(type)) {
      this.text += attrs.name || attrs.id || (type === 'face' ? i18n(this.bot, 'message.unknown', undefined, this.options.session) : '')
    } else if (['audio', 'voice'].includes(type)) {
      throw new Error(i18n(this.bot, 'error.voiceUnsupported', undefined, this.options.session))
    } else if (['img', 'image', 'video', 'file'].includes(type)) {
      await this.flush()
      const item = await this.bot.media.send(element, this.userId, this.signal, sessionLocale(this.options.session))
      await this.sendItem(item, [element])
    } else if (type === 'button') {
      throw new Error(i18n(this.bot, 'error.unsupported', undefined, this.options.session))
    } else if (type === 'message' || type === 'figure') {
      await this.flush()
      await this.render(children)
      await this.flush()
    } else {
      await this.render(children)
      if (type === 'a' && attrs.href) this.text += ' (' + attrs.href + ')'
      if (type === 'p' || type === 'li') this.text += '\n'
    }
  }
}
