import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { ROOT } from '../../core/manifest'
import { isWaitTimeout } from '../../core/masonPage'
import { eventually } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { exists, waitForCss, type Web } from '../../core/webReads'
import {
  NAVIGATION,
  outOfView,
  type PublicExpectation,
  publicLocalityProblems,
  type Rect,
  STAND_IN_CITY
} from './creationLogic'

/**
 * The web steps of the creation and sign-up scenarios (`app-shell/creation/*`,
 * `app-shell/onboarding/sign-up`): every tap and keystroke goes through
 * Mason; the page is only read, to wait for what it shows and to measure it,
 * through the session's `web`, so the steps work on any Mason browser. The
 * values these steps work out are `creationLogic.ts`'s.
 */

export const DESKTOP = { width: 1440, height: 1000 }
export const NARROW = { width: 390, height: 844 }

/** The stack's origin, without a trailing slash. */
export function originOf(ctx: HarnessContext): string {
  return ctx.stack.origin.replace(/\/+$/, '')
}

/** Opens `path` on the stack in `web`. */
export async function open(
  ctx: HarnessContext,
  web: Web,
  path: string
): Promise<void> {
  await web.m.openLink({ link: `${originOf(ctx)}${path}` })
}

/** Opens the page `web` is on again, as a reload. */
export async function reload(web: Web): Promise<void> {
  await web.m.openLink({ link: await web.web.url() })
}

/** Opens Home and signs `role` in through the real password form. */
export async function signedIn(
  ctx: HarnessContext,
  size: { width: number; height: number },
  role: string,
  emulation: Parameters<HarnessContext['browser']>[1] = {}
): Promise<WebSession> {
  const web = await ctx.browser(size, emulation)
  await open(ctx, web, '/')
  await ctx.signIn(role, web.m)
  return web
}

/** Waits for the page to show `value`, in any case. */
export async function waitText(
  web: Web,
  value: string,
  timeout = 20000
): Promise<void> {
  try {
    await web.web.waitFor(
      (wanted: string) =>
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
        (document.body.textContent != null ? document.body.textContent : '')
          .toLowerCase()
          .includes(wanted.toLowerCase()),
      { timeout },
      value
    )
  } catch (error) {
    // Only a wait that ran out on a page that answers is a check that failed;
    // a read that broke is the test breaking, as it came.
    if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
    expect.fail(`The page never showed "${value}": ${String(error)}`)
  }
}

/** An answer's JSON; an answer that is not JSON fails the scenario. */
function parsedAnswer(path: string, text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    expect.fail(`${path} answered no JSON: ${text.slice(0, 80)}`)
  }
}

/** Waits until an element matches `css`. */
export async function present(
  web: Web,
  css: string,
  timeout = 20000
): Promise<void> {
  await waitForCss(web, css, { timeout })
}

/** Whether an element matches `css` now. */
export async function has(web: Web, css: string): Promise<boolean> {
  return await exists(web, css)
}

/** The CSS of a value as a quoted attribute value. */
function quoted(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * What keeps a selector off a scene a stack has covered: an element inside
 * any scene whose role is neither top nor incoming. A covered scene draws
 * with `pointer-events: none` (`StackNavigator`), so a match there is never
 * actionable, and Home's `Create League` card sits under the Create League
 * screen whose own button, of the same words, has no aria-label.
 */
const UNCOVERED =
  ':not([data-scene-role]:not([data-scene-role="top"]):not([data-scene-role="incoming"]) *)'

/**
 * Taps the enabled button named `label`: by its accessible name, or by its
 * words where it has none, among the buttons no covered scene holds, on the
 * top scene where it holds one.
 */
export async function press(web: Web, label: string): Promise<void> {
  const named = await web.web.waitFor(
    (wanted: string) => {
      const buttons = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].filter(node => {
        if (node.getAttribute('aria-disabled') === 'true') return false
        // Not inside a covered scene, at any depth.
        for (
          let scene = node.closest('[data-scene-role]');
          scene != null;
          scene =
            scene.parentElement != null
              ? scene.parentElement.closest('[data-scene-role]')
              : null
        ) {
          const role = scene.getAttribute('data-scene-role')
          if (role !== 'top' && role !== 'incoming') return false
        }
        return true
      })
      if (buttons.some(node => node.getAttribute('aria-label') === wanted))
        return 'label'
      if (
        buttons.some(
          node =>
            !node.hasAttribute('aria-label') &&
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
            (node.textContent != null ? node.textContent : '').trim() === wanted
        )
      )
        return 'text'
      return false
    },
    { timeout: 20000 },
    label
  )
  if (named === 'text') {
    // With a role, Mason matches the whole accessible name exactly and
    // never as a pattern, so the words go as they are.
    await web.m.tapOn({ text: label, role: 'button', timeout: 15000 })
    return
  }
  const bare = `[role="button"][aria-label=${quoted(label)}]:not([aria-disabled="true"])`
  const top = `[data-scene-role="top"] ${bare}`
  await web.m.tapOn({
    css: (await has(web, top)) ? top : `${bare}${UNCOVERED}`,
    timeout: 15000
  })
}

