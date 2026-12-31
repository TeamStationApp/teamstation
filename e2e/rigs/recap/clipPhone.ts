import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { screenBox } from '../app-shell/screenBox'
import { openInSafari, signInOnPhone } from '../mobileWeb'
import {
  type Bounds,
  flatten,
  type HierarchyNode,
  label,
  unitsPerPoint
} from '../people/pinnedHeadLogic'
import { signedIn } from '../people/pinnedHeadPhone'
import { readCounter } from '../playback/counter'
import { contentRect, counterBox, PATTERN_FPS } from '../playback/testPattern'

/**
 * The Recap page on a phone, in the app or in Safari: driven by its words,
 * which both name, and the clip on screen read off the frame counter burned
 * into the test pattern.
 */

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The gap over the picture and under it, as `RecapSlot` draws them, in points. */
const SLOT_TOP = 8
const SLOT_FOOT = 12
const MARGIN = 16

export interface ClipPhone {
  ctx: HarnessContext
  m: any
  safari: boolean
  ios: boolean
  /** Hierarchy units a point, and screenshot pixels a hierarchy unit. */
  scale: number
  width: number
  height: number
}

/** The member signed in, on the game's Recap page. */
export async function openRecapPhone(
  ctx: HarnessContext,
  world: FixtureManifest,
  gameId: string
): Promise<ClipPhone> {
  const safari = ctx.surface === 'web-safari-ios'
  const { origin } = ctx.stack
  const path = `games/${gameId}?tab=recap`
  if (safari) {
    const m = await ctx.mobileBrowser('phone', `${origin}/`)
    await signInOnPhone(m, world.accounts.member, origin, true)
    await openInSafari(m, `${origin}/${path}`)
    const root = screenBox(flatten((await m.hierarchy()) as HierarchyNode))
    if (root == null) expect.fail('the screen has no box')
    const { width, height } = root
    return { ctx, m, safari, ios: true, scale: 1, width, height }
  }
  const { m, ios, width, height } = await signedIn(ctx, 'member', [])
  await m.setOrientation({ orientation: 'PORTRAIT' })
  await m.openLink({ link: `${ctx.appLinkScheme}${path}`, browser: false })
  const asked: boolean = await m
    .assertVisible({ text: '^Open$', timeout: 2500 })
    .then(
      () => true,
      () => false
    )
  if (asked) await m.tapOn({ text: '^Open$' })
  return {
    ctx,
    m,
    safari,
    ios,
    scale: unitsPerPoint(ios, width),
    width,
    height
  }
}

export async function nodesOf(phone: ClipPhone): Promise<HierarchyNode[]> {
  return flatten((await phone.m.hierarchy()) as HierarchyNode)
}

/** The lowest edge of the selected pill's row, from the pill's own words. */
export function pillsOf(nodes: HierarchyNode[]): Bounds {
  const pill = nodes.find(
    node => label(node) === 'Box score' && node.bounds != null
  )?.bounds
  if (pill == null) expect.fail('the pills are not on screen')
  return pill
}

/** Where a paragraph is, by how it starts; undefined when it is off the tree. */
export function paragraph(
  nodes: HierarchyNode[],
  text: string
): Bounds | undefined {
  return nodes.find(
    node => label(node).startsWith(text.slice(0, 24)) && node.bounds != null
  )?.bounds
}

/** Waits for a paragraph of the article to be on the page. */
export async function articleShown(
  phone: ClipPhone,
  headline: string
): Promise<void> {
  await phone.m.assertVisible({ text: `${headline}.*`, timeout: 60_000 })
}

/** Two reads in a row the same: nothing moves any more. */
export async function rested(phone: ClipPhone): Promise<HierarchyNode[]> {
  const place = (nodes: HierarchyNode[]): string =>
    JSON.stringify(
      nodes
        .filter(node =>
          /^(Watch play|Between those|Box score)/.test(label(node))
        )
        .map(node => [label(node).slice(0, 16), node.bounds])
    )
  let nodes = await nodesOf(phone)
  for (let turn = 0; turn < 12; turn++) {
    await pause(400)
    const next = await nodesOf(phone)
    if (place(next) === place(nodes)) return next
    nodes = next
  }
  expect.fail('the page never came to rest')
}

/** Moves the page by `share` of the screen's height, up for a positive one. */
export async function scrollPage(
  phone: ClipPhone,
  share: number
): Promise<void> {
  // Above the app's floating bar, which in Safari stands over its toolbar.
  const from = share > 0 ? 72 : 50
  await phone.m.swipe({
    start: `50%,${from}%`,
    end: `50%,${Math.round(from - share * 100)}%`,
    duration: 700
  })
}

export async function tapParagraph(
  phone: ClipPhone,
  text: string
): Promise<void> {
  const at = paragraph(await nodesOf(phone), text)
  if (at == null) expect.fail(`"${text}" is not on screen`)
  const x = Math.round(at.x + Math.min(at.width / 2, 90 * phone.scale))
  const y = Math.round(at.y + Math.min(at.height / 2, 11 * phone.scale))
  await phone.m.tapOn({ point: `${x},${y}` })
}

/** The picture under the pills in an upright phone: 16:9, as wide as the column. */
export function pictureUnder(phone: ClipPhone, pills: Bounds): Bounds {
  const width = phone.width - 2 * MARGIN * phone.scale
  return {
    x: MARGIN * phone.scale,
    y: pills.y + pills.height + SLOT_TOP * phone.scale,
    width,
    height: (width * 9) / 16
  }
}

/** How far the text moves down as the player opens, in hierarchy units. */
export const openedBy = (phone: ClipPhone): number =>
  ((phone.width / phone.scale - 2 * MARGIN) * 9 * phone.scale) / 16 +
  (SLOT_TOP + SLOT_FOOT) * phone.scale

/** The size of a PNG, from its header. */
function pngSize(bytes: Buffer): { width: number; height: number } {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * The second of the test pattern on screen, read off its counter in a
 * screenshot. The picture is looked for a few points either side of `box`,
 * whose exact place depends on a phone's own rounding.
 */
export async function secondOnScreen(
  phone: ClipPhone,
  box: Bounds,
  name: string
): Promise<number | undefined> {
  const file = phone.ctx.artifact(`${name}.png`)
  await phone.m.takeScreenshot({ path: file })
  const pixels = pngSize(readFileSync(file)).width / phone.width
  for (const nudge of [0, 4, -4, 8, -8, 12, 16]) {
    const picture = contentRect({
      x: box.x * pixels,
      y: (box.y + nudge * phone.scale) * pixels,
      w: box.width * pixels,
      h: box.height * pixels
    })
    const frame = await readCounter(
      file,
      counterBox(picture),
      phone.ctx.artifact(`${name}.counter.png`)
    )
    if (frame != null) return frame / PATTERN_FPS
  }
  return undefined
}
