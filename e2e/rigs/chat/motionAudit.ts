/**
 * Each state change a scenario makes, watched for a snap: on the web through
 * `checkMotion`, which samples every animation frame, and on a phone through
 * Mason's recording of the screen, one a step. A change names the milestone
 * whose commit eases it. A flagged change fails the run only when that
 * milestone is gated; otherwise it is written down, as the audit of what
 * snaps.
 */
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import {
  checkMotion,
  type MotionFlag,
  type MotionReport
} from '../../core/motion'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import {
  eachGrayFrame,
  frameTimes,
  recordScreen,
  videoSize
} from '../../core/video'
import type { ChatDevice } from './messageLinkUi'

/**
 * The commits that ease the changes, in order: 1 the composer band and what
 * floats over the history, 2 the history and its bubbles, 3 the history held
 * while the engine reads it again.
 */
export type EasedBy = 1 | 2 | 3

/**
 * Changes eased by a commit up to this one must move: a snap fails the run.
 * Those after it, and all of them at 0, are only recorded.
 */
export const GATED_THROUGH: 0 | EasedBy = 0

export interface AuditRow {
  step: string
  change: string
  easedBy: EasedBy
  gated: boolean
  /**
   * `moves` and `snaps` are what was measured; `unseen` is a change nothing
   * sampled, which proves neither.
   */
  verdict: 'moves' | 'snaps' | 'unseen'
  detail: string[]
  /** Flags in the same frames that another change owns (`ownFlags`). */
  beside?: string[]
}

export interface ChangeOptions {
  /** How long the page may take to come to rest. */
  maxMs?: number
  /** The change's own elements: a flag that names none of them is beside it. */
  about?: RegExp
  /** It is made from a message's menu, whose own coming and going is not judged. */
  menu?: boolean
  /**
   * On a phone another app's screen comes and goes in the same recording (the
   * photo picker), so there it is recorded and never gated.
   */
  pickerOnPhone?: boolean
}

/** A row's actions follow the pointer that makes the change. */
const HOVER = /^(Reply|↩|mood|more|•••|Send an emoji|More message actions)(:|$)/
/** What a message's menu draws; it is eased with the message menu itself. */
const MENU =
  /^(Message from |Message actions|settings-pill-button|\[(dialog|menu)\]|(Pin|Unpin|Edit|Delete|Delete for everyone|Report|Report and Block|Block|Copy|Copy text|Cancel|add|＋|\p{Extended_Pictographic}️?)(:|$)|React )/u
/** What may move sideways in the composer band. */
const COMPOSER =
  /^(chat-(composer|send|attachment|draft|link-preview|dismiss)|Emoji|mood|send|Attach|Remove |.*\.(jpg|txt|mp4)|https?:)/

/**
 * The flags a change answers for. The composer band and what floats over the
 * history (1) move nothing sideways but the composer's own row: a bubble that
 * changes width in the same frames, as its pinned mark comes, is the
 * history's (2).
 */
export function ownFlags(
  flags: MotionFlag[],
  easedBy: EasedBy,
  options: ChangeOptions
): MotionFlag[] {
  return flags.filter(flag => {
    const { elements, edge } = flag
    if (easedBy !== 1) return true
    if (elements.every(name => HOVER.test(name))) return false
    if (options.menu === true && elements.every(name => MENU.test(name)))
      return false
    if (elements.every(name => /^Pinned message(:|$)/.test(name))) return false
    // What is typed or sent is the change's cause, or the history's own.
    if (elements.every(name => /^chat-composer(:|$)/.test(name)))
      return flag.kind !== 'swap'
    if (
      flag.kind.startsWith('pop') &&
      elements.every(name => /^chat-(message|bubble|avatar)/.test(name))
    )
      return false
    if (
      (edge === 'left' || edge === 'right') &&
      !elements.some(name => COMPOSER.test(name))
    )
      return false
    return (
      options.about == null || elements.some(name => options.about!.test(name))
    )
  })
}

/** A pause after a phone's change, so its last frame is at rest. */
const REST_MS = 1000
/** A mean luma change below this is a recording's own noise. */
const NOISE = 0.04
/** A frame beside the largest change that carries this much of it eases it. */
const EASED_SHARE = 0.2

