import { expect } from 'chai'

import type { FixtureAccount } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type {
  E2eContext,
  HarnessContext,
  HarnessStackHandle,
  StackControl,
  WebSession
} from '../../core/spec'
import { clearSignInLimits } from '../coach/coachApp'
import {
  type CapturedMail,
  controlCss,
  fieldCss,
  holdsText,
  lastPathPart,
  monthSteps,
  signInCode,
  wheelSteps
} from './creationWebLogic'

/**
 * The creation, linking and administration screens on a desktop browser, as
 * the people of the `league-pair` worlds (`src/server/dev/fixtures/leaguePair.ts`)
 * use them: signed in through the real password form, driven by Mason,
 * the page read through the session's `web`, only to find what to tap and to
 * read what it shows.
 */

/** The legacy checks' desktop window. */
export const DESKTOP = { width: 1440, height: 900 }

/** The calendar the creation checks pin, so division presets read Fall 2026. */
export const CREATION_CLOCK = '2026-10-06T19:00:00Z'

/** The stack's Places stand-in answers every city search with this place. */
export const STAND_IN_CITY = {
  query: 'spr',
  choice: 'Springfield, Illinois, USA',
  city: 'Springfield'
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Asks `read` until it answers something, or fails naming `what`. A read that
 * throws (a Mason evaluation while the page navigates) is asked again, as
 * core's `waitFor` does; at the deadline the last read's own error is
 * rethrown as the test breaking, and a last read that answered nothing fails.
 */
export async function until<T>(
  what: string,
  read: () => Promise<T | undefined | null | false>,
  timeoutMs = 20000
): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    let threw = false
    let error: unknown
    try {
      const value = await read()
      if (value !== undefined && value !== null && value !== false) return value
    } catch (caught) {
      threw = true
      error = caught
    }
    if (Date.now() >= end) {
      if (threw) throw error
      expect.fail(`Timed out waiting for ${what}`)
    }
    await sleep(200)
  }
}

/** The stack's control routes, or blocked naming what is missing. */
export function controlOf(ctx: E2eContext): StackControl {
  const control = (ctx.stack as HarnessStackHandle).control
  if (control == null)
    throw new BlockedError(
      "this stack has no control routes to read the creation checks' rows with"
    )
  return control
}

/** Rows the stack's database holds, read for a check: never written here. */
export async function rows(
  ctx: E2eContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  return (await controlOf(ctx).sql(text, values)).rows
}

/** The stack's API as one person, or as nobody. */
export type Api = (
  method: string,
  path: string,
  body?: unknown
) => Promise<Response>

