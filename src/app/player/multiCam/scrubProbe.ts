// TEMPORARY PROBE (paul/gameTimelineAlignmentScrubProbe only, never merged):
// what the grid's press and controls did, for the iPhone scrub run to read
// from the accessibility tree.
const events: string[] = []
let renders = 0
let watchdogMs = 0

export function probe(what: string): void {
  events.push(`${Date.now() % 10_000_000} ${what}`)
  if (events.length > 120) events.shift()
}

export function probeRender(): void {
  renders += 1
}

export function probeWatchdog(ms: number): void {
  watchdogMs = Math.max(watchdogMs, ms)
}

export function probeText(): string {
  return events.join(' | ')
}

// The JS thread's lateness, every 5 s: the worst wait past 100 ms, the
// renders of the grid and the slowest watchdog look in that window.
let last = Date.now()
let worst = 0
let windowStart = Date.now()
setInterval(() => {
  const now = Date.now()
  worst = Math.max(worst, now - last - 100)
  last = now
  if (now - windowStart < 5000) return
  probe(`win lag=${worst} r=${renders} wd=${Math.round(watchdogMs)}`)
  worst = 0
  renders = 0
  watchdogMs = 0
  windowStart = now
}, 100)
