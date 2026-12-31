import { appendFileSync, readFileSync } from 'node:fs'

import { expect } from 'chai'

import { MOTION_FRAMES_GAP, pageFor } from '../core/masonGap'
import {
  type Accepted,
  checkMotion,
  type MotionReport,
  type MotionSamples
} from '../core/motion'
import type { HarnessContext, WebSession } from '../core/spec'
import { recordPage } from '../core/video'
import { opposedEases } from './opposedEases'

/**
 * A signed-in browser whose state changes are wrapped in `checkMotion`, for the
 * scenarios that prove them.
 */

/** A signed-in browser and the motion checks run in it. */
export interface Session {
  ctx: HarnessContext
  web: WebSession
  reports: MotionReport[]
  /** Whether each change is checked, or only made; checked when not given. */
  checked?: boolean
  /** Being filmed: its changes play and settle, and are not checked. */
  filming?: boolean
}

/**
 * A browser of `size`, taking touches with `touch`, signed in as `role`. With
 * `observeNetwork` the scenario can answer the page's requests itself. The
 * checks need the puppeteer page, so a mesh browser's row is Blocked here,
 * naming the gap, before any step is taken.
 */
export async function session(
  ctx: HarnessContext,
  role: string,
  size: { width: number; height: number },
  /** A phone's screen: touches, and a mobile page. */
  touch = false,
  observeNetwork = false
): Promise<Session> {
  const web = await ctx.browser(size, {
    ...(touch ? { touch: size } : {}),
    ...(observeNetwork ? { observeNetwork } : {})
  })
  const s = sessionOf(ctx, web)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, web.m)
  return s
}

/**
 * The motion session of a browser a scenario opened itself. A mesh browser's
 * row is Blocked here, before its changes are made, as `session` does.
 */
export function sessionOf(ctx: HarnessContext, web: WebSession): Session {
  pageFor(web, MOTION_FRAMES_GAP)
  return { ctx, web, reports: [] }
}

export interface MotionOptions {
  settledOk?: boolean
  settleMs?: number
  /**
   * A block (by test id) whose own height eases against that of a row above
   * it: a small jump of its bottom that only the two together make
   * (`opposedEases`) is dropped. Every other flag stands.
   */
  opposed?: string
}

/**
 * Wraps a state change in `checkMotion`: its report, and its strip (drawn
 * even when clean, as the change's proof), in the run's `motion` directory.
 * A flag is kept for `motionClean` to judge at the end, so one run records
 * every change. A page that is never still, as a build's log is, gives
 * `settleMs`: how long to wait for it before the change and after.
 */
export async function motion(
  s: Session,
  label: string,
  act: () => Promise<unknown>,
  ignore: Accepted[] = [],
  options: MotionOptions = {}
): Promise<MotionReport | undefined> {
  if (s.filming === true) {
    await act()
    await new Promise(resolve => setTimeout(resolve, FILM_SETTLE_MS))
    return undefined
  }
  return await overlayScrollbars(
    s.web,
    async () => await checked(s, label, act, ignore, options)
  )
}

/**
 * Wraps typing in a table's cell in two checks, as each can move the page its
 * own way: `open` opens the cell, and `leave` types in it and leaves it.
 */
export async function openedThenLeft(
  s: Session,
  label: string,
  open: () => Promise<unknown>,
  leave: () => Promise<unknown>,
  ignore: Accepted[] = [],
  options: MotionOptions = {}
): Promise<void> {
  await motion(s, `${label}, cell opened`, open, ignore, options)
  // Drawing the check's strip takes the window's focus, which leaves the cell
  // and keeps it as it was: it is opened again.
  const stillOpen = await s.web.web.evaluate(
    () =>
      document.activeElement !== null &&
      document.activeElement.tagName === 'INPUT'
  )
  if (!stillOpen) await open()
  await motion(s, label, leave, ignore, options)
}

/**
 * Scrollbars overlay the page through `act`, as they do on a phone and a
 * Mac: a page that grows past the window there moves nothing, where the rig's
 * classic scrollbar would narrow every row by its width. Taken away again
 * after, so a later screenshot or golden sees the page as it is; one taken
 * inside `act` is pictured without scrollbars, as the Add People sheet's
 * `account-results` and the renamed division's `division-screen` are on
 * purpose. Scroll anchoring is off through it too, as
 * a phone's scroll view has none: Chromium would scroll the page by what
 * grows above the window.
 */
