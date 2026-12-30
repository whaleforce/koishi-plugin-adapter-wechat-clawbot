# koishi-plugin-adapter-wechat-clawbot

个人微信 ClawBot（iLink Bot API）适配器 for Koishi。支持私聊消息、扫码登录、图片/语音/文件/视频和引用消息，内置简体中文与英文界面。

> 仅支持私聊，不支持群聊、通讯录、历史消息、撤回或出站语音。第三方兼容实现并非腾讯官方 API 合同，请遵守微信相关条款。

## 功能

- 控制台“扫码登录”，自动保存机器人凭证。
- 私聊长轮询、消息去重、断线重连和上下文令牌保存。
- 入站文本、图片、语音、文件、视频和引用消息。
- 出站文本、图片、文件和视频；长文本自动分片。
- 语音转写文本优先，或把 SILK 语音解码为 WAV。
- 可配置媒体大小、缓存时间、超时、调试日志和自动创建用户。
- 登录页、配置项和运行提示支持 `zh-CN` / `en-US`。

## 环境与服务要求

- Node.js **22.13.0+**
- Koishi **4.18.11+**

| 服务 | 要求 | 用途 |
| --- | --- | --- |
| `http` | 必需 | 请求 iLink API 和上传、下载媒体 |
| `database` | 必需 | Koishi 用户、权限及 `auth` 数据 |
| `server` | 必需 | 登录页、状态接口和临时二维码资源 |
| `server.temp` | 必需 | 生成登录二维码图片的临时 URL |
| `auth` | 必需 | 控制台登录和管理员权限校验 |
| `console` | 适配器中可选 | 使用插件配置页的“扫码登录”按钮时需要；`auth` 本身也依赖 Console |

`server.temp` **只能由官方 `@koishijs/plugin-server-temp` 提供**，`auth` 使用官方 `@koishijs/plugin-auth`。不要使用第三方同名 `server-temp` provider。

这两个 provider 不是本插件的 npm `peerDependencies`；本插件通过 Koishi 的 `inject` 要求对应服务。Console 中应以“必需服务”是否已加载为准。

## 安装

### 方式一：Koishi 插件市场

1. 安装并启用缺少的官方服务插件，尤其是 `@koishijs/plugin-server-temp` 和 `@koishijs/plugin-auth`。
2. 安装 `koishi-plugin-adapter-wechat-clawbot`。
3. 按下节完成 `server.selfUrl` 和实例配置。

### 方式二：本地 tarball

在 **Koishi 应用目录**执行，不要全局安装：

```bash
npm install /绝对路径/koishi-plugin-adapter-wechat-clawbot-0.1.0.tgz
```

然后在 Console 的插件配置中添加 `adapter-wechat-clawbot`。升级时安装新 tarball 并重启 Koishi。

## 初始配置

下面是要合并进现有 `koishi.yml` 的关键配置示例；请保留已有的 `http`、数据库和其他插件配置：

```yaml
plugins:
  server:
    port: 5140
    selfUrl: http://127.0.0.1:5140

  server-temp: {}

  auth:
    admin:
      password: '请替换为强密码'

  adapter-wechat-clawbot:
    id: main
    name: 微信
```

实际配置键可以带 Koishi 自动生成的实例后缀，例如 `server:za6pox`。只需修改对应现有节点，不要重复添加同一插件。

### 正确设置 `server.selfUrl`

扫码登录前必须在 **server** 配置中设置 `selfUrl`，不是只在 `server-temp` 中设置：

- 仅本机测试：`http://127.0.0.1:5140`。
- 从另一台电脑或手机打开登录页：使用那台设备可访问的局域网地址或公网地址，例如 `http://192.168.1.10:5140` 或 `https://koishi.example.com`。
- 公网部署应使用 HTTPS，并妥善设置管理员密码。
- 修改后重载 `server`；如果页面仍使用旧地址，再重载本适配器。

未设置时，点击“扫码登录”会在按钮旁以红字提示：

```text
请先在 server 配置中设置 selfUrl，再重试扫码登录
```

## 扫码登录

1. 确认 `server.temp` 和 `auth` 服务均已加载。
2. 使用管理员账号登录 Koishi Console；调用登录接口需要权限等级 **4+**。
3. 打开本插件配置页，点击 **扫码登录**。
4. 在打开的页面中用微信扫码，按提示确认；如出现安全验证，在页面输入手机显示的 PIN。
5. 登录成功后，凭证会自动写入实例配置，并保存到状态文件。

