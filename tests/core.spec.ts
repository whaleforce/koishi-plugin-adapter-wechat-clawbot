import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { ApiError, encodeClientVersion, WeixinApi, weixinUrl } from '../src/api'
import { pageHtml } from '../src/page'
import { LoginFlow } from '../src/login'
import { WebLogin } from '../src/web'
import { TypingManager } from '../src/typing'
import { decodeMessage, messageKey, WeixinMessageEncoder } from '../src/message'
import { itemKind } from '../src/types'
import { MediaStore, mediaElement, silkToWavFile } from '../src/media'
import { enUS, zhCN } from '../src/locales'
import { localeFromAcceptLanguage, normalizeLocale, registerLocales, translate } from '../src/i18n'
import { App, Element } from 'koishi'
import { StateStore } from '../src/store'
import { Config } from '../src/config'
import { WeixinClawbotBot } from '../src/bot'
import { WeixinClawbotAdapter } from '../src/adapter'
import { inject as pluginInject } from '../src/index'

test('auth and server.temp are required by package metadata and runtime injection', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  for (const service of ['server.temp', 'auth']) {
    assert.ok(manifest.koishi.service.required.includes(service), service)
    assert.equal((pluginInject as any)[service]?.required, true, service)
    assert.ok(WeixinClawbotBot.inject.includes(service), service)
  }
  assert.equal(manifest.peerDependencies['@koishijs/plugin-server-temp'], undefined)
  assert.equal(manifest.peerDependencies['@koishijs/plugin-auth'], undefined)
  assert.equal(manifest.peerDependencies['koishi'], '^4.18.11')
})

test('zh-CN and en-US dictionaries have identical key coverage', () => {
  const flatten = (value: any, prefix = ''): string[] => Object.keys(value || {}).flatMap(key => {
    const path = prefix ? prefix + '.' + key : key
    return typeof value[key] === 'string' ? [path] : flatten(value[key], path)
  })
  assert.deepEqual(flatten(zhCN).sort(), flatten(enUS).sort())
})

test('direct translator resolves media labels', () => {
  assert.equal(translate('zh-CN', 'wechat-clawbot.media.image'), '图片')
  assert.equal(translate('en-US', 'wechat-clawbot.media.image'), 'image')
  assert.equal(translate('zh-CN', 'wechat-clawbot.message.unreadable'), '[无法读取附件]')
})

test('ApiError localizes operation messages', () => {
  assert.equal(new ApiError('NETWORK', 'apiRequestFailed', 'en-US').message, 'WeChat request failed (NETWORK).')
  assert.equal(new ApiError('NETWORK', 'apiRequestFailed', 'zh-CN').message, '微信请求失败（NETWORK）')
})

test('config descriptions expose both locales', () => {
  const dict = (Config as any).dict
  assert.equal(dict.id.meta.description['zh-CN'], '实例标识。保存后请勿修改；每个实例必须不同。')
  assert.equal(dict.id.meta.description['en-US'], 'Instance ID. Do not change after saving; each instance must be unique.')
})

test('encodeClientVersion', () => {
  assert.equal(encodeClientVersion('2.4.10'), String((2 << 16) | (4 << 8) | 10))
  assert.equal(encodeClientVersion('3.0.1'), String((3 << 16) | 1))
  assert.equal(encodeClientVersion('bad'), '0')
})

test('weixinUrl only accepts https weixin hosts', () => {
  assert.equal(weixinUrl('https://ilinkai.weixin.qq.com'), 'https://ilinkai.weixin.qq.com')
  assert.throws(() => weixinUrl('http://ilinkai.weixin.qq.com'))
  assert.throws(() => weixinUrl('https://evil.example.com'))
  assert.throws(() => weixinUrl('https://ilinkai.weixin.qq.com:8443'))
})

test('routeTag stays in query while API path stays in pathname', async () => {
  let seen = ''
  const api = new WeixinApi(async (url: string) => {
    seen = String(url)
    return { data: { ret: 0 }, status: 200, headers: new Headers() }
  }, 1000)
  await api.request('ilink/bot/getupdates', {}, { anonymous: true, baseUrl: 'https://ilinkai.weixin.qq.com', routeTag: 'abc' })
  assert.ok(seen.startsWith('https://ilinkai.weixin.qq.com/ilink/bot/getupdates?'))
  assert.ok(seen.includes('_cradle_hostname=gabc'))
  await api.request('ilink/bot/get_qrcode_status?qrcode=x', undefined, { anonymous: true, get: true, baseUrl: 'https://ilinkai.weixin.qq.com', routeTag: 'abc' })
  assert.ok(seen.startsWith('https://ilinkai.weixin.qq.com/ilink/bot/get_qrcode_status?qrcode=x&'))
  assert.ok(seen.includes('_cradle_hostname=gabc'))
})

