export interface Credentials {
  token: string
  accountId: string
  baseUrl: string
  userId?: string
}

export interface MediaRef {
  encrypt_query_param?: string
  aes_key?: string
  full_url?: string
  encrypt_type?: number
}

export interface MessageItem {
  type?: number
  text_item?: { text?: string }
  image_item?: {
    media?: MediaRef
    aeskey?: string
    mid_size?: number
    thumb_media?: MediaRef
  }
  voice_item?: {
    media?: MediaRef
    text?: string
    encode_type?: number
    sample_rate?: number
    playtime?: number
  }
  file_item?: {
    media?: MediaRef
    file_name?: string
    md5?: string
    len?: string
  }
  video_item?: {
    media?: MediaRef
    video_size?: number
    play_length?: number
    thumb_media?: MediaRef
  }
  ref_msg?: {
    title?: string
    svr_id?: string
    message_item?: MessageItem
  }
  msg_id?: string
  create_time_ms?: number
  update_time_ms?: number
  is_completed?: boolean
}

/** 根据实际携带的 payload 判断媒体类型，兼容服务端返回的非标准 type（如 8 携带 image_item）。 */
export function itemKind(item: MessageItem): number {
  if (item.image_item) return 2
  if (item.voice_item) return 3
  if (item.file_item) return 4
  if (item.video_item) return 5
  return item.type || 0
}

export interface IncomingMessage {
  seq?: string | number
  message_id?: string | number
  from_user_id?: string
  to_user_id?: string
  client_id?: string
  create_time_ms?: number
  update_time_ms?: number
  delete_time_ms?: number
  session_id?: string
  group_id?: string
  message_type?: number
  message_state?: number
  item_list?: MessageItem[]
  context_token?: string
  run_id?: string
}

export interface UpdatesResponse {
  ret?: number
  errcode?: number
  errmsg?: string
  msgs?: IncomingMessage[]
  get_updates_buf?: string
  longpolling_timeout_ms?: number
}

export interface QRCodeResponse {
  qrcode: string
  qrcode_img_content: string
}

export interface QRStatusResponse {
  status: string
  bot_token?: string
  ilink_bot_id?: string
  ilink_user_id?: string
  baseurl?: string
  redirect_host?: string
}

export interface UploadUrlRequest {
  filekey: string
  media_type: 1 | 2 | 3 | 4
  to_user_id: string
  rawsize: number
  rawfilemd5: string
  filesize: number
  no_need_thumb?: boolean
  aeskey: string
}

export interface UploadUrlResponse {
  upload_param?: string
  thumb_upload_param?: string
  upload_full_url?: string
  ret?: number
  errmsg?: string
}

export interface SendMessageResponse {
  ret?: number
  errmsg?: string
  message_id?: string | number
}
