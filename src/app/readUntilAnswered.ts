import { isTransient } from '../common/errors'
import { backoffDelay, type RejoinClock } from './player/liveRejoin'
import { FIRST_WAIT_MS, JITTER, rateLimitWait, realClock } from './retryRead'

/** The longest wait between two tries, before its jitter. */
const LONGEST_WAIT_MS = 30_000

export interface ReadUntilAnsweredOptions {
  /** The timer the waits run on, replaceable in a test. */
  clock?: RejoinClock
  random?: () => number
}

/**
 * A screen's read, made again after a failure that may pass (`isTransient`)
 * until one is answered: after 1, 2, 4, 8, 16 and then every 30 seconds, each
 * wait up to a fifth longer. While reads are answered it sets no timer. A
 * refusal is an answer: nothing is asked again.
 *
 * It arms nothing before `start` or after `stop`, and holds a retry while
 * paused.
 */
export class ReadUntilAnswered {
  private readonly load: () => Promise<void>
  private readonly clock: RejoinClock
  private readonly random: () => number
  /** The newest read: only its outcome counts. */
  private newest = 0
  /** Waits set since a whole read was last answered. */
  private waits = 0
  /** A retry is to be made: its timer runs, but for while it is paused. */
  private owed = false
  private timer: unknown
  private started = false
  private paused = false

  /** `load` is the screen's whole read, which throws when it fails. */
  constructor(
    load: () => Promise<void>,
    { clock = realClock, random = Math.random }: ReadUntilAnsweredOptions = {}
  ) {
    this.load = load
    this.clock = clock
    this.random = random
  }

  /** Reads now, in place of a retry waiting or owed. Never rejects. */
  async read(): Promise<void> {
    this.drop()
    const reading = ++this.newest
    try {
      await this.load()
      // A retry `failed` set while this ran stays: that failure may be newer
      // than this answer.
      if (reading === this.newest) this.waits = 0
    } catch (error) {
      if (reading !== this.newest) return
      if (isTransient(error)) this.owe(error)
      else this.drop()
    }
  }

  /**
   * A part of the read, made by another way, failed. A refusal of it says
   * nothing of the whole, so a retry already owed is still made.
   */
  failed(error: unknown): void {
    if (isTransient(error)) this.owe(error)
  }

  /** Out of sight: nothing is asked, and a retry owed is kept for later. */
  pause(): void {
    this.paused = true
    this.clear()
  }

  /**
   * In sight again: a retry owed waits the first wait, so that a read the
   * screen makes for itself as it returns takes its place.
   */
  resume(): void {
    if (!this.paused) return
    this.paused = false
    if (this.owed) this.arm(FIRST_WAIT_MS)
  }

  start(): void {
    this.started = true
  }

  /** Gone: whatever is still on its way sets no timer. */
  stop(): void {
    this.started = false
    this.drop()
  }

  private owe(error: unknown): void {
    if (!this.started || this.owed) return
    this.owed = true
    if (this.paused) return
    const wait = backoffDelay(
      this.waits,
      FIRST_WAIT_MS,
      LONGEST_WAIT_MS,
      Infinity
    )!
    this.waits += 1
    this.arm(Math.max(wait, rateLimitWait(error)))
  }

  private arm(least: number): void {
    this.timer = this.clock.setTimeout(
      () => {
        this.timer = undefined
        this.read().catch(() => undefined)
      },
      least * (1 + this.random() * JITTER)
    )
  }

  private drop(): void {
    this.owed = false
    this.clear()
  }

  private clear(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer)
    this.timer = undefined
  }
}