/** What the field matching `css` holds now. */
async function fieldValue(web: Web, css: string): Promise<string> {
  return await web.web.evaluate(
    (selector: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value,
    css
  )
}

/** Replaces what the field labelled `label` holds with `value`. */
export async function fill(
  web: Web,
  label: string,
  value: string
): Promise<void> {
  const bare = `:is(input, textarea)[aria-label=${quoted(label)}]`
  const top = `[data-scene-role="top"] ${bare}`
  await present(web, bare)
  const selector = (await has(web, top)) ? top : bare
  await web.m.tapOn({ css: selector, timeout: 15000 })
  const held = await fieldValue(web, selector)
  if (held !== '') {
    // The app's own clear control, which every text field draws while it
    // holds something.
    const clear = `[aria-label=${quoted(`Clear ${label}`)}]`
    if (await has(web, clear)) await web.m.tapOn({ css: clear })
    else await web.m.eraseText({ characters: held.length + 8 })
    await web.m.tapOn({ css: selector, timeout: 15000 })
  }
  await web.m.inputText({ text: value, css: selector })
  await eventually(async () => {
    expect(await fieldValue(web, selector)).equals(value)
  })
}

/**
 * Sets the place of the group being created or edited to the stand-in's
 * city from its location row, and saves it.
 */
export async function chooseStandInCity(web: Web): Promise<void> {
  await press(web, 'Location not set, Add a city')
  await present(web, 'input[aria-label="City"]')
  await fill(web, 'City', STAND_IN_CITY.slice(0, 3).toLowerCase())
  const choice = `[aria-label^=${quoted(`Choose ${STAND_IN_CITY}`)}]`
  await present(web, choice)
  await web.m.tapOn({ css: choice, timeout: 15000 })
  await press(web, 'Save')
}

/** The input the web photo picker adds to the page while it is open. */
export const PHOTO_INPUT =
  'input[type="file"][aria-label="Choose profile picture"]'

/**
 * Taps the control that opens the web photo picker (`tap`) and gives `file`
 * to the input it adds, which takes one file. Mason holds open the chooser
 * the tap opens, so the input stays in the page for `uploadFile` to fill.
 */
export async function pickPhotoFile(
  web: Web,
  tap: () => Promise<void>,
  file: string
): Promise<void> {
  await tap()
  await present(web, PHOTO_INPUT)
  const multiple = await web.web.evaluate(
    (css: string) => document.querySelector<HTMLInputElement>(css)!.multiple,
    PHOTO_INPUT
  )
  expect(multiple, 'the photo chooser takes several files').equals(false)
  await web.m.uploadFile({ css: PHOTO_INPUT, path: file, timeout: 15000 })
}

/**
 * Taps Add Photo and gives the photo input it opens the repository's
 * baseball picture, from the run directory.
 */
export async function choosePhoto(
  ctx: HarnessContext,
  web: Web
): Promise<void> {
  const file = join(ctx.runDir, 'group-photo.png')
  writeFileSync(
    file,
    readFileSync(
      join(ROOT, 'src', 'app', 'assets', 'sports', 'baseball-192.png')
    )
  )
  await pickPhotoFile(
    web,
    async () => {
      await press(web, 'Add Photo')
    },
    file
  )
}

/** The navigation's four boxes, each in the window. */
export async function navigationBoxes(web: Web): Promise<Rect[]> {
  const read = await web.web.evaluate((selectors: string[]) => {
    return {
      width: innerWidth,
      height: innerHeight,
      rects: selectors.map(selector => {
        const node = document.querySelector(selector)
        if (node == null) return null
        const r = node.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })
    }
  }, NAVIGATION)
  const problems = read.rects
    .map((rect, index) =>
      outOfView(NAVIGATION[index], rect, read.width, read.height)
    )
    .filter((problem): problem is string => problem != null)
  expect(problems, 'the navigation controls').deep.equals([])
  return read.rects as Rect[]
}

/** An API answer read with the page's own session, as the page would. */
export async function pageJson(web: Web, path: string): Promise<any> {
  const answer = await web.web.evaluate(async (wanted: string) => {
    const reply = await fetch(wanted, { credentials: 'include' })
    return { status: reply.status, text: await reply.text() }
  }, path)
  if (answer.status < 200 || answer.status > 299)
    expect.fail(`${path} answered ${answer.status}`)
  return parsedAnswer(path, answer.text)
}

/**
 * Reads the public listing of `kind` for `expected.name`, signed out, and
 * checks its city, picture and that it carries no coordinates.
 */
export async function expectPublicLocality(
  ctx: HarnessContext,
  kind: 'league' | 'division' | 'team',
  expected: PublicExpectation
): Promise<void> {
  const answer = await fetch(
    `${originOf(ctx)}/api/v1/${kind}s?view=public&query=${encodeURIComponent(expected.name)}`
  )
  expect(answer.status, 'the public listing').equals(200)
  expect(publicLocalityProblems(await answer.json(), expected)).deep.equals([])
}
