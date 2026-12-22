import { expect } from 'chai'

import { checkMotion, type MotionReport } from '../../core/motion'
import type { HarnessContext, WebSession } from '../../core/spec'
import { until } from '../people/creationWeb'

/**
 * State changes checked for motion, and the requests a scenario holds or
 * refuses to reach them, for the screens whose every change must move.
 */

/** Checks each change of one pass and keeps the reports, to judge at its end. */
export interface MotionPass {
  /**
   * Makes a change inside `checkMotion`; its strip is drawn even when it is
   * clean, as the change's proof. `ignore` names what changes at once by
   * design there: a name that is only read out, what a control draws of
   * itself, or what a sheet still covers.
   */
  moves: (
    label: string,
    act: () => Promise<unknown>,
    ignore?: Array<string | RegExp>
  ) => Promise<MotionReport>
  /**
   * No change was flagged, and each was seen: said of both passes once the
   * one with Reduce Motion, which comes second, has ended, so that what one
   * finds never keeps the other from being run.
   */
  clean: () => void
}

/** What each scenario's pass with motion found. */
const moving = new WeakMap<HarnessContext, string[]>()

/** The motion checks of one pass over a page, with motion or without. */
export function motionPass(
  ctx: HarnessContext,
  web: WebSession,
  reduced: boolean
): MotionPass {
  const reports: MotionReport[] = []
  // Scrollbars overlay the page and scroll anchoring is off, as on a phone:
  // a page that grows past the window moves nothing sideways.
  const overlay = async (on: boolean): Promise<void> => {
    await web.page.evaluate(
      (id: string, wanted: boolean) => {
        const old = document.getElementById(id)
        if (old !== null) old.remove()
        if (!wanted) return
        const style = document.createElement('style')
        style.id = id
        style.textContent =
          '*{scrollbar-width:none;overflow-anchor:none}*::-webkit-scrollbar{display:none}'
        document.head.appendChild(style)
      },
      'e2e-overlay-scrollbars',
      on
    )
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return {
    moves: async (label, act, ignore = []) => {
      await overlay(true)
      try {
        const report = await checkMotion(
          web.page,
          reduced ? `${label}-reduced` : label,
          act,
          {
            dir: ctx.artifact('motion'),
            reducedMotion: reduced,
            stripAlways: true,
            // A dialog's modal is a transparent frame the size of the window,
            // there at once while what it holds fades or slides.
            ignore: ['[dialog]', ...ignore]
          }
        )
        reports.push(report)
        return report
      } finally {
        await overlay(false)
      }
    },
    clean: () => {
      const pass = reduced ? 'reduced' : 'moving'
      const found = [
        ...(moving.get(ctx) ?? []),
        ...reports
          .filter(report => report.flags.length > 0)
          .map(
            report =>
              `${pass} ${report.label}: ${report.flags.map(flag => flag.detail).join('; ')}`
          ),
        ...reports
          .filter(report => !report.changed)
          .map(report => `${pass} ${report.label}: saw no change`)
      ]
      if (reduced) expect(found, 'motion flags').deep.equals([])
      else moving.set(ctx, found)
    }
  }
}

/** One request of the page's to answer otherwise, once. */
export interface ScriptedAnswer {
  method: string
  /** A pattern of its path, under `/api/v1`. */
  path: string
  /** Refused with this status; left out, the server answers. */
  status?: number
  /** Kept waiting until `release`. */
  hold?: boolean
}

/** Runs in the page before its own scripts: plain ES, with no helpers. */
const SCRIPT = `(function (first) {
  var real = window.fetch
  window.__answers = first
  window.__held = []
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : input.url || String(input)
    var method = (init && init.method) || (typeof input === 'object' && input.method) || 'GET'
    var path = new URL(url, location.href).pathname
    var at = window.__answers.findIndex(function (a) {
      return a.method === method && new RegExp(a.path).test(path)
    })
    if (at < 0) return real.apply(window, arguments)
    var scripted = window.__answers.splice(at, 1)[0]
    var given = arguments
    var answer = function () {
      if (!scripted.status) return real.apply(window, given)
      return Promise.resolve(new Response(
        JSON.stringify({ code: 'internal', message: 'Refused by the test' }),
        { status: scripted.status, headers: { 'content-type': 'application/json' } }
      ))
    }
    if (!scripted.hold) return answer()
    return new Promise(function (resolve) {
      window.__held.push(function () { resolve(answer()) })
    })
  }
})`

/** Has each page opened from now on answer `first` as scripted, each once. */
export async function scriptRequests(
  web: WebSession,
  first: ScriptedAnswer[] = []
): Promise<void> {
  await web.page.evaluateOnNewDocument(`${SCRIPT}(${JSON.stringify(first)})`)
}

/** Answers one more request of the page now open as scripted. */
export async function answerNext(
  web: WebSession,
  answer: ScriptedAnswer
): Promise<void> {
  await web.page.evaluate(`window.__answers.push(${JSON.stringify(answer)})`)
}

/** Lets the one request held go on, once the page has made it. */
export async function release(web: WebSession): Promise<void> {
  await until('a held request', async () =>
    (await web.page.evaluate('window.__held.length > 0')) === true
      ? true
      : undefined
  )
  await web.page.evaluate('window.__held.shift()()')
}
