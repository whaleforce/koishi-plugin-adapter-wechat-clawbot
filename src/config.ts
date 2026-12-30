import { Schema } from 'koishi'

export const DEFAULT_CHANNEL_VERSION = '2.4.10/koishi-adapter-wechat-clawbot-0.1.0'
export const DEFAULT_API_URL = 'https://ilinkai.weixin.qq.com'

export interface DebugConfig {
  enabled: boolean
  inboundText: boolean
  voiceText: boolean
  specialItems: boolean
  quote: boolean
  media: boolean
  outboundChunks: boolean
  voiceConfirm: boolean
  mediaEcho: boolean
}

export interface Config {
  id: string
  name: string

  token: string
  accountId: string
  baseUrl: string
  userId: string

  autoRegisterUsers: boolean
  defaultAuthority: number
  persistToConfig: boolean
  resetStateOnCorrupt: boolean

  apiTimeout: number
  pollTimeout: number
  sendTimeout: number
  mediaTimeout: number
  loginTtl: number

  autoDownloadMedia: boolean
  autoDownloadFile: boolean

  maxMediaSize: number
  mediaRetention: number
  textChunkSize: number
  qrRefreshLimit: number
  maxSeen: number

  channelVersion: string
  botAgent: string
  autoRefreshQr: boolean
  voiceTranscription: boolean
  voiceToWav: boolean
  typingIndicator: boolean
  typingTimeout: number
  debug: DebugConfig
  skRouteTag: string
  stateDir: string
}

const desc = (zh: string, en: string) => ({ 'zh-CN': zh, 'en-US': en }) as any