默认 `persistToConfig=true` 时会尝试写回 `koishi.yml`。如果配置文件不可写，凭证仍会保存在 `state.json`，日志会给出警告。设为 `false` 时只使用状态文件，并在重启时优先使用其中的凭证。

扫码后的新凭证写回失败时，插件会记录旧配置的哈希；下次启动只要旧配置没有变化，仍使用新凭证。之后如果手动改成另一套完整配置，则以手动配置为准。账号发生变化时会重置旧账号的轮询游标、上下文令牌和去重记录，避免串号。

凭证是敏感信息。不要提交到版本库、粘贴到日志或公开发送。

## 状态与缓存

默认状态目录：

```text
<Koishi baseDir>/data/adapter-wechat-clawbot/<实例 id>/
```

其中包含：

- `state.json`：登录凭证、轮询游标、用户上下文令牌和消息去重记录。
- `media/`：下载的附件和解码后的 WAV。

`stateDir` 可覆盖默认状态目录，但它是该实例的**完整目录路径**。多实例不要使用同一个自定义目录。

媒体默认保留 24 小时；清理任务也会把缓存总量控制在约 256 MiB。服务停止时清理定时器会停止。

## 配置参考

### 基础与凭证

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `id` | 无，必填 | 1–64 位字母、数字、下划线或连字符；实例之间必须唯一 |
| `name` | `clawbot` | 机器人显示名称 |
| `token` | 空 | 手动填写的 `bot_token`，通常由扫码登录写入 |
| `accountId` | 空 | `ilink_bot_id`，通常由扫码登录写入 |
| `baseUrl` | `https://ilinkai.weixin.qq.com` | iLink API 地址；仅接受受限的微信 HTTPS 地址 |
| `userId` | 空 | 扫码用户的 `ilink_user_id`，通常自动写入 |
| `persistToConfig` | `true` | 登录成功后写回 Koishi 配置 |
| `stateDir` | 空 | 自定义状态目录；留空使用默认目录 |
| `resetStateOnCorrupt` | `false` | 状态损坏时备份为 `state.corrupt-<时间>.json` 后重建 |

### 用户、消息与媒体

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `autoRegisterUsers` | `false` | 首条私聊消息自动创建 Koishi 用户 |
| `defaultAuthority` | `1` | 自动创建用户的默认权限，范围 0–5 |
| `autoDownloadMedia` | `true` | 自动下载图片、语音和视频；关闭后显示占位文本，已启用的语音转写文本不受影响 |
| `autoDownloadFile` | `true` | 自动下载文件；关闭后显示占位文本 |
| `maxMediaSize` | `25` MiB | 单个附件大小上限，范围 1–100 MiB |
| `mediaRetention` | `24` 小时 | 附件缓存保留时间，范围 1–168 小时 |
| `textChunkSize` | `2000` | 出站文本单条最大字符数，范围 200–10000 |
| `maxSeen` | `2000` | 消息去重记录保留数量 |
| `typingIndicator` | `true` | 收到消息后上报“正在输入” |
| `typingTimeout` | `5000` ms | 无回复时取消输入状态的等待时间 |

### 语音行为

| 配置项 | 默认值 | 行为 |
| --- | --- | --- |
| `voiceTranscription` | `false` | 开启后，带 `voice_item.text` 的语音按文本入站 |
| `voiceToWav` | `true` | 走音频路径时，把 SILK 解码为 24 kHz、单声道、16 bit WAV |

两者**可以同时开启，并非互斥**。有转写文本时文本优先，不下载和解码语音；没有转写文本或关闭转写时，才由 `voiceToWav` 决定是否输出 WAV。关闭 `voiceToWav` 时保留原始 `.silk`；解码失败也会回退原始语音。

### 登录、轮询与超时

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `apiTimeout` | `15000` ms | 普通 API 请求超时 |
| `pollTimeout` | `35000` ms | `getupdates` 长轮询等待时间 |
| `sendTimeout` | `30000` ms | 发送消息超时 |
| `mediaTimeout` | `60000` ms | 媒体上传、下载超时 |
| `loginTtl` | `300000` ms | 登录页会话有效期 |
| `autoRefreshQr` | `true` | 二维码过期时自动刷新 |
| `qrRefreshLimit` | `3` | 单次登录最多自动刷新次数，范围 0–10 |

### 高级选项

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `channelVersion` | `2.4.10/koishi-adapter-wechat-clawbot-0.1.0` | 协议版本标识；没有兼容依据不要修改 |
| `botAgent` | `Koishi/4.18` | 服务端观测标识，不参与鉴权 |
| `skRouteTag` | 空 | 可选 `SKRouteTag` / `_cradle_hostname` 路由标签 |

