import { useStore } from './store'
import type { Language } from './types'
import { translations } from './translations'

export function currentLanguage(): Language {
  const { config, authInfo } = useStore.getState()
  return config?.language ?? authInfo?.language ?? 'en'
}

export function locale(lang = currentLanguage()) {
  return lang === 'zh' ? 'zh-CN' : lang === 'en' ? 'en-US' : lang
}

// The two original languages are inline. Look up the template before inserting device data.
export function tr(english: string, chinese: string, ...args: (string | number)[]): string {
  const lang = currentLanguage()
  const template = lang === 'en' ? english : lang === 'zh' ? chinese : translations[english]?.[lang] ?? english
  return args.length ? template.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])) : template
}

export function coreCount(n: number) {
  return n === 1 ? tr('1 core', '1 核') : tr('{0} cores', '{0} 核', n)
}
