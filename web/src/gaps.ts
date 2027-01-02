// History has no points while the app is closed or asleep. A line joined across such a gap
// looks like real data, so charts break their lines where the sample interval shows a gap.

// The sampling interval is a setting (10 s at most) and one window can hold data from two settings,
// so spacing up to two of the longest intervals is ordinary sampling, never a gap.
const ORDINARY = 2 * 10 + 2

/** Seconds between neighbours that count as a gap: 3× the median interval, at least 2 s more, and more than ordinary sampling. Infinity with fewer than 3 points. */
export function gapThreshold(times: number[]): number {
  if (times.length < 3) return Infinity
  const steps: number[] = []
  for (let i = 1; i < times.length; i++) steps.push(times[i] - times[i - 1])
  steps.sort((a, b) => a - b)
  const median = steps[Math.floor(steps.length / 2)]
  return Math.max(median * 3, median + 2, ORDINARY)
}

export function splitAtGaps<P extends { t: number }>(points: P[]): P[][] {
  if (points.length === 0) return []
  // Most windows are continuous. Only compute the median when a gap is possible.
  if (!points.some((p, i) => i > 0 && p.t - points[i - 1].t > ORDINARY)) return [points]
  const limit = gapThreshold(points.map((p) => p.t))
  const runs: P[][] = [[points[0]]]
  for (let i = 1; i < points.length; i++) {
    if (points[i].t - points[i - 1].t > limit) runs.push([])
    runs[runs.length - 1].push(points[i])
  }
  return runs
}