### 调试配置

`debug.enabled` 是总开关，默认关闭。子项包括：

- `inboundText`：入站文本长度和前 200 个字符。
- `voiceText`：语音转写长度。
- `specialItems`：特殊消息 item 类型。
- `quote`：引用消息。
- `media`：媒体入站、出站大小与路径摘要。
- `outboundChunks`：出站文本分片长度。
- `voiceConfirm`：自动回复语音转写确认，需要 `voiceTranscription`。
- `mediaEcho`：图片、视频和文件回环测试；还需要同时开启 `debug.media`，语音不回环。

调试日志可能包含消息内容或文件元数据，只建议临时开启。

## 消息支持与限制

| 方向 | 支持情况 |
| --- | --- |
| 入站 | 文本、图片、语音、文件、视频、引用；部分未知类型降级为文本提示 |
| 出站 | 文本、图片、文件、视频；文本按 `textChunkSize` 分片 |
| 降级 | `at`、`quote`、链接等按文本处理 |
| 不支持 | 出站语音、按钮、群聊、通讯录、历史消息、撤回 |

额外限制：

- 主动给某个用户发消息前，需要先收到该用户的私聊消息，以取得 `context_token`。
- 微信客户端不支持在同一条消息里发送多张图片时，适配器会逐项发送。
- 不要同时让其他客户端轮询同一个 ClawBot，否则可能互相抢占消息或造成状态异常。

## 国际化

运行提示、媒体占位、配置项和登录页内置 `zh-CN` / `en-US`。登录页依次读取：

1. URL 中的 `?lang=zh-CN` 或 `?lang=en-US`；
2. 语言偏好 Cookie；
3. 浏览器 `Accept-Language`；
4. Koishi 默认语言。

也可以在登录页底部点击“简体中文 | English”。

## 常见问题

### 必需服务显示“未加载”

安装并启用上表所列官方 provider，然后重载本适配器；仍未刷新时重启 Koishi。重点检查 `server.temp` 和 `auth`，不要仅看 npm 包是否已安装。

### 点击扫码提示未设置 `selfUrl`

把 `selfUrl` 填到 **server** 节点，并确认它是打开登录页的浏览器可访问地址。修改后重载 `server` 或重启实例。

### 返回 `unauthorized` 或没有管理员权限

启用官方 `auth`，使用权限等级 4+ 的管理员账号登录 Console，再刷新插件配置页。

### 配置页没有“扫码登录”按钮

确认适配器已启用、Console 已登录并刷新页面。生产模式应使用正常安装到 `node_modules` 的包；不要直接从包外源码路径运行生产 Console，否则扩展静态文件可能被 Console 拒绝。

### 二维码过期或登录页关闭

重新点击“扫码登录”。可开启 `autoRefreshQr` 并调整 `qrRefreshLimit`；达到上限后需要重新发起登录。

### 登录成功但写回配置失败

检查 Koishi 进程是否有权限写入 `koishi.yml`。凭证仍会保存在 `state.json`；也可设置 `persistToConfig=false`，明确只使用状态文件。

### 收不到消息或轮询异常

检查实例凭证、网络连接和日志，并停止轮询同一 ClawBot 的其他客户端。确认消息来自私聊而不是群聊。

### 无法主动发送消息

先让目标用户给机器人发一条私聊消息，再重试。实例重连或重新登录后，旧回复上下文可能失效，需要用户重新发消息。

### `state.json` 损坏

先备份状态目录。确认不再需要旧游标和上下文后，可开启 `resetStateOnCorrupt`，让插件备份损坏文件并重建状态。

## 独立开发与验证

本插件独立安装、测试和构建，不依赖 workspace 组合命令。

```bash
npm install --ignore-scripts
npm run typecheck
npm test
npm run build
npm pack
```

- `npm run typecheck`：TypeScript 严格类型检查。
- `npm test`：运行 Node 测试，包含登录、状态、媒体、i18n 和 Console 生命周期回归测试。
- `npm run build`：生成 `lib/`（ESM、CJS、声明文件）和 `dist/`（Console 客户端）。
- `npm pack`：生成可安装 tarball，包内包含 `LICENSE`。

真实扫码验证仍需可用的微信 ClawBot、官方服务 provider 和管理员 Console。

## 许可证

MITNC-1.0（MIT + NO CLAUDE），版权归 **whaleforce**。完整条款以 [LICENSE](LICENSE) 为准。
