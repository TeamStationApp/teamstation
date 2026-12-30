import { after, before, beforeEach } from 'mocha'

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

/**
 * The next timer's or frame's id, one count for every clock: with one laid
 * over another, an id the first gave out names nothing of the other's.
 */
let nextId = FIRST_ID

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
  let on = true
  let turning = false
  let idle = 0
  const timers = new Map<number, Timer>()
  let frames = new Map<number, (time: number) => void>()
  /** When the next frame is drawn, once one was asked for; past once it is. */
  let frameAt = -Infinity

  /** The next thing due, a frame after the timers due with it. */
  const step = (): void => {
    let next: Timer | undefined
    for (const timer of timers.values())
      if (next == null || timer.at < next.at) next = timer
    if (next != null && (frames.size === 0 || next.at <= frameAt)) {
      now = Math.max(now, next.at)
      if (next.every == null) timers.delete(next.id)
      else next.at = now + next.every
      next.run(now)
      return
    }
    if (frames.size === 0) return
    now = frameAt
    frameAt = -Infinity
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
  const savedNow = Object.getOwnPropertyDescriptor(performance, 'now')
  const clearOf =
    (name: string) =>
    (id: unknown): void => {
      // One made before the clock was put in is the machine's, or that of a
      // clock it was put in over.
      if (!timers.delete(id as number))
        (saved.get(name) as (id: unknown) => void)(id)
    }
  const request = (run: (time: number) => void): number => {
    const id = nextId++
    // Kept until it is drawn or its time has passed: a wait that ends on that
    // very frame does not put it off, though it cancels all that was asked
    // for and asks again.
    if (now > frameAt)
      frameAt = began + (Math.floor((now - began) / FRAME_MS) + 1) * FRAME_MS
    frames.set(id, run)
    wake()
    return id
  }
  const cancel = (id: number): void => {
    if (!frames.delete(id))
      (saved.get('cancelAnimationFrame') as (id: number) => void)(id)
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
    // The clock's own `now` shadowed the prototype's, or that of a clock it
    // was put in over; this gives back whichever it was.
    if (savedNow == null) delete (performance as { now?: () => number }).now
    else Object.defineProperty(performance, 'now', savedNow)
    Date.now = wall
  }
}

/** The body each function `holdTimeout` made runs. */
const heldBodies = new WeakMap<Mocha.AsyncFunc, Mocha.AsyncFunc>()

/**
 * Has `test` fail when its body took its mocha timeout or longer by the clock
 * it ran on, which mocha's own timer, on the machine's clock, never sees. The
 * body ends first: one left running inside React's `act` would fail the tests
 * after it. A body that never ends is still mocha's to time out.
 */
export function holdTimeout(
  test: Pick<Mocha.Runnable, 'fn' | 'timeout'>
): void {
  const { fn } = test
  // One that takes `done` has no promise to wait for.
  if (fn == null || fn.length > 0) return
  // A retry can be given the held function: held again, it would keep the
  // first test's limit as well.
  const body = heldBodies.get(fn as Mocha.AsyncFunc) ?? (fn as Mocha.AsyncFunc)
  const held = async function (this: Mocha.Context): Promise<void> {
    test.fn = body
    const began = performance.now()
    await body.call(this)
    // Read now, for a test that sets its own as it runs.
    const ms = test.timeout()
    if (ms > 0 && performance.now() - began >= ms)
      throw new Error(`Timeout of ${ms}ms exceeded on the steady clock.`)
  }
  heldBodies.set(held, body)
  test.fn = held
}

/**
 * Runs the whole suite it is called in on a steady clock, hooks included. For
 * a test whose `afterEach` puts back a timer, a frame function or a clock it
 * saved as it ran: this clock is still on then, and comes off after it.
 * With `holdTimeouts`, each test is held to its mocha timeout on this clock.
 */
export function onSteadyClock({
  holdTimeouts = false
}: { holdTimeouts?: boolean } = {}): void {
  let restore: () => void
  before(function () {
    restore = installSteadyClock()
  })
  after(function () {
    restore()
  })
  if (holdTimeouts)
    beforeEach(function () {
      if (this.currentTest != null) holdTimeout(this.currentTest)
    })
}

/**
 * One test's body, run on a steady clock, which comes off as the body ends,
 * before any `afterEach`. The last clock put on must come off first: a frame
 * clock put in inside the body is restored inside it, and so is any timer,
 * frame function, `performance.now` or `Date.now` the body saved. Put back in
 * `afterEach` it would be this clock's, which has stopped, and time would
 * stand still for every test after. Such a test takes `onSteadyClock`.
 */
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
