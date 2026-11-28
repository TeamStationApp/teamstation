/**
 * The field rig's Puppeteer-page API, for the scoring and replay modules not
 * yet converted to maestro-d (`fieldPointer`). Each category's conversion
 * drops its imports from here; the last one deletes this file.
 */
import type { Page } from 'puppeteer'

import { BASES } from '../../src/app/field/fieldModel'
import {
  aimLandingAt as fieldAimLandingAt,
  atRest,
  type FieldDriver,
  groundPoint as fieldGroundPoint,
  measuredBoard as fieldMeasuredBoard,
  offeredRunnerBase,
  runnerAt as fieldRunnerAt
} from './fieldPointer'
import { FIELD_SCENE_PROBE } from './fieldScene.cjs'

type Point = [number, number]

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export function puppeteerDriver(page: Page): FieldDriver {
  return {
    evaluate: async <T>(expression: string) =>
      (await page.evaluate(expression)) as T,
    tap: async at => {
      await page.mouse.move(...at)
      await page.mouse.down()
      await page.mouse.up()
    },
    drag: async (from, to) => {
      await page.mouse.move(...from)
      await page.mouse.down()
      await page.mouse.move(...to, { steps: 12 })
      await pause(100)
      await page.mouse.up()
    }
  }
}

/**
 * Keeps React's fiber roots on `window.qaRoots`, through a stand-in for the
 * devtools hook, so `dropRunner` can read where the bases draw.
 */
export async function installSceneProbe(page: Page): Promise<void> {
  await page.evaluateOnNewDocument(FIELD_SCENE_PROBE)
}

/** Project the corners of the rendered scoreboard meshes through the mounted camera. */
export async function measuredBoard(
  page: Page
): Promise<{ top: number; width: number }> {
  return await fieldMeasuredBoard(puppeteerDriver(page))
}

/** Where ground point (x, z), `y` up, draws on the page, through the live camera. */
export async function groundPoint(
  page: Page,
  x: number,
  z: number,
  y = 0
): Promise<Point> {
  return await fieldGroundPoint(puppeteerDriver(page), x, z, y)
}

/** Where the runner standing nearest base `base` draws, through the scene probe. */
export async function runnerAt(page: Page, base: number): Promise<Point> {
  return await fieldRunnerAt(puppeteerDriver(page), base)
}

/**
 * Drags the runner standing at `base` (1–3) towards the next base (`next`)
 * or back (`back`), or holds him where he is (`stay`), and drops him on Safe
 * or Out.
 * Runners wear no plates in a play, so the page needs the scene probe
 * (`installSceneProbe`).
 */
export async function dropRunner(
  page: Page,
  base: number,
  decision: 'Safe' | 'Out',
  towards: 'next' | 'stay' | 'back' = 'next'
): Promise<void> {
  const from = await runnerAt(page, base)
  const next = BASES[(towards === 'back' ? base + 3 : base + 1) % 4]
  await page.mouse.move(...from)
  await page.mouse.down()
  if (towards === 'stay') {
    // Held still, he is put out (or kept safe) on the base he stands on.
    await pause(500)
  } else {
    const along = await groundPoint(page, next.x, next.z)
    await page.mouse.move(...along, { steps: 12 })
  }
  const target = `[aria-label="${decision} drag target"]`
  await page.waitForSelector(target, { visible: true })
  const onto = (await page.$eval(target, node => {
    const r = node.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })) as Point
  await page.mouse.move(...onto, { steps: 6 })
  await pause(100)
  await page.mouse.up()
  // The screen asks why he moved once he has run there.
  await atRest(puppeteerDriver(page))
}

/**
 * Drags the last runner the field offers towards the next base, or holds
 * him on his own, and drops him on Safe or Out. The page needs the scene
 * probe.
 */
export async function dropOfferedRunner(
  page: Page,
  decision: 'Safe' | 'Out',
  advance = false
): Promise<void> {
  const base = await offeredRunnerBase(puppeteerDriver(page))
  await dropRunner(page, base, decision, advance ? 'next' : 'stay')
}

/**
 * Drags where the ball was hit, for a home run, onto ground point (`x`, `z`)
 * through the live camera. The page needs the scene probe.
 */
export async function aimLandingAt(
  page: Page,
  x: number,
  z: number
): Promise<void> {
  await fieldAimLandingAt(puppeteerDriver(page), x, z)
}