test('API requests release abort listeners on a long-lived parent signal', async () => {
  const parent = new AbortController()
  const api = new WeixinApi(async (_url: string, options: any) => {
    options.signal.addEventListener('abort', () => {})
    return { data: { ret: 0 } }
  }, 1000)
  for (let index = 0; index < 20; index++) {
    await api.request('ilink/bot/test', {}, {
      anonymous: true,
      baseUrl: 'https://ilinkai.weixin.qq.com',
      signal: parent.signal,
    })
  }
  assert.equal(getEventListeners(parent.signal).length, 0)
})

test('login page escapes reflected token in script context', () => {
  const html = pageHtml('</script><script>alert(1)</script>', false, '/wechat-clawbot/dev')
  assert.ok(!html.includes('</script><script>alert(1)</script>'))
  assert.ok(html.includes('\\u003c/script'))
  assert.ok(html.includes('base="/wechat-clawbot/dev"'))
  assert.ok(html.includes('fetch(base+"/status'))
  assert.ok(html.includes('stopped=true;clearTimeout(timer);var binded'))
  assert.ok(html.includes('if(stopped||polling)return'))
  assert.ok(!html.includes('setInterval(poll'))
  assert.ok(html.includes('showClosed(s.message,s.state,s.reason)'))
  assert.ok(!html.includes('message.indexOf("已绑定")'))
  assert.ok(!html.includes('.result-icon'))
  assert.ok(html.includes('s.terminal!==false'))
  // PIN 独立视图：方形头像 + 输入框 + 确认/取消
  assert.ok(html.includes('id="pinView" class="pin-view"'))
  assert.ok(html.includes('<h1 class="title">登录环境异常</h1>'))
  assert.ok(html.includes('请输入手机上显示的验证码'))
  assert.ok(html.includes('class="pin-avatar"'))
  assert.ok(html.includes('id="code" class="pin-input" inputmode="numeric"'))
  assert.ok(!html.includes('placeholder="手机上的数字"'))
  assert.ok(html.includes('>确认</button>'))
  assert.ok(html.includes('>取消</button>'))
  assert.ok(html.includes('function cancelPin()'))
  assert.ok(html.includes('base+"/cancel"'))
  assert.ok(html.includes('if(s.needPin){showPin();return}'))
})

test('LoginFlow accepts an image URL as QR content', async () => {
  const flow = new LoginFlow({
    getQRCode: async () => ({ qrcode: 'q', qrcode_img_content: 'https://example.com/qr.png' }),
  } as any, {} as any, () => [])
  await flow.begin()
  assert.equal(flow.imgUrl, 'https://example.com/qr.png')
  assert.equal(flow.imgContent, '')
})

test('LoginFlow encodes liteapp URL as QR content', async () => {
  const flow = new LoginFlow({
    getQRCode: async () => ({ qrcode: 'q', qrcode_img_content: 'https://liteapp.weixin.qq.com/q/abc' }),
  } as any, {} as any, () => [])
  await flow.begin()
  assert.equal(flow.imgContent, 'https://liteapp.weixin.qq.com/q/abc')
  assert.equal(flow.imgUrl, '')
})

test('LoginFlow validates redirect and credential hosts', () => {
  const flow = new LoginFlow({} as any, {} as any, () => [])
  assert.throws(() => flow.handleStatus({ status: 'scaned_but_redirect', redirect_host: 'https://evil.example.com' }))
  flow.handleStatus({ status: 'scaned_but_redirect', redirect_host: 'ilinkai.weixin.qq.com' })
  assert.equal(flow.baseUrl, 'https://ilinkai.weixin.qq.com')
  assert.equal(flow.view.status, 'scaned')
  assert.equal(flow.view.message, '已扫码，请在手机上确认')
  assert.throws(() => flow.credentials({ status: 'confirmed', bot_token: 't', ilink_bot_id: 'a', baseurl: 'https://evil.example.com' }))
  assert.equal(flow.credentials({ status: 'confirmed', bot_token: 't', ilink_bot_id: 'a', baseurl: 'https://ilinkai.weixin.qq.com' }).baseUrl, 'https://ilinkai.weixin.qq.com')
})

test('WebLogin.start shares one in-flight login session', async () => {
  const web = new WebLogin({
    config: { id: 'dev' },
    ctx: { server: { config: { selfUrl: 'https://example.com' } } },
  } as any)
  let calls = 0
  ;(web as any).startInternal = async () => {
    calls++
    await new Promise(resolve => setTimeout(resolve, 20))
    return 'https://example.com/login'
  }
  const [a, b] = await Promise.all([web.start(), web.start()])
  assert.equal(calls, 1)
  assert.equal(a, 'https://example.com/login')
  assert.equal(b, 'https://example.com/login')
})