export async function overlayScrollbars<T>(
  web: WebSession,
  act: () => Promise<T>
): Promise<T> {
  await web.m.evalBrowserScript({
    script: `(function () {
    var style = document.createElement('style')
    style.id = 'e2e-overlay-scrollbars'
    style.textContent = '*{scrollbar-width:none;overflow-anchor:none}*::-webkit-scrollbar{display:none}'
    document.head.appendChild(style)
  })()`
  })
  // A few frames for the page to lay out without them.
  await new Promise(resolve => setTimeout(resolve, 100))
  try {
    return await act()
  } finally {
    await web.m.evalBrowserScript({
      script: `(function () {
      var style = document.getElementById('e2e-overlay-scrollbars')
      if (style) style.remove()
    })()`
    })
  }
}

async function checked(
  s: Session,
  label: string,
  act: () => Promise<unknown>,
  ignore: Accepted[],
  options: MotionOptions
): Promise<MotionReport> {
  const found = await checkMotion(
    pageFor(s.web, MOTION_FRAMES_GAP),
    label,
    act,
    {
      dir: s.ctx.artifact('motion'),
      stripAlways: true,
      ...(options.settleMs === undefined ? {} : { maxMs: options.settleMs }),
      // A sheet's modal is a transparent frame the size of the window, there
      // at once while its sheet slides and its scrim fades: nothing drawn
      // pops. The sheet's own motion is still checked.
      ignore: ['[dialog]', ...ignore]
    }
  )
  const report = withoutOpposed(s, found, options.opposed)
  s.reports.push(
    options.settledOk === true ? { ...report, changed: true } : report
  )
  return report
}

/**
 * The report without the small jumps of `block`'s bottom that two opposed
 * eases make (`MotionOptions.opposed`), each written to `motion-pushed.log`
 * with its size.
 */
function withoutOpposed(
  s: Session,
  report: MotionReport,
  block: string | undefined
): MotionReport {
  if (block === undefined || report.flags.length === 0) return report
  const { samples }: { samples: MotionSamples } = JSON.parse(
    readFileSync(report.report, 'utf8')
  )
  const opposed = opposedEases(report.flags, samples, block)
  if (opposed.length === 0) return report
  appendFileSync(
    s.ctx.artifact('motion-pushed.log'),
    `${report.label}: ${block} opens or closes against the row above it\n` +
      opposed.map(({ detail }) => `  ${detail}\n`).join('')
  )
  return {
    ...report,
    flags: report.flags.filter(flag => !opposed.includes(flag))
  }
}

/** No motion check of the session flagged anything, and each saw its change. */
export function motionClean(s: Session): void {
  const flagged = s.reports.filter(report => report.flags.length > 0)
  expect(
    flagged.map(
      report =>
        `${report.label}: ${report.flags.map(flag => flag.detail).join('; ')}`
    ),
    'motion flags'
  ).deep.equals([])
  const unseen = s.reports.filter(report => !report.changed)
  expect(
    unseen.map(report => report.label),
    'motion checks that saw no change'
  ).deep.equals([])
}

/** How long a filmed change is held once it was made: past its motion. */
const FILM_SETTLE_MS = 900

/**
 * Films the page through `act` as the scenario's artifact `file`, whatever
 * `act` does. A browser that can't be filmed fails: the film is a proof. When
 * `act` failed too, its error is the one thrown, and the film's is noted
 * beside where the film would be. The
 * changes `motion` wraps are played without their checks, as filming slows
 * every frame the page draws: they are checked in a pass of their own.
 */
export async function filmed(
  s: Session,
  file: string,
  act: () => Promise<void>
): Promise<void> {
  const film = await recordPage(s.web, s.ctx.artifact(file))
  s.filming = true
  try {
    await act()
  } catch (error) {
    await film.stopAfterFailure()
    throw error
  } finally {
    s.filming = false
  }
  await film.stop()
}