/** The API as `account`, signed in with its password as the app does. */
export async function apiAs(
  ctx: HarnessContext,
  account: FixtureAccount | null
): Promise<Api> {
  const api = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  let token: string | undefined
  if (account != null) {
    const { signInTestAccount } =
      await import('../../../src/test/passwordFixtures')
    await clearSignInLimits(ctx)
    token = await signInTestAccount(api, account)
  }
  return async (method, path, body) =>
    await fetch(`${api}${path}`, {
      method,
      headers: {
        ...(token == null ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }).catch((error: unknown) =>
      expect.fail(`${method} ${path} got no answer: ${String(error)}`)
    )
}

/** The body of an answer that must have `status`. */
export async function answer<T>(
  response: Response,
  status: number,
  what: string
): Promise<T> {
  const text = await response.text()
  if (response.status !== status)
    expect.fail(`${what} answered ${response.status}, not ${status}`)
  let parsed: unknown = {}
  if (text !== '') {
    try {
      parsed = JSON.parse(text)
    } catch {
      expect.fail(`${what} answered no JSON: ${text.slice(0, 80)}`)
    }
  }
  return parsed as T
}

/** The sign-in code the app mailed `address` since `since`. */
export async function mailedSignInCode(
  ctx: E2eContext,
  address: string,
  since: number
): Promise<string> {
  const control = controlOf(ctx)
  return await until(
    'a sign-in code in the mail capture',
    async () => {
      const reply = (await control.mail(address, since)) as {
        messages?: CapturedMail[]
      }
      return signInCode(reply.messages ?? [])
    },
    120000
  )
}

/** One person's browser on the stack. */
export interface CreationPage {
  web: WebSession
  m: any
  /** Opens `path` on the stack. */
  go: (path: string) => Promise<void>
  /** Opens the address the page is on again. */
  reload: () => Promise<void>
  /** Taps the enabled control with this whole name, the top screen's first. */
  press: (label: string, role?: string) => Promise<void>
  /** Replaces what the field labelled `label` holds with `value`. */
  fill: (label: string, value: string) => Promise<void>
  /** Turns on the switch or box labelled `label`. */
  toggle: (label: string) => Promise<void>
  /** Waits for the page to show `value`, in any case. */
  text: (value: string, timeoutMs?: number) => Promise<void>
  /** Throws when the page shows `value`. */
  lacks: (value: string) => Promise<void>
  /** Waits for the page to stop showing `value`. */
  textGone: (value: string, timeoutMs?: number) => Promise<void>
  /** Waits until an element matches `css`. */
  present: (css: string, timeoutMs?: number) => Promise<void>
  /** Waits until no element matches `css`. */
  gone: (css: string, timeoutMs?: number) => Promise<void>
  /** The page's address. */
  url: () => Promise<string>
  /** The id the page's address ends in. */
  pathId: () => Promise<string>
  /** Waits for the page's path to satisfy `check`. */
  waitPath: (check: (path: string) => boolean, what: string) => Promise<void>
  /** Picks `date` (YYYY-MM-DD) for the schedule row `field`. */
  chooseDate: (field: string, date: string) => Promise<void>
  /** Picks `time` (HH:MM, 24-hour) for the schedule row `field`. */
  chooseTime: (field: string, time: string) => Promise<void>
  /**
   * Sets a group's place to the stand-in's city from the location row whose
   * name starts with `row`.
   */
  chooseLocation: (row: string) => Promise<void>
  /** Opens Notifications from the desktop sidebar, where it is pinned. */
  openNotifications: () => Promise<void>
  close: () => Promise<void>
}

/**
 * A desktop browser, signed in as `role` from the scenario's worlds, or
 * signed out with `null`. `emulation` pins its clock or time zone, and
 * `size` is its window's.
 */
export async function openPage(
  ctx: HarnessContext,
  role: string | null,
  emulation: Parameters<E2eContext['browser']>[1] = {},
  size: { width: number; height: number } = DESKTOP
): Promise<CreationPage> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const web = await ctx.browser(size, emulation)
  const { m } = web
  const go = async (path: string): Promise<void> => {
    await m.openLink({ link: `${origin}${path}` })
  }
  const bodyText = async (): Promise<string | null> =>
    await web.web.evaluate(() => document.body.textContent)
  const press = async (label: string, role = 'button'): Promise<void> => {
    // A press during a push or a pop can land on the screen that is going,
    // so it waits for the scenes to settle and the control to be enabled.
    const where = await until(
      `${role} "${label}"`,
      async () =>
        await web.web.evaluate(
          (wanted: { label: string; role: string }) => {
            if (
              document.querySelector(
                '[data-scene-role="incoming"], [data-scene-role="outgoing"]'
              ) != null
            )
              return undefined
            const matches = [
              ...document.querySelectorAll<HTMLElement>(
                `[role="${wanted.role}"]`
              )
            ].filter(
              node =>
                node.closest('[aria-hidden="true"]') == null &&
                (node.hasAttribute('aria-label')
                  ? node.getAttribute('aria-label')
                  : node.textContent) === wanted.label &&
                node.getAttribute('aria-disabled') !== 'true'
            )
            if (matches.length === 0) return undefined
            const onTop = matches.filter(
              node => node.closest('[data-scene-role="top"]') != null
            )
            const chosen = (onTop.length > 0 ? onTop : matches)[0]
            return {
              labelled: chosen.hasAttribute('aria-label'),
              onTop: onTop.length > 0
            }
          },
          { label, role }
        )
    )
    if (where.labelled)
      await m.tapOn({ css: controlCss(label, role, where.onTop) })
    else await m.tapOn({ role, text: label })
  }
  // The field maestro-d acts on: the first one shown. A covered scene is
  // hidden with `visibility: hidden`, which keeps its boxes, so having
  // client rects is not enough.
  const fieldValue = async (label: string): Promise<string | undefined> =>
    await web.web.evaluate((css: string) => {
      const fields = [
        ...document.querySelectorAll<HTMLInputElement>(css)
      ].filter(
        node =>
          node.getClientRects().length > 0 &&
          getComputedStyle(node).visibility !== 'hidden' &&
          node.closest('[aria-hidden="true"]') == null
      )
      return fields.length === 0 ? undefined : fields[0].value
    }, fieldCss(label))
  const fill = async (label: string, value: string): Promise<void> => {
    await until(`the field "${label}"`, async () =>
      (await fieldValue(label)) === undefined ? undefined : true
    )
    const css = fieldCss(label)
    await m.tapOn({ css })
    const held = (await fieldValue(label)) ?? ''
    if (held !== '') {
      await m.pressKey({ key: 'End' })
      await m.eraseText({ characters: held.length + 2 })
    }
    // Typed into the field itself, which maestro-d focuses first, not into
    // whatever has the focus: a picker that has just closed hands the focus
    // back to the button that opened it, and may do so after the tap above.
    await m.inputText({ text: value, css })
    try {
      await until(`"${label}" to hold what was typed`, async () =>
        (await fieldValue(label)) === value ? true : undefined
      )
    } catch (error) {
      // Only `until`'s own timeout is a check that failed; a read that broke
      // is the test breaking, as it came.
      if ((error as Error).name !== 'AssertionError') throw error
      const seen = await web.web.evaluate(() => {
        const focused = document.activeElement
        return focused == null
          ? 'nothing'
          : `${focused.tagName} "${String(focused.getAttribute('aria-label'))}"`
      })
      expect.fail(
        `${(error as Error).message}: it holds ${JSON.stringify(await fieldValue(label))}, and the focus is on ${seen}`
      )
    }
  }
  const text = async (value: string, timeoutMs = 20000): Promise<void> => {
    await until(
      `the page to show "${value}"`,
      async () => holdsText(await bodyText(), value),
      timeoutMs
    )
  }
  const present = async (css: string, timeoutMs = 20000): Promise<void> => {
    await until(
      `an element matching ${css}`,
      async () =>
        await web.web.evaluate(
          (wanted: string) => document.querySelector(wanted) != null,
          css
        ),
      timeoutMs
    )
  }
  const gone = async (css: string, timeoutMs = 20000): Promise<void> => {
    await until(
      `no element matching ${css}`,
      async () =>
        await web.web.evaluate(
          (wanted: string) => document.querySelector(wanted) == null,
          css
        ),
      timeoutMs
    )
  }
  const scheduleValue = async (field: string): Promise<string> =>
    await until(
      `the schedule row ${field}`,
      async () =>
        await web.web.evaluate((prefix: string) => {
          const row = document.querySelector(
            `[data-scene-role="top"] [role="button"][aria-label^="${prefix}"]`
          )
          const shown = row == null ? null : row.getAttribute('aria-label')
          return shown == null ? undefined : shown.slice(prefix.length)
        }, `${field}: `)
    )
  const session: CreationPage = {
    web,
    m,
    go,
    reload: async () => {
      const at = new URL(await web.web.url())
      await go(at.pathname + at.search)
    },
    press,
    fill,
    toggle: async label => {
      const css = `input[aria-label="${label}"]`
      await present(css)
      await m.tapOn({ css })
      const checked = async (): Promise<boolean> =>
        await web.web.evaluate((wanted: string) => {
          const box = document.querySelector<HTMLInputElement>(wanted)
          // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Sucrase would compile `?.` to a helper the page does not have.
          return box != null && box.checked
        }, css)
      if (!(await checked())) await m.tapOn({ text: label })
      await until(`"${label}" to be on`, checked)
    },
    text,
    lacks: async value => {
      if (holdsText(await bodyText(), value))
        expect.fail(`The page still shows "${value}"`)
    },
    textGone: async (value, timeoutMs = 20000) => {
      await until(
        `the page to stop showing "${value}"`,
        async () => !holdsText(await bodyText(), value),
        timeoutMs
      )
    },
    present,
    gone,
    url: async () => await web.web.url(),
    pathId: async () => lastPathPart(await web.web.url()),
    waitPath: async (check, what) => {
      await until(what, async () =>
        check(new URL(await web.web.url()).pathname)
      )
    },
    chooseDate: async (field, date) => {
      const shown = await scheduleValue(field)
      await press(`${field}: ${shown}`)
      const steps = monthSteps(shown, date)
      for (let step = 0; step < Math.abs(steps); step++)
        await press(steps > 0 ? 'Next month' : 'Previous month')
      await press(`Choose ${date}`)
      await press('Use date')
      await present(
        `[data-scene-role="top"] [role="button"][aria-label="${field}: ${date}"]`
      )
    },
    chooseTime: async (field, time) => {
      const shown = await scheduleValue(field)
      const wheels = wheelSteps(time)
      await press(`${field}: ${shown}`)
      await press(wheels.hour)
      await press(wheels.minute)
      await press(wheels.period)
      await press('Use time')
      await present(
        `[data-scene-role="top"] [role="button"][aria-label="${field}: ${wheels.shown}"]`
      )
    },
    chooseLocation: async row => {
      const label = await until(
        `a location row "${row}…"`,
        async () =>
          await web.web.evaluate((start: string) => {
            // Plain ES: this runs in the page, where sucrase's helpers are not.
            const named = (node: HTMLElement): string => {
              const label = node.getAttribute('aria-label')
              if (label != null) return label
              // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
              return node.textContent != null ? node.textContent : ''
            }
            const found = [
              ...document.querySelectorAll<HTMLElement>('[role="button"]')
            ].find(node => named(node).trim().startsWith(start))
            return found == null ? undefined : named(found)
          }, row)
      )
      await press(label.trim())
      await fill('City', STAND_IN_CITY.query)
      await press(`Choose ${STAND_IN_CITY.choice}`)
      await press('Save')
      await text(STAND_IN_CITY.city)
    },
    openNotifications: async () => {
      const css =
        '[data-testid="navigation-sidebar"] [aria-label^="Notifications"]'
      await present(css)
      await m.tapOn({ css })
    },
    close: async () => {
      await web.close()
    }
  }
  await go('/')
  if (role != null) {
    await clearSignInLimits(ctx)
    await ctx.signIn(role, m)
    await text('Your Home')
  }
  return session
}