test('WebLogin requires server.selfUrl before starting login', async () => {
  const web = new WebLogin({
    config: { id: 'dev' },
    ctx: { server: { config: {} } },
  } as any)
  await assert.rejects(() => web.start('zh-CN'), /selfUrl/)
})

test('login POST routes reject malformed JSON with a 400 response', async () => {
  const routes: Record<string, (koa: any) => Promise<void>> = {}
  const server = {
    get() {},
    post(path: string, handler: any) { routes[path] = handler },
  }
  const ctx: any = { server, root: { config: { i18n: { locales: ['zh-CN'] } } } }
  const bot: any = { config: { id: 'dev' }, ctx, logger: { info() {}, warn() {} } }
  const web = new WebLogin(bot)
  ;(web as any).joinShared = () => {}
  web.register(ctx)
  for (const action of ['verify', 'cancel', 'refresh']) {
    const koa: any = {
      request: { body: '{invalid' },
      query: {},
      headers: {},
      cookies: { get() {}, set() {} },
    }
    await routes['/wechat-clawbot/dev/' + action](koa)
    assert.equal(koa.status, 400)
    assert.equal(koa.body.ok, false)
  }
})

test('WebLogin avatarUrl is instance-scoped', () => {
  const web = new WebLogin({
    config: { id: 'dev' },
    ctx: { server: { config: { selfUrl: 'https://example.com' } } },
  } as any)
  assert.equal(web.avatarUrl, 'https://example.com/wechat-clawbot/dev/avatar?v=2')
})

test('TypingManager starts, stops on reply, and times out', async () => {
  const calls: number[] = []
  const bot = {
    config: { typingIndicator: true, typingTimeout: 25, channelVersion: '2.4.10', botAgent: 'test', skRouteTag: '' },
    api: {
      getConfig: async () => ({ typing_ticket: 'ticket' }),
      sendTyping: async (_id: string, _ticket: string, status: number) => { calls.push(status) },
    },
    logger: { debug() {} },
  }
  const typing = new TypingManager(bot as any)
  await typing.received('u1', 'ctx')
  assert.deepEqual(calls, [1])
  await typing.reply('u1')
  assert.deepEqual(calls, [1, 2])
  await typing.received('u2', 'ctx')
  assert.deepEqual(calls, [1, 2, 1])
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(calls, [1, 2, 1, 2])
  typing.dispose()
})

test('TypingManager cancels a delayed typing start after reply', async () => {
  const calls: number[] = []
  let markStarted!: () => void
  let releaseStart!: () => void
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const release = new Promise<void>(resolve => { releaseStart = resolve })
  const bot = {
    config: { typingIndicator: true, typingTimeout: 25, channelVersion: '2.4.10', botAgent: 'test', skRouteTag: '' },
    api: {
      getConfig: async () => ({ typing_ticket: 'ticket' }),
      sendTyping: async (_id: string, _ticket: string, status: number) => {
        calls.push(status)
        if (status === 1) {
          markStarted()
          await release
        }
      },
    },
    logger: { debug() {} },
  }
  const typing = new TypingManager(bot as any)
  const received = typing.received('u1', 'ctx')
  await started
  const reply = typing.reply('u1')
  releaseStart()
  await Promise.all([received, reply])
  assert.equal(calls[calls.length - 1], 2)
  assert.ok(calls.filter(status => status === 2).length >= 1)
  typing.dispose()
})

test('messageKey is stable and distinguishes users', () => {
  const a = messageKey({ from_user_id: 'u1', message_id: '42' })
  assert.equal(a, 'u1:42')
  assert.notEqual(a, messageKey({ from_user_id: 'u2', message_id: '42' }))
  assert.equal(messageKey({ from_user_id: 'u1', client_id: 'c1' }), 'u1:c1')
})

test('StateStore persists runtime state and credentials', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-'))
  const config: any = { id: 'test', maxSeen: 100, resetStateOnCorrupt: false, stateDir: '' }
  const logs: string[] = []
  const store = new StateStore(base, config, { warn: (m: string) => logs.push(m) })
  await store.load()
  assert.equal(store.remember('u1:1'), true)
  assert.equal(store.remember('u1:1'), false)
  store.setCursor('cursor-1')
  store.setCredentials({ token: 't', accountId: 'a', baseUrl: 'https://ilinkai.weixin.qq.com' })
  await store.flush()
  const raw = JSON.parse(await readFile(join(base, 'data', 'adapter-wechat-clawbot', 'test', 'state.json'), 'utf8'))
  assert.equal(raw.cursor, 'cursor-1')
  assert.equal(raw.credentials.token, 't')
  assert.deepEqual(raw.seen, ['u1:1'])
  await rm(base, { recursive: true, force: true })
})