/**
 * How a change looks in a recording, from the mean luma difference of each
 * frame to the one before it. An eased move spreads over neighbouring frames,
 * so the frames beside its largest step carry a good part of it; a snap is
 * one large step with next to nothing on either side. It is coarse: two parts
 * that change at once are read as one, so a snap beside a scroll or a keyboard
 * is not found here. The recording itself is the evidence there.
 */
export function verdictOf(steps: number[]): {
  verdict: AuditRow['verdict']
  detail: string
} {
  const largest = Math.max(0, ...steps)
  if (largest < NOISE)
    return { verdict: 'unseen', detail: 'nothing on the screen changed' }
  const at = steps.indexOf(largest)
  const beside = Math.max(steps[at - 1] ?? 0, steps[at + 1] ?? 0)
  const share = beside / largest
  return {
    verdict: share < EASED_SHARE ? 'snaps' : 'moves',
    detail: `the largest step is ${largest.toFixed(1)} and the larger one beside it ${beside.toFixed(1)}`
  }
}

interface PhoneChange {
  change: string
  easedBy: EasedBy
  gateable: boolean
  from: number
  to: number
}

export class MotionAudit {
  readonly rows: AuditRow[] = []
  readonly failures: string[] = []
  private readonly entered = new Set<string>()
  private readonly pending: PhoneChange[] = []
  private current = ''

  constructor(
    private readonly on: {
      ctx: HarnessContext
      m: ChatDevice
      web: WebSession | undefined
      reduced: boolean
      /** Names this pass's files, as `390` or `ios`. */
      pass: string
    }
  ) {}

