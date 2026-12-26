import { after, before } from 'mocha'

/** The time between two frames. */
const FRAME_MS = 16

/**
 * How many turns of the event loop pass with nothing of the clock's run
 * before it moves on: more than React takes to finish an `act`, so a test
 * that only draws reads the frame it drew, not a later one.
 */
const IDLE_TURNS = 6

/** Above any id Node gives its own timers, so neither clears the other's. */
const FIRST_ID = 1_000_000_000

interface Timer {
  id: number
  at: number
  every?: number
  run: (time: number) => void
}

/**
 * Has timers, animation frames, `performance.now` and `Date.now` follow a
 * clock that moves only from one of them to the next, and only once whatever
 * the last one started has finished. A test that waits 50 ms then looks at
 * the animation exactly 50 ms on, every frame before it drawn, however long
 * the machine stalls. The function returned puts the machine's own back.
 */
export function installSteadyClock(): () => void {
  const scope = globalThis as unknown as Record<string, unknown>
  const view = window as unknown as Record<string, unknown>
  const wall = Date.now
  // Whole milliseconds, so that every wait adds up exactly.
  const began = Math.ceil(performance.now())
  const beganWall = wall()
  let now = began
  let nextId = FIRST_ID
  let on = true
  let turning = false
  let idle = 0
  const timers = new Map<number, Timer>()
  let frames = new Map<number, (time: number) => void>()

  /** The next thing due, a frame after the timers due with it. */
  const step = (): void => {
    let next: Timer | undefined
    for (const timer of timers.values())
      if (next == null || timer.at < next.at) next = timer
    const frameAt =
      frames.size === 0
        ? Infinity
        : began + (Math.floor((now - began) / FRAME_MS) + 1) * FRAME_MS
    if (next != null && next.at <= frameAt) {
      now = Math.max(now, next.at)
      if (next.every == null) timers.delete(next.id)
      else next.at = now + next.every
      next.run(now)
      return
    }
    if (frameAt === Infinity) return
    now = frameAt
    const due = frames
    frames = new Map()
    for (const run of due.values()) run(now)
  }
  const turn = (): void => {
    setImmediate(() => {
      if (!on || (timers.size === 0 && frames.size === 0)) {
        turning = false
        return
      }
      if (idle > 0) {
        idle--
        turn()
        return
      }
      idle = IDLE_TURNS
      try {
        step()
      } finally {
        turn()
      }
    })
  }
  /** Something new is due: the wait for idle turns begins again. */
  const wake = (): void => {
    idle = IDLE_TURNS
    if (turning) return
    turning = true
    turn()
  }
  const add = (
    run: (...args: unknown[]) => void,
    ms: number | undefined,
    args: unknown[],
    repeats: boolean
  ): number => {
    const id = nextId++
    const wait = Math.max(1, Number(ms ?? 0))
    timers.set(id, {
      id,
      at: now + wait,
      every: repeats ? wait : undefined,
      run: () => {
        run(...args)
      }
    })
    wake()
    return id
  }

  const saved = new Map<string, unknown>()
  for (const name of [
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'requestAnimationFrame',
    'cancelAnimationFrame'
  ])
    saved.set(name, scope[name])
  const savedView = {
    request: view.requestAnimationFrame,
    cancel: view.cancelAnimationFrame
  }
  const clearOf =
    (name: string) =>
    (id: unknown): void => {
      // One made before the clock was put in is the machine's.
      if (typeof id === 'number' && id >= FIRST_ID) timers.delete(id)
      else (saved.get(name) as (id: unknown) => void)(id)
    }
  const request = (run: (time: number) => void): number => {
    const id = nextId++
    frames.set(id, run)
    wake()
    return id
  }
  const cancel = (id: number): void => {
    if (id >= FIRST_ID) frames.delete(id)
    else (saved.get('cancelAnimationFrame') as (id: number) => void)(id)
  }
  scope.setTimeout = (
    run: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => add(run, ms, args, false)
  scope.setInterval = (
    run: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => add(run, ms, args, true)
  scope.clearTimeout = clearOf('clearTimeout')
  scope.clearInterval = clearOf('clearInterval')
  scope.requestAnimationFrame = view.requestAnimationFrame = request
  scope.cancelAnimationFrame = view.cancelAnimationFrame = cancel
  performance.now = () => now
  Date.now = () => Math.round(beganWall + now - began)
  return () => {
    on = false
    for (const [name, own] of saved) scope[name] = own
    view.requestAnimationFrame = savedView.request
    view.cancelAnimationFrame = savedView.cancel
    // The clock's own `now` shadowed the prototype's; this uncovers it.
    delete (performance as { now?: () => number }).now
    Date.now = wall
  }
}

/** Runs the whole suite it is called in on a steady clock, hooks included. */
export function onSteadyClock(): void {
  let restore: () => void
  before(function () {
    restore = installSteadyClock()
  })
  after(function () {
    restore()
  })
}

/** One test's body, run on a steady clock. */
export function steadily(
  body: () => Promise<void>
): (this: Mocha.Context) => Promise<void> {
  return async function () {
    const restore = installSteadyClock()
    try {
      await body.call(this)
    } finally {
      restore()
    }
  }
}
