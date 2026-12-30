// 缺数据的地方不连线。
// 历史序列是一串 (时间, 值)；App 没开、睡眠、采不到的时候那一段就没有点。画线时如果把前后两个点直接连起来，
// 图上会多出一根横跨整段空白的直线（前后数值差得多时就是一根斜插下去的线），看着像真有数据。
// 这里按采样间隔判断哪里是缺口，画线的地方在缺口处断开。

/** 相邻两点隔多久算缺口：正常采样间隔（相邻间隔的中位数）的 3 倍，并且至少多出 2 秒。点太少时不判。 */
export function gapThreshold(times: number[]): number {
  if (times.length < 3) return Infinity
  const steps: number[] = []
  for (let i = 1; i < times.length; i++) steps.push(times[i] - times[i - 1])
  steps.sort((a, b) => a - b)
  const median = steps[Math.floor(steps.length / 2)]
  return Math.max(median * 3, median + 2)
}

/** 把按时间排好的点切成连续的几段，缺口处断开 */
export function splitAtGaps<P extends { t: number }>(points: P[]): P[][] {
  if (points.length === 0) return []
  const limit = gapThreshold(points.map((p) => p.t))
  const runs: P[][] = [[points[0]]]
  for (let i = 1; i < points.length; i++) {
    if (points[i].t - points[i - 1].t > limit) runs.push([])
    runs[runs.length - 1].push(points[i])
  }
  return runs
}
