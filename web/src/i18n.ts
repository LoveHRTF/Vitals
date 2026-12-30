import { useStore } from './store'

// App subscribes to config so language changes propagate without losing dialog state.
export function tr(english: string, chinese: string): string {
  return useStore.getState().config?.language === 'zh' ? chinese : english
}
