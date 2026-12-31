import { useStore } from './store'

// App subscribes to config so language changes propagate without losing dialog state.
// 登录前还没有配置：用服务端在 /api/v1/auth 里告诉的语言。
export function isZh(): boolean {
  const state = useStore.getState()
  return (state.config?.language ?? state.authInfo?.language) === 'zh'
}

export function tr(english: string, chinese: string): string {
  return isZh() ? chinese : english
}
