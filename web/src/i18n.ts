import { useStore } from './store'

// App subscribes to config so language changes propagate without losing dialog state.
// Before login there is no config: use the language the server reports in /api/v1/auth.
export function isZh(): boolean {
  const state = useStore.getState()
  return (state.config?.language ?? state.authInfo?.language) === 'zh'
}

export function tr(english: string, chinese: string): string {
  return isZh() ? chinese : english
}
