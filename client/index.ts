import { Context, send, useConfig } from '@koishijs/client'
import { computed, defineComponent, h, inject, ref, type ComputedRef } from 'vue'
import { enUS, zhCN } from '../src/locales'

function createLoginButton(ctx: Context) {
  return defineComponent({
    setup() {
      const pluginName = inject<ComputedRef<string>>('plugin:name')
      const current = inject<ComputedRef<any>>('manager.settings.current')
      const config = useConfig()
      const busy = ref(false)
      const error = ref('')
      const visible = computed(() => pluginName?.value === 'koishi-plugin-adapter-wechat-clawbot')
      const instanceId = computed(() => {
        const value = current?.value
        return String(value?.config?.id || value?.id?.split?.(':')?.pop?.() || '')
      })
      const t = (key: string) => ctx.$i18n.i18n.global.t('wechat-clawbot.console.' + key)
      const readLocale = () => {
        const locale = String(config.value.locale || '').toLowerCase()
        if (locale.startsWith('zh')) return 'zh-CN'
        if (locale.startsWith('en')) return 'en-US'
        const browser = String(navigator.language || '').toLowerCase()
        if (browser.startsWith('zh')) return 'zh-CN'
        if (browser.startsWith('en')) return 'en-US'
        return ''
      }
      const click = async () => {
        busy.value = true
        error.value = ''
        const popup = window.open('about:blank', '_blank')
        try {
          const id = instanceId.value
          const result: any = await send(id ? 'wechat-clawbot/login/' + encodeURIComponent(id) : 'wechat-clawbot/login', { id, locale: readLocale() })
          if (!result?.url) throw new Error(t('openFailed'))
          if (popup) popup.location.href = result.url
          else window.location.href = result.url
        } catch (cause) {
          popup?.close()
          const detail = typeof cause === 'string' ? cause : String((cause as any)?.message || '')
          error.value = detail.replace(/^Error:\s*/, '').trim() || t('openFailed')
        } finally {
          busy.value = false
        }
      }
      return () => visible.value ? h('div', { style: { margin: '12px 0' } }, [
        h('button', {
          disabled: busy.value,
          onClick: click,
          style: { padding: '8px 14px', border: 0, borderRadius: '8px', background: '#07c160', color: '#fff', cursor: 'pointer' },
        }, busy.value ? t('preparing') : t('login')),
        error.value ? h('span', { style: { color: '#cf4545', marginLeft: '8px' } }, error.value) : null,
      ]) : null
    },
  })
}

export default (ctx: Context) => {
  ctx.$i18n.i18n.global.mergeLocaleMessage('zh-CN', zhCN)
  ctx.$i18n.i18n.global.mergeLocaleMessage('en-US', enUS)
  ctx.slot({ type: 'plugin-details', component: createLoginButton(ctx) })
}
