/**
 * NEVER TO BE MERGED. Names what React draws while a card closes on a phone.
 * Imported before React Native, so that its renderer finds the hook. Times are
 * `Date.now()`, which the thread that draws reads as well.
 */
interface Fiber {
  flags: number
  type: unknown
  child: Fiber | null
  sibling: Fiber | null
  alternate: Fiber | null
}

const commits: Array<{ at: number; names: string }> = []
let began = 0
let told: ((text: string) => void) | undefined

function nameOf(type: any): string {
  const inner = type?.type ?? type?.render ?? type
  return type?.displayName ?? inner?.displayName ?? inner?.name ?? '?'
}

/** The components this commit drew again, most drawn first. */
function drawnIn(root: Fiber): string {
  const counts = new Map<string, number>()
  const stack: Fiber[] = [root]
  while (stack.length > 0) {
    const fiber = stack.pop()!
    const isPart =
      typeof fiber.type === 'function' ||
      (typeof fiber.type === 'object' && fiber.type != null)
    if (isPart && (fiber.flags & 1) !== 0) {
      const name = (fiber.alternate == null ? '+' : '') + nameOf(fiber.type)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    if (fiber.sibling != null) stack.push(fiber.sibling)
    // The same child as before: nothing under it was drawn.
    if (fiber.child != null && fiber.child !== fiber.alternate?.child)
      stack.push(fiber.child)
  }
  // The first ones named are the highest in the tree.
  return (
    [...counts]
      .slice(0, 14)
      .map(([name, count]) => `${name}x${count}`)
      .join(',') + ` (${counts.size})`
  )
}

;(globalThis as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  isDisabled: false,
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
    if (began === 0) return
    const at = Date.now()
    commits.push({ at, names: drawnIn(root.current) })
  },
  onCommitFiberUnmount: () => {},
  onPostCommitFiberRoot: () => {},
  onScheduleFiberRoot: () => {},
  setStrictMode: () => {}
}

/** A card starts to close: listen from now, and tell once all is still. */
export function closing(): void {
  began = Date.now()
  commits.length = 0
  frames = ''
  setTimeout(() => {
    const said = commits.map(({ at, names }) => `C${at - began}:${names}`)
    const from = began
    began = 0
    told?.(`PROBE ${from} | ${said.join(' ; ')} | ${frames} | ${beats}`)
  }, 2500)
}

let beats = ''
/** The pauses of the thread that draws, from the press on, longer than two frames. */
export function beat(pressed: number, gaps: number[]): void {
  const out: string[] = []
  for (let i = 0; i < gaps.length; i += 2)
    out.push(`${gaps[i] - pressed}+${gaps[i + 1]}`)
  beats = `P ${pressed} gaps ${out.join(' ')}`
}

let frames = ''
/** What the thread that draws played: when, and the height it gave. */
export function played(log: number[]): void {
  const out: string[] = []
  for (let i = 0; i < log.length; i += 2)
    out.push(`${log[i] - began}=${Math.round(log[i + 1])}`)
  frames = `F ${out.join(' ')}`
}

export function onTold(tell: (text: string) => void): void {
  told = tell
}
