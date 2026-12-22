import { writeFileSync } from 'node:fs'

import { MotionError, type MotionPage } from '../../core/motion'
import type { HarnessContext } from '../../core/spec'
import { type SampleOptions, sampleStep } from './motionSteps'

/** What one change of a walk came to. */
export interface WalkedChange {
  label: string
  result: 'clean' | 'flagged' | 'not reached'
  /** How many frames judged it. */
  frames?: number
  /** What its frames showed wrong, or what kept it from being made. */
  why?: string[]
  report?: string
}

type SampleTarget = Pick<HarnessContext, 'artifact'>

/**
 * A walk over many changes that goes on past one that is flagged, or that
 * could not be made, and says at its end all that was wrong: one fault does
 * not hide the next.
 */
export class MotionWalk {
  readonly changes: WalkedChange[] = []

  constructor(
    private readonly ctx: SampleTarget,
    private readonly page: () => MotionPage,
    private readonly sample = sampleStep
  ) {}

  /** Makes one change, judged frame by frame. */
  async step(
    label: string,
    act: () => Promise<unknown>,
    options?: SampleOptions
  ): Promise<void> {
    try {
      const { frames, report } = await this.sample(
        this.ctx,
        this.page(),
        label,
        act,
        options
      )
      this.changes.push({ label, result: 'clean', frames, report })
    } catch (error) {
      // One not made leaves the page where the next cannot start from.
      if (!(error instanceof MotionError)) throw error
      const { flags, frames, report } = error.report
      const why = flags.map(flag => flag.detail)
      this.changes.push({ label, result: 'flagged', frames, why, report })
    }
  }

  /**
   * One part of the walk. Where a step of it cannot be made the rest of the
   * part is given up, and `again` brings the page to where the next starts.
   */
  async part(
    name: string,
    act: () => Promise<void>,
    again: () => Promise<void>
  ): Promise<void> {
    try {
      await act()
    } catch (error) {
      this.changes.push({
        label: name,
        result: 'not reached',
        why: [error instanceof Error ? error.message : String(error)]
      })
      await again()
    }
  }

  /** Keeps every change's result as the artifact `name`, and fails for any not clean. */
  finish(name: string): void {
    writeFileSync(
      this.ctx.artifact(name),
      JSON.stringify(this.changes, null, 2) + '\n'
    )
    const wrong = this.changes.filter(change => change.result !== 'clean')
    if (wrong.length > 0)
      throw new Error(
        wrong
          .map(({ label, result, why = [] }) =>
            [`${label}: ${result}`, ...why].join('; ')
          )
          .join('\n')
      )
  }
}
