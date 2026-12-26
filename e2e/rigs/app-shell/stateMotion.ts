import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import {
  MOTION_FRAMES_GAP,
  pageFor,
  REQUEST_HOLD_GAP
} from '../../core/masonGap'
import { checkMotion, type MotionReport } from '../../core/motion'
import type { HarnessContext, WebSession } from '../../core/spec'
import { expression } from '../../core/webReads'
import { until } from '../people/creationWeb'
import { foundTwice, type MotionFinding } from './motionFindings'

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
  /** Hands what this pass found to `judged`, which says whether it holds. */
  done: () => void
}

/** What each scenario's run under way has found, and which run it is. */
const runs = new WeakMap<
  HarnessContext,
  { found: MotionFinding[]; again: boolean }
>()

/**
 * Runs a scenario's two passes, with motion and with Reduce Motion, and
 * fails on what they find: no change flagged, and each seen. A run that finds
 * anything is made once more, on a world of its own, and only what is found
 * both times fails the scenario (`foundTwice`); the rest is written down.
 */
export function judged(
  passes: (ctx: HarnessContext) => Promise<void>
): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    const run = async (again: boolean): Promise<MotionFinding[]> => {
      const found: MotionFinding[] = []
      runs.set(ctx, { found, again })
      await passes(ctx)
      return found
    }
    const first = await run(false)
    if (first.length === 0) return
    const second = await run(true)
    const both = foundTwice(first, second)
    writeFileSync(
      join(ctx.artifact('motion'), 'findings.json'),
      `${JSON.stringify({ first, second, both }, null, 2)}\n`
    )
    expect(
      both.map(at => `${at.pass} ${at.label}: ${at.detail}`),
      'motion flags, found twice'
    ).deep.equals([])
  }
}

/** The motion checks of one pass over a page, with motion or without. */
export function motionPass(
  ctx: HarnessContext,
  web: WebSession,
  reduced: boolean
): MotionPass {
  // A browser with no page to sample is Blocked here, before any step.
  const page = pageFor(web, MOTION_FRAMES_GAP)
  const reports: MotionReport[] = []
  const { found, again } = runs.get(ctx) ?? { found: [], again: false }
  const pass: MotionFinding['pass'] = reduced ? 'reduced' : 'moving'
  // Scrollbars overlay the page and scroll anchoring is off, as on a phone:
  // a page that grows past the window moves nothing sideways.
  const overlay = async (on: boolean): Promise<void> => {
    await web.web.evaluate(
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
          page,
          reduced ? `${label}-reduced` : label,
          act,
          {
            dir: join(ctx.artifact('motion'), again ? 'again' : '.'),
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
    done: () => {
      for (const report of reports) {
        const at = { pass, label: report.label }
        for (const { kind, elements, detail } of report.flags)
          for (const element of elements)
            found.push({ ...at, kind, element, detail })
        if (!report.changed)
          found.push({
            ...at,
            kind: 'still',
            element: '',
            detail: 'saw no change'
          })
      }
    }
  }
}

/** One request of the page's to answer otherwise, once. */
export interface ScriptedAnswer {
  method: string
  /** A pattern of its path, under `/api/v1`. */
  path: string
  /** Answered with this status, a refusal's; left out, the server answers. */
  status?: number
  /** What it is answered with, in place of a refusal's words. */
  body?: unknown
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
        JSON.stringify(scripted.body || { code: 'internal', message: 'Refused by the test' }),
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
  await pageFor(web, REQUEST_HOLD_GAP).evaluateOnNewDocument(
    `${SCRIPT}(${JSON.stringify(first)})`
  )
}

/** Answers one more request of the page now open as scripted. */
export async function answerNext(
  web: WebSession,
  answer: ScriptedAnswer
): Promise<void> {
  await expression(web, `window.__answers.push(${JSON.stringify(answer)})`)
}

/** Lets the one request held go on, once the page has made it. */
export async function release(web: WebSession): Promise<void> {
  await until('a held request', async () =>
    (await expression<boolean>(web, 'window.__held.length > 0'))
      ? true
      : undefined
  )
  await expression(web, 'window.__held.shift()()')
}

/** Where a line of words is drawn: the text itself, not the box around it. */
export interface TextBox {
  left: number
  top: number
  bottom: number
}

/** The place of the shown words `text`, or a failure when there are none. */
export async function textBox(web: WebSession, text: string): Promise<TextBox> {
  return await until(
    `the words "${text}"`,
    async () =>
      await web.web.evaluate((wanted: string) => {
        const shown = [...document.querySelectorAll('*')].filter(
          node =>
            node.children.length === 0 &&
            String(node.textContent).trim() === wanted &&
            node.getClientRects().length > 0 &&
            node.closest('[aria-hidden="true"]') === null
        )
        if (shown.length === 0) return undefined
        const range = document.createRange()
        range.selectNodeContents(shown[shown.length - 1])
        const { left, top, bottom } = range.getBoundingClientRect()
        return { left, top, bottom }
      }, text)
  )
}
