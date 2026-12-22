/** What one change was flagged for, on one element. */
export interface MotionFinding {
  pass: 'moving' | 'reduced'
  /** The change, as the scenario names it. */
  label: string
  /** The kind of flag, or `still` for a change no frame saw. */
  kind: string
  element: string
  detail: string
}

/** The run's own marks in a name (a world's nonce), which differ each time. */
const NONCE = /\b(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/g

const keyOf = ({ pass, label, kind, element }: MotionFinding): string =>
  [pass, label, kind, element.replace(NONCE, '*')].join('\n')

/**
 * What was found both times a scenario ran. A change that snaps does so
 * every time; one that only looked so, because a busy page drew its frames
 * too far apart to show its fade, is not caught at the same place again.
 */
export function foundTwice(
  first: MotionFinding[],
  second: MotionFinding[]
): MotionFinding[] {
  const again = new Set(second.map(keyOf))
  return first.filter(finding => again.has(keyOf(finding)))
}