export const Config: Schema<Config> = Schema.object({
  id: Schema.string().pattern(/^[a-zA-Z0-9_-]{1,64}$/).required().description(desc('实例标识。保存后请勿修改；每个实例必须不同。', 'Instance ID. Do not change after saving; each instance must be unique.')),
  name: Schema.string().default('clawbot').description(desc('显示名称。', 'Display name.')),

  token: Schema.string().role('secret').default('').description(desc('手动填写的 bot_token；登录成功后会自动写入。', 'Manually entered bot_token; automatically written after sign-in.')),
  accountId: Schema.string().default('').description(desc('手动填写的 ilink_bot_id；登录成功后会自动写入。', 'Manually entered ilink_bot_id; automatically written after sign-in.')),
  baseUrl: Schema.string().default(DEFAULT_API_URL).description(desc('iLink API 地址。', 'iLink API URL.')),
  userId: Schema.string().default('').description(desc('扫码用户的 ilink_user_id；登录成功后会自动写入。', 'The ilink_user_id of the QR sign-in user; automatically written after sign-in.')),

  autoRegisterUsers: Schema.boolean().default(false).description(desc('数据库存在时，首条消息自动创建用户（用于 autoAuthorize=0 的实例）。', 'Automatically create a user on the first message when a database is available (for instances with autoAuthorize=0).')),
  defaultAuthority: Schema.number().min(0).max(5).step(1).default(1).description(desc('autoRegisterUsers 开启时新用户的默认权限等级。', 'Default authority for new users when autoRegisterUsers is enabled.')),
  persistToConfig: Schema.boolean().default(true).description(desc('登录成功后把凭证写回 koishi.yml；失败时仍写 state.json 备用。', 'Write credentials back to koishi.yml after sign-in; state.json remains as a fallback if this fails.')),
  resetStateOnCorrupt: Schema.boolean().default(false).description(desc('state.json 损坏时是否改名为 state.corrupt-<时间>.json 后重建。', 'Rename a corrupt state.json to state.corrupt-<timestamp>.json and rebuild it.')),

  apiTimeout: Schema.number().min(1000).max(120000).step(1000).default(15000).role('ms').description(desc('普通 API 请求超时。', 'Normal API request timeout.')),
  pollTimeout: Schema.number().min(1000).max(120000).step(1000).default(35000).role('ms').description(desc('getupdates 长轮询等待时间。', 'getupdates long-polling timeout.')),
  sendTimeout: Schema.number().min(1000).max(120000).step(1000).default(30000).role('ms').description(desc('发送消息超时。', 'Message send timeout.')),
  mediaTimeout: Schema.number().min(5000).max(600000).step(1000).default(60000).role('ms').description(desc('媒体上传/下载超时。', 'Media upload/download timeout.')),
  loginTtl: Schema.number().min(30000).max(900000).step(1000).default(300000).role('ms').description(desc('登录页会话有效期。', 'Login page session lifetime.')),

  autoDownloadMedia: Schema.boolean().default(true).description(desc('收到图片/语音/视频时自动下载；关闭后仅显示占位文本，但已启用的语音转写文本仍按文本入站。', 'Automatically download incoming images/voice/video; when disabled, only show placeholder text, except that enabled voice transcription text is still ingested as text.')),
  autoDownloadFile: Schema.boolean().default(true).description(desc('收到文件时自动下载；关闭后仅显示占位文本。', 'Automatically download incoming files; when disabled, only show placeholder text.')),

  maxMediaSize: Schema.number().min(1).max(100).default(25).description(desc('单个附件大小上限（MiB）。', 'Maximum size of a single attachment (MiB).')),
  mediaRetention: Schema.number().min(1).max(168).default(24).description(desc('附件缓存保留时间（小时）。', 'Attachment cache retention time (hours).')),
  textChunkSize: Schema.number().min(200).max(10000).step(100).default(2000).description(desc('出站文本单条最大字符数。', 'Maximum characters per outbound text message.')),
  qrRefreshLimit: Schema.number().min(0).max(10).step(1).default(3).description(desc('二维码过期/错误次数超限后自动刷新的最大次数。', 'Maximum automatic QR refreshes after expiry or too many errors.')),
  maxSeen: Schema.number().min(100).max(100000).step(100).default(2000).description(desc('去重集合保留的最大消息数。', 'Maximum number of message IDs kept for deduplication.')),

  channelVersion: Schema.string().default(DEFAULT_CHANNEL_VERSION).description(desc('base_info.channel_version；第一段也会编码为 iLink-App-ClientVersion 请求头。必须使用 openclaw-weixin 兼容版本，不要随意修改。', 'base_info.channel_version; its first segment is also encoded as the iLink-App-ClientVersion header. Use an openclaw-weixin compatible version and do not change it casually.')),
  botAgent: Schema.string().default('Koishi/4.18').description(desc('base_info.bot_agent；仅用于服务端观测/日志，不参与鉴权。', 'base_info.bot_agent; used only for server-side observability/logging, not authentication.')),
  autoRefreshQr: Schema.boolean().default(true).description(desc('二维码过期时是否自动刷新。', 'Automatically refresh the QR code when it expires.')),
  voiceTranscription: Schema.boolean().default(false).description(desc('启用 iLink 语音转写文本；开启后带转写文本的语音按文本入站，此时 voiceToWav 不生效。关闭时语音按音频附件处理。', 'Use iLink voice transcription text. When enabled, voice messages with transcription text are ingested as text and voiceToWav does not apply; when disabled, voice is handled as an audio attachment.')),
  voiceToWav: Schema.boolean().default(true).description(desc('入站语音自动用 silk-wasm 解码为 WAV（24kHz 单声道 16bit），方便其他插件读取播放；仅在未启用 voiceTranscription 或该语音没有转写文本时生效。', 'Decode incoming voice to WAV (24kHz mono 16bit) with silk-wasm for other plugins to read and play; only applies when voiceTranscription is disabled or the voice has no transcription text.')),
  typingIndicator: Schema.boolean().default(true).description(desc('收到消息后上报“正在输入”；回复后或超时自动取消。', 'Report “typing” after receiving a message; cancel after reply or timeout.')),
  typingTimeout: Schema.number().min(1000).max(60000).step(1000).default(5000).role('ms').description(desc('无回复时自动取消输入状态的等待时间。', 'Wait time before automatically clearing the typing state when there is no reply.')),
  debug: Schema.object({
    enabled: Schema.boolean().default(false).description(desc('调试总开关；关闭时以下调试项全部不生效。', 'Master debug switch; when off, all debug options below are inactive.')),
    inboundText: Schema.boolean().default(false).description(desc('入站文本长度 + 前 200 字符。', 'Inbound text length plus the first 200 characters.')),
    voiceText: Schema.boolean().default(false).description(desc('语音转写长度。', 'Voice transcription length.')),
    specialItems: Schema.boolean().default(false).description(desc('特殊 item 类型。', 'Special item types.')),
    quote: Schema.boolean().default(false).description(desc('引用消息。', 'Quoted messages.')),
    media: Schema.boolean().default(false).description(desc('媒体入站/出站大小。', 'Inbound/outbound media sizes.')),
    outboundChunks: Schema.boolean().default(false).description(desc('出站文本分片长度。', 'Outbound text chunk lengths.')),
    voiceConfirm: Schema.boolean().default(false).description(desc('自动回复语音转写确认（需开启 voiceTranscription）。', 'Automatically reply with a voice-transcription confirmation (requires voiceTranscription).')),
    mediaEcho: Schema.boolean().default(false).description(desc('收到图片/视频/文件后按出站路径原样回发，用于自收自发闭环测试（语音暂不支持）。', 'Echo received images/videos/files through the outbound path for loopback testing (voice is not supported).')),
  }).default({
    enabled: false,
    inboundText: false,
    voiceText: false,
    specialItems: false,
    quote: false,
    media: false,
    outboundChunks: false,
    voiceConfirm: false,
    mediaEcho: false,
  }).description(desc('调试配置', 'Debug settings')),
  skRouteTag: Schema.string().default('').description(desc('可选的 SKRouteTag / _cradle_hostname 路由标签。', 'Optional SKRouteTag / _cradle_hostname routing label.')),
  stateDir: Schema.string().default('').description(desc('状态目录；留空使用 <baseDir>/data/adapter-wechat-clawbot/<id>。', 'State directory; leave empty to use <baseDir>/data/adapter-wechat-clawbot/<id>.')),
})
