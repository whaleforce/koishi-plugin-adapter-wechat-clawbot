export { WeixinClawbotBot as default, WeixinClawbotBot } from './bot'
export { Config } from './config'
export { WeixinClawbotAdapter } from './adapter'
export { WeixinApi } from './api'
export type { Credentials, IncomingMessage, MessageItem } from './types'

import type { Context } from 'koishi'
import type { Config } from './config'
import { WeixinClawbotBot } from './bot'

export const name = 'adapter-wechat-clawbot'
export const reusable = true
export const inject = {
  http: { required: true },
  database: { required: true },
  server: { required: true },
  'server.temp': { required: true },
  auth: { required: true },
  console: { required: false },
}
export const usage = '连接微信 ClawBot 私聊。配置页点击“扫码登录”打开登录页；仅支持私聊，无法加入群聊。'

export function apply(ctx: Context, config: Config) {
  ctx.plugin(WeixinClawbotBot, config)
}