test('StateStore treats non-object contexts as corrupt and rebuilds safely', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-corrupt-'))
  const config: any = { id: 'test', maxSeen: 100, resetStateOnCorrupt: true, stateDir: '' }
  const store = new StateStore(base, config, { warn() {} })
  await store.load()
  await writeFile(join(store.directory, 'state.json'), JSON.stringify({
    version: 1,
    accountId: 'a',
    cursor: '',
    contexts: 'invalid',
    seen: [],
  }))
  await store.load()
  assert.deepEqual(store.state.contexts, {})
  assert.equal(store.state.accountId, '')
  await rm(base, { recursive: true, force: true })
})

test('scan-login fallback survives restart but respects a later manual config change', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-credentials-'))
  const configNode: any = { id: 'test' }
  const config: any = {
    id: 'test', name: 'test', persistToConfig: true,
    token: 'token-A', accountId: 'account-A', baseUrl: 'https://ilinkai.weixin.qq.com', userId: '',
  }
  const store = new StateStore(base, config, { warn() {} })
  await store.load()
  const bot: any = Object.create(WeixinClawbotBot.prototype)
  bot.config = config
  bot.store = store
  bot.api = {}
  bot.web = { avatarUrl: 'avatar' }
  bot.logger = { info() {}, warn() {}, debug() {} }
  bot.ctx = {
    bots: [],
    root: { config: { i18n: { locales: ['zh-CN'] } } },
    get: () => ({
      writable: true,
      config: { plugins: { 'adapter-wechat-clawbot:test': configNode } },
      writeConfig: async () => { throw new Error('read only') },
    }),
  }
  const next = {
    token: 'token-B', accountId: 'account-B', baseUrl: 'https://ilinkai.weixin.qq.com', userId: 'user-B',
  }
  assert.equal(await bot.writeCredentials(next), false)
  assert.equal(store.state.credentialAuthority?.source, 'login')
  bot.config.token = 'token-A'
  bot.config.accountId = 'account-A'
  bot.config.userId = ''
  let restored = bot.restoreIdentity()
  assert.equal(restored.accountId, 'account-B')
  assert.equal(bot.identitySource, 'state')
  bot.config.token = 'token-C'
  bot.config.accountId = 'account-C'
  restored = bot.restoreIdentity()
  assert.equal(restored.accountId, 'account-C')
  assert.equal(bot.identitySource, 'config')
  await store.flush()
  await rm(base, { recursive: true, force: true })
})

test('persistToConfig=false prefers state credentials over old config', () => {
  const bot: any = Object.create(WeixinClawbotBot.prototype)
  bot.config = {
    id: 'test', name: 'test', persistToConfig: false,
    token: 'token-A', accountId: 'account-A', baseUrl: 'https://ilinkai.weixin.qq.com', userId: '',
  }
  bot.store = { state: { credentials: {
    token: 'token-B', accountId: 'account-B', baseUrl: 'https://ilinkai.weixin.qq.com', userId: 'user-B',
  }, credentialAuthority: { source: 'login' } } }
  bot.api = {}
  bot.web = { avatarUrl: 'avatar' }
  bot.logger = { warn() {} }
  bot.ctx = { root: { config: { i18n: { locales: ['zh-CN'] } } } }
  const restored = bot.restoreIdentity()
  assert.equal(restored.accountId, 'account-B')
  assert.equal(bot.identitySource, 'state')
})

test('adapter initialization resets cursor and contexts when the account changes', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-account-change-'))
  const config: any = {
    id: 'test', name: 'test', maxSeen: 100, resetStateOnCorrupt: false, stateDir: '', persistToConfig: true,
    token: 'token-B', accountId: 'account-B', baseUrl: 'https://ilinkai.weixin.qq.com', userId: '',
  }
  const store = new StateStore(base, config, { warn() {} })
  await store.load()
  store.state = {
    version: 1,
    accountId: 'account-A',
    cursor: 'old-cursor',
    contexts: { 'user:u1': 'old-context' },
    seen: ['account-A:1'],
    credentials: { token: 'token-A', accountId: 'account-A', baseUrl: 'https://ilinkai.weixin.qq.com' },
  }
  const bot: any = Object.create(WeixinClawbotBot.prototype)
  bot.config = config
  bot.store = store
  bot.api = {}
  bot.web = { avatarUrl: 'avatar' }
  bot.logger = { warn() {} }
  bot.ctx = { root: { config: { i18n: { locales: ['zh-CN'] } } } }
  bot.syncConfig = async () => false
  bot.media = { cleanup: async () => {} }
  const adapter: any = Object.create(WeixinClawbotAdapter.prototype)
  adapter.bot = bot
  await adapter.init()
  assert.equal(store.state.accountId, 'account-B')
  assert.equal(store.state.cursor, '')
  assert.deepEqual(store.state.contexts, {})
  assert.deepEqual(store.state.seen, [])
  await rm(base, { recursive: true, force: true })
})

