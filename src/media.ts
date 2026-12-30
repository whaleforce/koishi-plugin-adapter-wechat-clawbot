import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { h } from 'koishi'
import { fileTypeFromBuffer as detectFileType } from 'file-type'
import { itemKind } from './types'
import type { MediaRef, MessageItem } from './types'
import type { WeixinClawbotBot } from './bot'
import { CDN_URL, safeError } from './api'
import { translate } from './i18n'

function errorText(bot: WeixinClawbotBot, key: string, locale?: string) {
  const active = locale || (bot.ctx as any).root?.config?.i18n?.locales?.[0]
  return translate(active, 'wechat-clawbot.error.' + key)
}

function decrypt(data: Buffer, key: Buffer) {
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([decipher.update(data), decipher.final()])
}

function encrypt(data: Buffer, key: Buffer) {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

function decodeKey(value: string, bot: WeixinClawbotBot, locale?: string) {
  const raw = Buffer.from(value, 'base64')
  if (raw.length === 16) return raw
  if (/^[a-f\d]{32}$/i.test(value)) return Buffer.from(value, 'hex')
  if (raw.length === 32) return Buffer.from(raw.toString(), 'hex')
  throw new Error(errorText(bot, 'invalidMediaKey', locale))
}

/** 入站媒体统一转成标准 Satori/Koishi 元素：img / audio / video / file。 */
export function mediaElement(type: number, src: string, title?: string, durationMs?: number, locale?: string) {
  if (type === 2) return h.image(src)
  if (type === 3) return h.audio(src, Number.isFinite(durationMs) ? { duration: Math.round(durationMs! / 1000) } : {})
  if (type === 5) return h.video(src)
  return h.file(src, { title: basename(title || translate(locale, 'wechat-clawbot.media.file')) })
}

/** pcm_s16le 单声道转 WAV，供其他插件用标准解码器读取。 */
function pcmToWav(pcm: Buffer, sampleRate: number) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/** 把 SILK 文件解码为 24kHz 单声道 16bit WAV 并落盘；失败返回 undefined。 */
export async function silkToWavFile(path: string): Promise<{ path: string; duration: number } | undefined> {
  try {
    const { readFile } = await import('node:fs/promises')
    const silk: any = await import('silk-wasm')
    const raw = await readFile(path)
    if (!silk.isSilk?.(raw)) return
    const result = await silk.decode(raw, 24000)
    const wav = pcmToWav(Buffer.from(result.data), 24000)
    const target = path.replace(/\.[^./\\]+$/, '') + '.wav'
    await writeFile(target, wav, { mode: 0o600 })
    return { path: target, duration: result.duration }
  } catch {
    return
  }
}

export class MediaStore {
  private readonly directory: string
  private readonly maxBytes: number
  private readonly ttl: number
  private queue: Promise<unknown> = Promise.resolve()
  private cleanupTimer?: NodeJS.Timeout
  /** 入站文件的原始文件名，回发时还原。 */
  fileNames = new Map<string, string>()

  constructor(public bot: WeixinClawbotBot, public config: any) {
    this.directory = join(bot.store.directory, 'media')
    this.maxBytes = config.maxMediaSize * 1024 * 1024
    this.ttl = config.mediaRetention * 3600000
  }

  private run<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action, action)
    this.queue = result.catch(() => {})
    return result as Promise<T>
  }

  private async assertLocalPath(path: string, locale?: string) {
    const roots = [this.directory, (this.bot.ctx as any).baseDir].filter(Boolean).map(root => resolve(root))
    const target = await realpath(path)
    for (const root of roots) {
      const realRoot = await realpath(root).catch(() => resolve(root))
      const rel = relative(realRoot, target)
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return target
    }
    throw new Error(errorText(this.bot, 'pathNotAllowed', locale))
  }

  private async assertRemote(url: string, locale?: string) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(errorText(this.bot, 'protocolUnsupported', locale))
    const isLocal = (this.bot.ctx.http as any).isLocal
    if (isLocal && await isLocal.call(this.bot.ctx.http, url)) throw new Error(errorText(this.bot, 'internalAddressDenied', locale))
  }

  private async download(url: string, signal: AbortSignal, locale?: string): Promise<Buffer> {
    await this.assertRemote(url, locale)
    const response = await this.bot.ctx.http(url, {
      method: 'GET',
      responseType: 'stream',
      redirect: 'error',
      signal,
      timeout: this.config.mediaTimeout,
      validateStatus: (status: number) => status >= 200 && status < 300,
    })
    const length = Number(response.headers.get('content-length'))
    if (Number.isFinite(length) && length > this.maxBytes) throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
    const stream = Readable.fromWeb(response.data as any)
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as any)
      total += buffer.length
      if (total > this.maxBytes) {
        stream.destroy()
        throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
      }
      chunks.push(buffer)
    }
    return Buffer.concat(chunks)
  }

  startCleanup() {
    if (this.cleanupTimer) return
    this.cleanupTimer = setInterval(() => {
      void this.cleanup().catch(error => this.bot.logger.warn('媒体缓存清理失败：' + safeError(error)))
    }, 3600000)
    this.cleanupTimer.unref?.()
  }

  stopCleanup() {
    if (!this.cleanupTimer) return
    clearInterval(this.cleanupTimer)
    this.cleanupTimer = undefined
  }

  private forget(path: string) {
    this.fileNames.delete(path)
  }

  async cleanup() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    let entries: string[] = []
    try { entries = await readdir(this.directory) } catch { return }
    let total = 0
    const now = Date.now()
    for (const name of entries) {
      const path = join(this.directory, name)
      try {
        const info = await stat(path)
        if (now - info.mtimeMs > this.ttl) {
          await rm(path, { force: true })
          this.forget(path)
          continue
        }
        total += info.size
      } catch {}
    }
    if (total > 256 * 1024 * 1024) {
      const sorted: { path: string; mtime: number; size: number }[] = []
      for (const name of entries) {
        const path = join(this.directory, name)
        try {
          const info = await stat(path)
          sorted.push({ path, mtime: info.mtimeMs, size: info.size })
        } catch {}
      }
      sorted.sort((a, b) => a.mtime - b.mtime)
      for (const item of sorted) {
        if (total <= 256 * 1024 * 1024) break
        await rm(item.path, { force: true }).catch(() => {})
        this.forget(item.path)
        total -= item.size
      }
    }
  }

  async receive(item: MessageItem, signal: AbortSignal, locale?: string): Promise<any> {
    // iLink 语音消息通常带转写文本；有文本时直接作为 text 入站，避免无意义的 SILK 下载。
    const kind = itemKind(item)
    if (kind === 3 && this.config.voiceTranscription && item.voice_item?.text) return h.text(item.voice_item.text)
    const media = item.image_item?.media || item.image_item?.thumb_media
      || item.voice_item?.media || item.file_item?.media || item.video_item?.media
    if (!media) {
      if (kind === 3) return h.text('[语音]')
      return
    }
    const url = media.full_url || (CDN_URL + '/download?encrypted_query_param=' + encodeURIComponent(media.encrypt_query_param || ''))
    let data = await this.download(url, signal, locale)
    if (data.length > this.maxBytes) throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
    let key: Buffer | undefined
    if (kind === 2 && item.image_item?.aeskey) key = Buffer.from(item.image_item.aeskey, 'hex')
    else if (media.aes_key) key = decodeKey(media.aes_key, this.bot, locale)
    if (key) data = decrypt(data, key)
    else if (kind !== 2) throw new Error(errorText(this.bot, 'missingDecryptKey', locale))
    if (data.length > this.maxBytes) throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
    const detected = await detectFileType(data)
    const ext = detected?.ext || (kind === 2 ? 'jpg' : kind === 3 ? 'silk' : kind === 5 ? 'mp4' : 'bin')
    const path = join(this.directory, randomUUID() + '.' + ext)
    await writeFile(path, data, { mode: 0o600 })
    if (kind === 3 && this.config.debug.enabled && this.config.debug.media) {
      this.bot.logger.info('[debug] 语音入站参数 encode_type=' + item.voice_item?.encode_type
        + ' sample_rate=' + item.voice_item?.sample_rate + ' playtime=' + item.voice_item?.playtime)
    }
    if (kind === 4 && item.file_item?.file_name) {
      this.fileNames.set(path, item.file_item.file_name)
      if (this.fileNames.size > 512) {
        const oldest = this.fileNames.keys().next().value
        if (oldest) this.fileNames.delete(oldest)
      }
    }
    if (this.config.debug.enabled && this.config.debug.media) {
      this.bot.logger.info('[debug] 媒体入站 type=' + kind + ' size=' + data.length + ' path=' + basename(path)
        + (item.file_item ? ' file=' + JSON.stringify(item.file_item) : ''))
    }
    let src = pathToFileURL(path).href
    let durationMs: number | undefined
    if (kind === 3 && this.config.voiceToWav) {
      const decoded = await this.decodeVoice(path)
      if (decoded) {
        src = pathToFileURL(decoded.path).href
        durationMs = decoded.duration
      }
    }
    return mediaElement(kind || 0, src, item.file_item?.file_name, durationMs, locale || (this.bot.ctx as any).root?.config?.i18n?.locales?.[0])
  }

  /** 用 silk-wasm 把微信 SILK 语音解成 WAV，方便其他插件直接播放；失败时回退原始 SILK。 */
  private async decodeVoice(path: string) {
    const decoded = await silkToWavFile(path)
    if (!decoded) this.bot.logger.warn('语音转 WAV 失败，回退 SILK')
    else if (this.config.debug.enabled && this.config.debug.media) {
      this.bot.logger.info('[debug] 语音转 WAV 成功 duration=' + decoded.duration)
    }
    return decoded
  }

  async send(element: any, userId: string, signal: AbortSignal, locale?: string): Promise<MessageItem> {
    return this.run(async () => {
      const src = element.attrs.src || element.attrs.url
      if (typeof src !== 'string') throw new Error(errorText(this.bot, 'missingSource', locale))
      let parsed: URL
      try { parsed = new URL(src) } catch { throw new Error(errorText(this.bot, 'protocolUnsupported', locale)) }
      let data: Buffer
      let filename = 'file'
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        data = await this.download(parsed.toString(), signal, locale)
        filename = basename(parsed.pathname) || 'file'
      } else if (parsed.protocol === 'file:') {
        const path = await this.assertLocalPath(fileURLToPath(parsed), locale)
        const info = await stat(path)
        if (!info.isFile()) throw new Error(errorText(this.bot, 'pathNotAllowed', locale))
        if (info.size > this.maxBytes) throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
        data = await readFile(path)
        filename = basename(path)
      } else if (parsed.protocol === 'data:') {
        const capture = /^data:([\w/.+-]+);base64,(.*)$/i.exec(src)
        if (!capture) throw new Error(errorText(this.bot, 'protocolUnsupported', locale))
        const payload = capture[2].replace(/\s/g, '')
        if (Math.floor(payload.length * 3 / 4) > this.maxBytes) throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
        data = Buffer.from(payload, 'base64')
      } else {
        throw new Error(errorText(this.bot, 'protocolUnsupported', locale))
      }
      if (data.length > this.maxBytes) throw new Error(errorText(this.bot, 'mediaTooLarge', locale))
      if (['audio', 'voice'].includes(element.type)) throw new Error(errorText(this.bot, 'voiceUnsupported', locale))
      const type = element.type === 'img' || element.type === 'image' ? 1
        : element.type === 'video' ? 2 : 3
      const declared = element.attrs.title || element.attrs.name
      const displayName = type === 3 && typeof declared === 'string' && declared.trim()
        ? basename(declared.trim()).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) || filename
        : filename
      const key = randomBytes(16)
      const filekey = randomBytes(16).toString('hex')
      const encrypted = encrypt(data, key)
      const upload = await this.bot.api.getUploadUrl({
        filekey,
        media_type: type as 1 | 2 | 3 | 4,
        to_user_id: userId,
        rawsize: data.length,
        rawfilemd5: createHash('md5').update(data).digest('hex'),
        filesize: encrypted.length,
        no_need_thumb: true,
        aeskey: key.toString('hex'),
      }, signal, this.bot.config.channelVersion, this.bot.config.botAgent, this.bot.config.skRouteTag, this.config.mediaTimeout)
      if (!upload.upload_full_url && !upload.upload_param) throw new Error(errorText(this.bot, 'uploadUrlMissing', locale))
      const url = upload.upload_full_url || (CDN_URL + '/upload?encrypted_query_param=' + encodeURIComponent(upload.upload_param || '') + '&filekey=' + filekey)
      await this.assertRemote(url, locale)
      const result = await this.bot.ctx.http(url, {
        method: 'POST',
        redirect: 'error',
        data: encrypted,
        headers: { 'Content-Type': 'application/octet-stream' },
        signal,
        timeout: this.config.mediaTimeout,
        validateStatus: (status: number) => status === 200,
        responseType: 'text',
      })
      const param = result.headers.get('x-encrypted-param')
      if (!param) throw new Error(errorText(this.bot, 'uploadParamMissing', locale))
      if (this.config.debug.enabled && this.config.debug.media) {
        this.bot.logger.info('[debug] 媒体出站 type=' + type + ' raw=' + data.length + ' enc=' + encrypted.length
          + (type === 3 ? ' name=' + displayName : ''))
      }
      const media: MediaRef = {
        encrypt_query_param: param,
        aes_key: Buffer.from(key.toString('hex')).toString('base64'),
        encrypt_type: 1,
      }
      if (type === 1) return { type: 2, image_item: { media, mid_size: encrypted.length } }
      if (type === 2) {
        const length = Number(element.attrs.duration ?? element.attrs.play_length)
        return {
          type: 5,
          video_item: {
            media,
            video_size: encrypted.length,
            ...(Number.isFinite(length) ? { play_length: length } : {}),
          },
        }
      }
      return { type: 4, file_item: { media, file_name: displayName, len: String(data.length) } }
    })
  }
}
