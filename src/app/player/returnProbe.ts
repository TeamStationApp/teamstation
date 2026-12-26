/* A temporary probe build's reporting: the player's state as plain requests. */
let count = 0

export function sendProbe(
  source: string | null,
  kind: string,
  data: Record<string, unknown> = {}
): void {
  const origin = /^https?:\/\/[^/]+/.exec(source ?? '')?.[0]
  if (origin == null) return
  const words = Object.entries(data)
    .map(([key, value]) => `${key}~${String(value).replace(/[^\w.-]/g, '')}`)
    .join('_.')
  fetch(
    `${origin}/api/v1/return-probe/${++count}/${Date.now()}/${kind}/${words === '' ? '-' : words}`
  ).catch(() => undefined)
}

const round = (value: unknown): unknown =>
  typeof value === 'number' ? Math.round(value * 100) / 100 : value

/** What the handle believes, private fields too. */
export function handleState(handle: any): Record<string, unknown> {
  return {
    p: handle.props.paused,
    fl: handle.failed,
    t: round(handle.currentTime),
    raw: round(handle.time),
    rp: handle.reportedPlaying,
    ap: handle.actuallyPlaying,
    bf: handle.buffering,
    ov: handle.over,
    sk: handle.seeking,
    rs: handle.readyState,
    int: handle.interrupted,
    lo: round(handle.leftOffSec),
    ext: handle.external,
    oos: handle.outOfSight,
    be: round(handle.bufferedEnd)
  }
}