  /**
   * One numbered step. A step that could not be carried out is kept as a
   * failure and the next one still runs: each opens the conversation it
   * uses, so one page's trouble does not hide the rest of the audit.
   */
  async step(name: string, body: () => Promise<void>): Promise<void> {
    const { ctx, m, web, pass } = this.on
    this.current = name
    const label = `${pass}-${name}`
    try {
      if (web != null) {
        await body()
        return
      }
      const { file, startedAtMs } = await recordScreen(
        m as never,
        ctx.runDir,
        label,
        body
      )
      await this.judgeRecording(file, startedAtMs)
    } catch (error) {
      // What the target cannot do blocks the scenario, never one step of it.
      if (error instanceof BlockedError) throw error
      this.failures.push(`${label}: ${String(error).slice(0, 600)}`)
      console.error(
        `${label} could not be carried out: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
      )
      writeFileSync(
        ctx.artifact(`${label}-failed.png`),
        await m.screenshot().catch(() => Buffer.alloc(0))
      )
    } finally {
      this.pending.length = 0
      this.write()
    }
  }

  /** Makes one change and says how it looked. */
  async change(
    change: string,
    easedBy: EasedBy,
    act: () => Promise<unknown>,
    options: ChangeOptions = {}
  ): Promise<void> {
    const { ctx, web, reduced, pass } = this.on
    if (web == null) {
      await delay(250)
      const from = Date.now()
      await act()
      await delay(REST_MS)
      this.pending.push({
        change,
        easedBy,
        gateable: options.pickerOnPhone !== true,
        from,
        to: Date.now()
      })
      return
    }
    const report: MotionReport = await checkMotion(
      web.page,
      `${pass}-${this.current}-${change}`,
      act,
      {
        dir: ctx.runDir,
        reducedMotion: reduced,
        entered: this.entered,
        maxMs: options.maxMs ?? 6000
      }
    )
    const own = ownFlags(report.flags, easedBy, options)
    const said = (flag: MotionFlag): string => `${flag.kind}: ${flag.detail}`
    this.add(
      change,
      easedBy,
      !report.changed ? 'unseen' : own.length > 0 ? 'snaps' : 'moves',
      own.map(said),
      report.flags.filter(flag => !own.includes(flag)).map(said)
    )
  }

  /**
   * A line of the audit read some other way: a measurement that must hold,
   * said as a sentence when it does not.
   */
  hold(change: string, easedBy: EasedBy, problems: string[]): void {
    this.add(change, easedBy, problems.length > 0 ? 'snaps' : 'moves', problems)
  }

  /** Throws for what is gated and what could not be carried out. */
  finish(): void {
    this.write()
    const wrong = this.rows
      .filter(
        row =>
          row.gated &&
          (row.verdict === 'snaps' ||
            // Too small a change for a whole recording's mean, such as a
            // digit, is not found on a phone: it is written down as unseen.
            (row.verdict === 'unseen' && this.on.web != null))
      )
      .map(
        row =>
          `${row.step} ${row.change} ${row.verdict}: ${row.detail.join('; ')}`
      )
    if (wrong.length + this.failures.length === 0) return
    throw new Error(
      [
        ...(wrong.length === 0
          ? []
          : [`${wrong.length} change(s) that must move:`, ...wrong]),
        ...(this.failures.length === 0
          ? []
          : [
              `${this.failures.length} step(s) not carried out:`,
              ...this.failures
            ])
      ].join('\n')
    )
  }

  private add(
    change: string,
    easedBy: EasedBy,
    verdict: AuditRow['verdict'],
    detail: string[],
    beside: string[] = [],
    gateable = true
  ): void {
    this.rows.push({
      step: this.current,
      change,
      easedBy,
      gated: gateable && easedBy <= GATED_THROUGH,
      verdict,
      detail,
      ...(beside.length === 0 ? {} : { beside })
    })
  }

  /** Every frame against the one before it, below the clock and the battery. */
  private async judgeRecording(
    file: string,
    startedAtMs: number
  ): Promise<void> {
    if (this.pending.length === 0) return
    const size = videoSize(file)
    const top = Math.round(size.height * 0.06) * size.width
    const times = frameTimes(file)
    const steps: number[] = []
    let before: Uint8Array | undefined
    await eachGrayFrame(file, size, ({ data }) => {
      let sum = 0
      let count = 0
      if (before != null)
        // Every seventh pixel: a phone's frame has millions.
        for (let i = top; i < data.length; i += 7) {
          sum += Math.abs(data[i] - before[i])
          count++
        }
      steps.push(count === 0 ? 0 : sum / count)
      before = data.slice()
    })
    for (const { change, easedBy, gateable, from, to } of this.pending) {
      const [start, end] = [from, to].map(at => (at - startedAtMs) / 1000)
      const { verdict, detail } = verdictOf(
        steps.filter((_, i) => times[i] >= start && times[i] <= end)
      )
      this.add(
        change,
        easedBy,
        verdict,
        [
          `${detail}, ${start.toFixed(1)} s to ${end.toFixed(1)} s of ${file.split('/').at(-1)}`
        ],
        [],
        gateable
      )
    }
  }

  private write(): void {
    writeFileSync(
      this.on.ctx.artifact(`${this.on.pass}-motion-audit.json`),
      JSON.stringify(
        {
          pass: this.on.pass,
          reducedMotion: this.on.reduced,
          gatedThrough: GATED_THROUGH,
          rows: this.rows,
          failures: this.failures
        },
        null,
        2
      )
    )
  }
}

/** Watches a page for words nobody may see, on every animation frame. */
export async function watchForWords(
  page: WebSession['page'],
  words: string[]
): Promise<() => Promise<Array<{ at: number; words: string; how: string }>>> {
  await page.evaluate(hidden => {
    const seen: Array<{ at: number; words: string; how: string }> = []
    const started = performance.now()
    const shown = (node: Element): boolean => {
      for (let at: Element | null = node; at !== null; at = at.parentElement) {
        const style = getComputedStyle(at)
        if (Number(style.opacity) === 0 || style.visibility === 'hidden')
          return false
      }
      const box = node.getBoundingClientRect()
      return box.width > 0 && box.height > 0
    }
    const state = { on: true, seen }
    Object.assign(window, { hiddenWordsWatch: state })
    const look = (): void => {
      if (!state.on) return
      const at = Math.round(performance.now() - started)
      const walk = document.createTreeWalker(document.body, 4)
      while (walk.nextNode() !== null) {
        const text = walk.currentNode.textContent
        const parent = walk.currentNode.parentElement
        if (text === null || parent === null) continue
        for (const word of hidden)
          if (text.includes(word) && shown(parent))
            seen.push({ at, words: word, how: 'drawn' })
      }
      for (const node of Array.from(document.querySelectorAll('[aria-label]')))
        for (const word of hidden)
          if (
            node.getAttribute('aria-label')!.includes(word) &&
            node.closest('[aria-hidden="true"]') === null
          )
            seen.push({ at, words: word, how: 'label' })
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, words)
  return async () =>
    await page.evaluate(() => {
      const state = (
        window as unknown as {
          hiddenWordsWatch: {
            on: boolean
            seen: Array<{ at: number; words: string; how: string }>
          }
        }
      ).hiddenWordsWatch
      state.on = false
      return state.seen
    })
}