test('MediaStore uploads file and video through the iLink pipeline', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-media-'))
  const filePath = join(base, 'report.txt')
  await writeFile(filePath, 'hello')
  const uploads: any[] = []
  const bot: any = {
    config: { maxMediaSize: 1, mediaRetention: 1, mediaTimeout: 1000, channelVersion: '2.4.10', botAgent: 'test', skRouteTag: '', debug: { enabled: false, media: false } },
    store: { directory: join(base, 'state') },
    ctx: {
      baseDir: base,
      http: Object.assign(async () => ({ headers: new Headers({ 'x-encrypted-param': 'encrypted' }) }), {}),
    },
    api: {
      getUploadUrl: async (body: any) => {
        uploads.push(body)
        return { upload_full_url: 'https://novac2c.cdn.weixin.qq.com/upload?x=1' }
      },
    },
    logger: { info() {}, warn() {}, debug() {} },
  }
  const media = new MediaStore(bot, bot.config)
  const signal = new AbortController().signal
  const file = await media.send({ type: 'file', attrs: { src: pathToFileURL(filePath).href, title: 'report.txt' } }, 'u1', signal)
  assert.equal(file.type, 4)
  assert.equal(file.file_item?.file_name, 'report.txt')
  const video = await media.send({ type: 'video', attrs: { src: pathToFileURL(filePath).href, duration: 3 } }, 'u1', signal)
  assert.equal(video.type, 5)
  assert.equal(video.video_item?.play_length, 3)
  assert.equal(uploads.length, 2)
  assert.equal(uploads[0].media_type, 3)
  assert.equal(uploads[1].media_type, 2)
  await rm(base, { recursive: true, force: true })
})

test('MediaStore normalizes mixed-case HTTP URLs before local-address checks', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-url-'))
  let fallbackCalled = false
  const http: any = Object.assign(async () => ({ headers: new Headers({ 'x-encrypted-param': 'encrypted' }) }), {
    isLocal: async (url: string) => new URL(url).hostname === '127.0.0.1',
    file: async () => {
      fallbackCalled = true
      return { data: Buffer.from('secret'), filename: 'secret.txt' }
    },
  })
  const bot: any = {
    config: { maxMediaSize: 1, mediaRetention: 1, mediaTimeout: 1000, channelVersion: '2.4.10', botAgent: 'test', skRouteTag: '', debug: { enabled: false, media: false } },
    store: { directory: join(base, 'state') },
    ctx: { baseDir: base, http },
    api: { getUploadUrl: async () => ({ upload_full_url: 'https://novac2c.cdn.weixin.qq.com/upload?x=1' }) },
    logger: { info() {}, warn() {}, debug() {} },
  }
  const media = new MediaStore(bot, bot.config)
  try {
    await assert.rejects(
      media.send({ type: 'image', attrs: { src: 'HtTp://127.0.0.1/secret' } }, 'u1', new AbortController().signal),
      (error: any) => error.message === translate('zh-CN', 'wechat-clawbot.error.internalAddressDenied'),
    )
    assert.equal(fallbackCalled, false)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('MediaStore rejects a local junction escaping baseDir', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-base-'))
  const outside = await mkdtemp(join(tmpdir(), 'weclaw-outside-'))
  const secret = join(outside, 'secret.txt')
  await writeFile(secret, 'secret')
  try {
    await symlink(outside, join(base, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error: any) {
    t.skip('symlink/junction unavailable: ' + (error?.code || error))
    await rm(base, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
    return
  }
  const bot: any = {
    config: { maxMediaSize: 1, mediaRetention: 1, mediaTimeout: 1000 },
    store: { directory: join(base, 'state') },
    ctx: { baseDir: base },
    logger: { info() {}, warn() {}, debug() {} },
  }
  const media = new MediaStore(bot, bot.config)
  try {
    await assert.rejects(async () => { await (media as any).assertLocalPath(join(base, 'linked', 'secret.txt')) })
  } finally {
    await rm(base, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('voice transcription remains text when automatic media download is disabled', async () => {
  const base = await mkdtemp(join(tmpdir(), 'weclaw-voice-text-'))
  const session: any = {
    event: { message: {} },
    locales: [],
    user: {},
    setInternal() {},
  }
  const bot: any = {
    config: {
      voiceTranscription: true,
      voiceToWav: true,
      autoDownloadMedia: false,
      autoDownloadFile: false,
      autoRegisterUsers: false,
      maxMediaSize: 1,
      mediaRetention: 1,
      mediaTimeout: 1000,
      debug: { enabled: false },
    },
    store: { directory: join(base, 'state') },
    typing: { received() {} },
    session: () => session,
    replyContexts: new WeakMap(),
    worker: { generation: 0 },
    ctx: {
      root: { config: { i18n: { locales: ['zh-CN'] } } },
      http: async () => { throw new Error('voice transcription must not download media') },
    },
    logger: { info() {}, warn() {}, debug() {} },
  }
  bot.media = new MediaStore(bot, bot.config)
  try {
    const result = await decodeMessage(bot, {
      from_user_id: 'u1',
      message_id: 'm1',
      message_type: 1,
      message_state: 0,
      item_list: [{ type: 3, voice_item: { text: '转写内容' } }],
    }, new AbortController().signal)
    assert.equal(result.elements[0].type, 'text')
    assert.equal(result.elements[0].attrs.content, '转写内容')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('message encoder uses the server message ID in results and send events', async () => {
  const emitted: any[] = []
  const session: any = { app: { emit: (...args: any[]) => emitted.push(args) } }
  const bot: any = {
    config: { channelVersion: '2.4.10', botAgent: 'test', skRouteTag: '', sendTimeout: 1000 },
    api: { sendMessage: async () => ({ ret: 0, message_id: 'server-42' }) },
    typing: { reply() {} },
    session: (init: any) => Object.assign(session, init),
  }
  const encoder: any = Object.create(WeixinMessageEncoder.prototype)
  encoder.bot = bot
  encoder.channelId = 'private:u1'
  encoder.results = []
  encoder.userId = 'u1'
  encoder.token = 'context'
  encoder.signal = new AbortController().signal
  await encoder.sendItem({ type: 1, text_item: { text: 'hello' } }, [{ type: 'text', attrs: { content: 'hello' } }])
  assert.equal(encoder.results[0].id, 'server-42')
  assert.equal(emitted[0][2].message.id, 'server-42')
})

test('itemKind prefers an actual media payload over a nonstandard numeric type', () => {
  assert.equal(itemKind({ type: 8, image_item: {} }), 2)
  assert.equal(itemKind({ type: 8, voice_item: {} }), 3)
})

test('inbound media elements are standard satori elements', () => {
  const cases: Array<[number, string]> = [[2, 'img'], [3, 'audio'], [5, 'video'], [4, 'file']]
  for (const [type, expected] of cases) {
    const element = mediaElement(type, 'file:///tmp/media.bin', 'a.txt')
    assert.equal(element.type, expected)
    assert.ok(Element.isElement(element))
    assert.ok(String(element.attrs.src).startsWith('file:///'))
  }
  assert.equal(mediaElement(4, 'file:///tmp/x', 'report.pdf').attrs.title, 'report.pdf')
})


test('silk voice is decoded to wav for other plugins', async () => {
  const { encode } = await import('silk-wasm') as any
  const dir = await mkdtemp(join(tmpdir(), 'weclaw-silk-'))
  const pcm = Buffer.alloc(24000)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2)
  const silk = await encode(pcm, 24000)
  const silkPath = join(dir, 'voice.silk')
  await writeFile(silkPath, Buffer.from(silk.data))
  const decoded = await silkToWavFile(silkPath)
  assert.ok(decoded)
  const wav = await readFile(decoded!.path)
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF')
  assert.equal(wav.subarray(8, 12).toString(), 'WAVE')
  assert.ok(decoded!.duration > 0)
  await rm(dir, { recursive: true, force: true })
})

test('locale dictionaries cover media and error messages', () => {
  const zh = (zhCN as any)['wechat-clawbot']
  const en = (enUS as any)['wechat-clawbot']
  for (const key of ['image', 'voice', 'file', 'video']) {
    assert.equal(typeof zh.media[key], 'string')
    assert.equal(typeof en.media[key], 'string')
  }
  for (const key of [
    'privateOnly', 'connectionUpdated', 'sendFirst', 'voiceUnsupported', 'unsupported',
    'notConnected', 'invalidMediaKey', 'pathNotAllowed', 'protocolUnsupported',
    'internalAddressDenied', 'mediaTooLarge', 'missingDecryptKey', 'missingSource',
    'uploadUrlMissing', 'uploadParamMissing', 'duplicateInstance', 'duplicateAccount',
    'configNotWritable', 'configNodeMissing',
  ]) {
    assert.equal(typeof zh.error[key], 'string')
    assert.equal(typeof en.error[key], 'string')
  }
  assert.equal(zh.media.image, '图片')
})

test('zhCN registers media keys in a real I18n instance', () => {
  const app = new App()
  app.i18n.define('zh-CN', zhCN)
  const keys = Object.keys((app.i18n as any)._data['zh-CN'] || {})
  assert.ok(keys.includes('wechat-clawbot.media.image'), keys.filter(k => k.startsWith('wechat-clawbot')).join(','))
})

test('login page renders the English locale', () => {
  const html = pageHtml('t', false, '/wechat-clawbot/dev', 'en-US')
  assert.ok(html.includes('WeChat QR sign-in'))
  assert.ok(html.includes('Scan with WeChat on your phone'))
  assert.ok(!html.includes('微信扫码登录'))
})

test('locale detection follows browser preferences', () => {
  assert.equal(normalizeLocale('zh-Hans'), 'zh-CN')
  assert.equal(normalizeLocale('en_GB'), 'en-US')
  assert.equal(localeFromAcceptLanguage('fr-FR,fr;q=0.9,en-US;q=0.8,zh-CN;q=0.7'), 'en-US')
  assert.equal(localeFromAcceptLanguage('zh-CN,zh;q=0.9,en;q=0.8'), 'zh-CN')
  assert.equal(localeFromAcceptLanguage('fr-FR'), undefined)
})

test('login page exposes the language switcher below main.card', () => {
  const zh = pageHtml('t', false, '/wechat-clawbot/dev', 'zh-CN')
  assert.ok(zh.includes('<main class="card">'))
  assert.ok(zh.includes('</main><div class="lang"'))
  assert.ok(zh.includes('class="lang-btn active" data-lang="zh-CN"'))
  assert.ok(zh.includes('onclick="switchLang(\'zh-CN\')"'))
  assert.ok(zh.includes('onclick="switchLang(\'en-US\')"'))
  assert.ok(zh.includes('简体中文') && zh.includes('English'))
  assert.ok(zh.includes('&lang="+encodeURIComponent(L)'))
  // 读取 Koishi console 的用户语言，并作为首次打开时的首选
  assert.ok(zh.includes('koishi.console.config'))
  assert.ok(zh.includes('preferredLocale()'))

  const en = pageHtml('t', false, '/wechat-clawbot/dev', 'en-US')
  assert.ok(en.includes('class="lang-btn active" data-lang="en-US"'))
})

test('LoginFlow switches its current status message', () => {
  const flow = new LoginFlow({} as any, {} as any, () => [])
  flow.handleStatus({ status: 'scaned' } as any)
  assert.equal(flow.view.message, '已扫码，请在手机上确认')
  flow.setLocale('en-US')
  assert.equal(flow.view.message, 'Scanned. Confirm on your phone.')
  flow.setLocale('zh-CN')
  assert.equal(flow.view.message, '已扫码，请在手机上确认')
})

test('WebLogin status follows the page locale', () => {
  const web = new WebLogin({
    config: { id: 'dev' },
    ctx: { root: { config: { i18n: { locales: ['zh-CN'] } } } },
  } as any)
  const flow = new LoginFlow({} as any, {} as any, () => [])
  flow.handleStatus({ status: 'wait' } as any)
  ;(web as any).session = {
    token: 'tok', flow, entry: { url: 'https://example.com/qr.png' }, closed: false, locale: 'zh-CN',
  }
  assert.equal(web.status('tok', 'zh-CN').message, '等待扫码')
  assert.equal(web.status('tok', 'en-US').message, 'Waiting for scan')
  assert.equal(flow.locale, 'en-US')
  ;(web as any).closedState = { token: 'tok', state: 'success', key: 'loginSuccess' }
  ;(web as any).session = undefined
  assert.equal(web.status('tok', 'en-US').message, 'Signed in')
})

test('Koishi locale registration is shared and released by instance count', () => {
  const app = new App()
  const disposers: Array<() => void> = []
  const makeContext = () => ({
    root: app,
    on: (event: string, callback: () => void) => { if (event === 'dispose') disposers.push(callback) },
  })
  registerLocales(makeContext())
  registerLocales(makeContext())
  const hasKeys = () => Object.keys((app.i18n as any)._data['zh-CN'] || {}).includes('wechat-clawbot.media.image')
  assert.equal(hasKeys(), true)
  disposers[0]()
  assert.equal(hasKeys(), true)
  disposers[1]()
  assert.equal(hasKeys(), false)
})

test('login page escapes basePath and keeps PIN view after cancel failure', () => {
  const html = pageHtml('token', false, '</script><script>alert(1)</script>')
  assert.ok(!html.includes('</script><script>alert(1)</script>'))
  assert.ok(html.includes('base="\\u003c/script'))
  const cancel = html.match(/function cancelPin\(\).*?function refresh\(/)?.[0] || ''
  assert.ok(cancel.includes('if(!r.ok)throw'))
  assert.ok(cancel.includes('el("pinError").textContent'))
  assert.ok(!cancel.includes('showClosed(M.cancelled'))
})

test('WebLogin dispose aborts an in-flight QR request', async () => {
  let requestSignal: AbortSignal | undefined
  const web = new WebLogin({
    config: { id: 'dev', loginTtl: 300000 },
    api: {
      getQRCode: async (_tokens: string[], signal: AbortSignal) => {
        requestSignal = signal
        return await new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
    },
    store: { state: {} },
    logger: { info() {}, warn() {} },
    ctx: {
      root: { config: { i18n: { locales: ['zh-CN'] } } },
      server: { config: { selfUrl: 'https://example.com' }, temp: { selfUrl: 'https://example.com' } },
    },
  } as any)
  const pending = web.start()
  while (!requestSignal) await new Promise(resolve => setTimeout(resolve, 0))
  web.dispose()
  await assert.rejects(pending)
  assert.equal(requestSignal.aborted, true)
  assert.equal((web as any).session, undefined)
})

test('WebLogin QR replacement commits only after the new entry is ready', async () => {
  const web = new WebLogin({
    config: { id: 'dev' },
    api: {},
    store: { state: {} },
    ctx: { root: { config: { i18n: { locales: ['zh-CN'] } } } },
  } as any)
  const oldFlow = new LoginFlow({} as any, {} as any, () => [])
  oldFlow.qrcode = 'old'
  let oldDisposed = 0
  const session = {
    token: 'tok', flow: oldFlow, entry: { url: 'old', dispose: () => { oldDisposed++ } },
    controller: new AbortController(), closed: false, refreshCount: 0, locale: 'zh-CN',
  }
  ;(web as any).createEntry = async () => { throw new Error('failed') }
  await assert.rejects((web as any).replaceQr(session))
  assert.equal(session.flow, oldFlow)
  assert.equal(session.entry.url, 'old')
  assert.equal(oldDisposed, 0)

  const newEntry = { url: 'new' }
  ;(web as any).createEntry = async (flow: LoginFlow) => {
    flow.qrcode = 'new'
    return newEntry
  }
  await (web as any).replaceQr(session)
  assert.equal(session.entry, newEntry)
  assert.equal(session.flow.qrcode, 'new')
  assert.equal(oldFlow.qrcode, '')
  assert.equal(oldDisposed, 1)
})

function consoleHarness() {
  const disposers: Array<() => void> = []
  const console: any = {
    listeners: Object.create(null),
    entries: 0,
    disposals: 0,
    addListener(event: string, callback: Function) { this.listeners[event] = { callback } },
    addEntry() {
      this.entries++
      return { dispose: () => { this.disposals++ } }
    },
  }
  const ctx: any = {
    console,
    inject(_services: string[], callback: (ctx: any) => void) { callback(ctx) },
    on(event: string, callback: () => void) { if (event === 'dispose') disposers.push(callback) },
  }
  return { console, ctx, disposers }
}

test('Console entry survives until the last adapter instance is disposed', () => {
  const harness = consoleHarness()
  const a = new WebLogin({ config: { id: 'a' }, ctx: harness.ctx } as any)
  const b = new WebLogin({ config: { id: 'b' }, ctx: harness.ctx } as any)
  ;(a as any).joinShared('/plugin/lib')
  ;(b as any).joinShared('/plugin/lib')
  assert.ok(harness.console.listeners['wechat-clawbot/login/a'])
  assert.ok(harness.console.listeners['wechat-clawbot/login/b'])
  assert.equal(harness.console.entries, 1)
  harness.disposers[0]()
  assert.equal(harness.console.listeners['wechat-clawbot/login/a'], undefined)
  assert.ok(harness.console.listeners['wechat-clawbot/login/b'])
  assert.ok(harness.console.listeners['wechat-clawbot/login'])
  assert.equal(harness.console.disposals, 0)
  harness.disposers[1]()
  assert.equal(harness.console.listeners['wechat-clawbot/login/b'], undefined)
  assert.equal(harness.console.listeners['wechat-clawbot/login'], undefined)
  assert.equal(harness.console.disposals, 1)
})

test('old Console disposer cannot remove a same-id replacement', () => {
  const harness = consoleHarness()
  const oldLogin = new WebLogin({ config: { id: 'dev' }, ctx: harness.ctx } as any)
  const newLogin = new WebLogin({ config: { id: 'dev' }, ctx: harness.ctx } as any)
  ;(oldLogin as any).joinShared('/plugin/lib')
  const oldCallback = harness.console.listeners['wechat-clawbot/login/dev'].callback
  ;(newLogin as any).joinShared('/plugin/lib')
  const newCallback = harness.console.listeners['wechat-clawbot/login/dev'].callback
  assert.notEqual(oldCallback, newCallback)
  harness.disposers[0]()
  assert.equal(harness.console.listeners['wechat-clawbot/login/dev'].callback, newCallback)
  assert.equal(harness.console.disposals, 0)
  harness.disposers[1]()
  assert.equal(harness.console.listeners['wechat-clawbot/login/dev'], undefined)
  assert.equal(harness.console.disposals, 1)
})

