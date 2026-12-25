import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { ROSTER_CARD_GAP } from '../../../../src/app/scoring/rosterLayout'
import type { MasonPage } from '../../../core/masonPage'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { recordScreen } from '../../../core/video'
import { fieldRef } from '../../../rigs/appFieldIds'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import {
  type Frame,
  frameLog,
  type FrameSpec,
  largestStep,
  namesOf,
  oneWay,
  onItsWay,
  sampledChange,
  seriesOf
} from '../roster-sheet/rosterFrames'

/** A box as the page lays it out, rounded to a hundredth. */
interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The first box `css` names outside what is leaving, or null. */
async function boxOf(web: MasonPage, css: string): Promise<Box | null> {
  return await web.evaluate((selector: string) => {
    const one = Array.from(document.querySelectorAll(selector)).find(
      found => found.closest('[aria-hidden="true"]') == null
    )
    if (one == null) return null
    const box = one.getBoundingClientRect()
    const round = (value: number): number => Math.round(value * 100) / 100
    return {
      x: round(box.left),
      y: round(box.top),
      width: round(box.width),
      height: round(box.height)
    }
  }, css)
}

/** Shown, outside what is leaving. */
const shownCss = (css: string): string => `${css}:not([aria-hidden="true"] *)`
const byLabel = (label: string): string => shownCss(`[aria-label="${label}"]`)

/** The coach's Box Score view, between the header and the footer. */
async function boxScoreBox(web: MasonPage): Promise<{
  box: Box
  header: Box
  footer: Box
}> {
  const box = await boxOf(web, '[data-testid="Roster box score"]')
  const header = await boxOf(web, '[data-testid="Roster editor top"]')
  const footer = await boxOf(web, '[data-testid="Roster footer"]')
  expect(box, 'the Box Score view').not.equals(null)
  expect(header, 'the header').not.equals(null)
  expect(footer, 'the footer').not.equals(null)
  return { box: box!, header: header!, footer: footer! }
}

/** The view runs from under the header to the footer, one column gap from each. */
function fillsBetween(
  what: string,
  { box, header, footer }: Awaited<ReturnType<typeof boxScoreBox>>
): void {
  const above = box.y - (header.y + header.height)
  const below = footer.y - (box.y + box.height)
  expect(above, `${what}: below the header`).within(-1, 9)
  expect(below, `${what}: above the footer`).within(-1, 9)
}

/** Waits until nothing on the page is animating. */
async function still(web: MasonPage): Promise<void> {
  await web.waitFor(
    () =>
      document
        .getAnimations()
        .every(animation => animation.playState !== 'running'),
    { timeout: 10000 }
  )
  await new Promise(resolve => setTimeout(resolve, 400))
}

/** The roster list's rows: each card's wrapper, shown or leaving. */
const ROWS = '[data-testid="Edit roster players"] > div > div'
const SHOWN_ROWS = `${shownCss('[data-testid="Edit roster players"]')} > div > div`

/** The coach's roster cards, each its box, by name, in order. */
async function rows(web: MasonPage): Promise<Array<Box & { name: string }>> {
  // No `?.` or `??` in the page: sucrase turns them into helpers it lacks.
  return await web.evaluate((selector: string) => {
    const round = (value: number): number => Math.round(value * 100) / 100
    return Array.from(document.querySelectorAll(selector)).map(one => {
      const box = one.getBoundingClientRect()
      // The card's shown label, not that of its old text fading out.
      const labelled = one.querySelector(
        '[aria-label]:not([aria-hidden="true"] *)'
      )
      let name = ''
      if (labelled !== null) name = String(labelled.getAttribute('aria-label'))
      return {
        name,
        x: round(box.left),
        y: round(box.top),
        width: round(box.width),
        height: round(box.height)
      }
    })
  }, SHOWN_ROWS)
}

/** The frames' opacity of one sampled name, by frame. */
const opacities = (frames: Frame[], name: string): Array<number | undefined> =>
  seriesOf(frames, name).map(one => one?.opacity)

/** The coach of the Falcons on their game's Roster tab, in a phone's window. */
async function openRoster(ctx: HarnessContext): Promise<{
  m: any
  web: MasonPage
}> {
  const world = await ctx.fixture('existing-player-guest')
  await clearSignInLimits(ctx)
  const { m, web } = await ctx.browser({ width: 390, height: 844 })
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('coach', m)
  await m.openLink({
    link: `${ctx.stack.origin}/games/${world.ids.game}/coach/${world.ids.falcons}`
  })
  await m.assertVisible({ text: 'Roster', timeout: 30000 })
  await m.tapOn({ text: 'Roster' })
  await m.assertVisible({ text: 'Tap player to edit.', timeout: 30000 })
  await web.evaluate(async () => {
    await document.fonts.ready
    return true
  })
  await still(web)
  return { m, web }
}

/** What the tab return and the Box Score taps read on every frame. */
const PANELS: FrameSpec = {
  rows: ROWS,
  roster: '[data-testid="Roster panel"]',
  lineup: '[data-testid="Lineup panel"]',
  boxScore: '[data-testid="Roster box score"]',
  plan: '[data-testid="Roster plan"]',
  header: '[data-testid="Roster editor top"]',
  instruction: '[aria-label="Game roster information"]',
  thumb: '[data-testid="Roster selector thumb"]',
  fill: '[data-testid="Box Score pill fill"]'
}

/**
 * The leaving view fades out in the arriving one's box as that one fades in:
 * on every frame one of them is drawn (the plan's "one of them is above 0",
 * past the 0.02 noise floor), and the leaving one goes. Eased in and out
 * together, both pass near half at the same moment, so a half floor would
 * fail a correct cross-fade.
 */
function crossFades(
  label: string,
  frames: Frame[],
  leaving: string,
  arriving: string
): void {
  const out = opacities(frames, leaving)
  const into = opacities(frames, arriving)
  oneWay(out, 'down', `${label}: ${leaving}`)
  oneWay(into, 'up', `${label}: ${arriving}`)
  expect(onItsWay(into, 0, 1), `${label}: ${arriving} drawn on its way`).equals(
    true
  )
  frames.forEach((_, at) => {
    expect(
      Math.max(out[at] ?? 0, into[at] ?? 0),
      `${label}: frame ${at} is not blank`
    ).above(0.02)
  })
  expect(out.at(-1) ?? 0, `${label}: ${leaving} gone`).at.most(0.02)
  expect(into.at(-1), `${label}: ${arriving} at rest`).closeTo(1, 0.03)
}

/**
 * The coach's game roster: each player card holds its switch centred inside
 * it, a game-only guest's card is as wide as a team player's, the header
 * fits the window, and the help sheet fits the screen and closes. The coach
 * of the Falcons (`existing-player-guest`, whose side has team players and
 * the guest Mike Trout) opens their game in the runner's browser.
 */
export default defineHarness({
  id: 'scoring/roster-layout/cards-and-help',
  title: 'Game roster cards centre their switches and the help sheet fits',
  kind: 'e2e',
  covers: [
    'src/app/scoring/GameRosterHeader.tsx',
    'src/app/scoring/EditRosterList.tsx',
    'src/app/screens/CoachGameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['existing-player-guest'],
  exclusive: false,
  surfaces: {
    // It covers the scoring screens, drawn in 3D: the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'phone-window': async ctx => {
      const world = await ctx.fixture('existing-player-guest')
      await clearSignInLimits(ctx)
      const { m, web } = await ctx.browser({ width: 390, height: 844 })
      await m.openLink({ link: `${ctx.stack.origin}/` })
      await ctx.signIn('coach', m)
      await m.openLink({
        link: `${ctx.stack.origin}/games/${world.ids.game}/coach/${world.ids.falcons}`
      })
      // The coach's game screen opens on another tab than its roster: Box
      // Score, whose view runs from under the header to the footer.
      await m.assertVisible({ text: 'Roster', timeout: 30000 })
      if ((await boxOf(web, '[data-testid="Roster box score"]')) == null)
        await m.tapOn({ css: byLabel('Box Score') })
      await still(web)
      const opened = await boxScoreBox(web)
      fillsBetween('Box Score as opened', opened)
      await m.tapOn({ text: 'Roster' })
      await m.assertVisible({ text: 'Tap player to edit.', timeout: 30000 })
      await m.evalBrowserScript({
        script: "await document.fonts.ready; return 'ready'"
      })
      await m.evalBrowserScript({
        script: `
        const cards = [...document.querySelectorAll('[data-testid^="Player card "]')];
        if (!cards.length) throw Error('No roster cards with switches');
        for (const card of cards) {
          const toggle = card.querySelector('input[type=checkbox]');
          if (!toggle) throw Error('Missing switch');
          const c = card.getBoundingClientRect(), t = toggle.getBoundingClientRect();
          if (t.left < c.left || t.right > c.right ||
              Math.abs((t.top + t.bottom - c.top - c.bottom) / 2) > 2)
            throw Error('Switch must be centered inside its card');
          if (toggle.closest('[role=button]')) throw Error('Nested switch');
        }
        const guest = document.querySelector('[aria-label*="game-only player"]');
        if (!guest || Math.abs(guest.getBoundingClientRect().width - cards[0].getBoundingClientRect().width) > 2)
          throw Error('Team and guest cards must have equal widths');
        const header = document.querySelector('[aria-label="Game roster information"]').getBoundingClientRect();
        if (header.right > innerWidth || header.left < 0) throw Error('Header overflow');
        return 'Roster layout passed';`
      })
      await m.takeScreenshot({ path: ctx.artifact('roster.png') })
      await m.tapOn({ text: 'Game roster information' })
      await m.assertVisible({ text: '.*Toggle a player off.*' })
      await m.waitForAnimationToEnd({ timeout: 3000 })
      await m.evalBrowserScript({
        script: `
        const sheet = document.querySelector('[data-testid="Scoring sheet"]').getBoundingClientRect();
        if (sheet.top < 0 || sheet.bottom > innerHeight) throw Error('Help modal clipped');
        return 'Help modal fits';`
      })
      await m.takeScreenshot({ path: ctx.artifact('help.png') })
      await m.tapOn({ text: '^Done$' })
      await m.assertNotVisible({ text: '.*Toggle a player off.*' })
      // Back from the Roster tab: the same box once the roster has faded.
      await m.tapOn({ css: byLabel('Box Score') })
      await still(web)
      const returned = await boxScoreBox(web)
      fillsBetween('Box Score after Roster', returned)
      for (const side of ['x', 'y', 'width', 'height'] as const)
        expect(returned.box[side], `the Box Score view's ${side}`).closeTo(
          opened.box[side],
          1
        )
      writeFileSync(
        ctx.artifact('box-score.json'),
        JSON.stringify({ opened, returned }, null, 2) + '\n'
      )
    },
    'card-spacing-and-motion': async ctx => {
      const { m, web } = await openRoster(ctx)
      const log = frameLog(ctx.artifact('roster-motion-web-frames.log'))
      const device = { m, web }

      // A rem between the cards, and a rem from the window's sides.
      const resting = await rows(web)
      expect(resting.length, 'roster rows').at.least(3)
      resting.slice(1).forEach((row, at) => {
        const above = resting[at]
        expect(row.y - (above.y + above.height), `${row.name}'s gap`).closeTo(
          ROSTER_CARD_GAP,
          1
        )
      })
      for (const row of resting) {
        expect(row.x, `${row.name} from the left`).closeTo(16, 1)
        expect(390 - (row.x + row.width), `${row.name} from the right`).closeTo(
          16,
          1
        )
      }
      log.lines.push(`resting rows: ${JSON.stringify(resting)}`)

      // The join: a created player's card fades in and the rows below move
      // down to their place.
      await m.tapOn({ css: byLabel('Create Player'), timeout: 15000 })
      await m.assertVisible({
        css: '[aria-label="First Name"]',
        timeout: 15000
      })
      await typeIntoField(m, fieldRef('First Name'), 'Larry')
      await typeIntoField(m, fieldRef('Last Name'), 'Doby')
      // Numbered, he sorts first: the move then has two cards to pass.
      await typeIntoField(m, fieldRef('Jersey Number'), '14')
      const before = await rows(web)
      let joining: Frame[] = []
      await recordScreen(m, ctx.runDir, 'roster-card-joins-web', async () => {
        ;({ frames: joining } = await sampledChange(
          ctx,
          device,
          log,
          'join',
          { rows: ROWS },
          async () => {
            // The sheet's own Create Player, not the list's.
            await m.tapOn({
              css: '[aria-label="Create Player"]:not([data-testid="Edit roster players"] *)'
            })
          },
          900
        ))
      })
      await still(web)
      const after = await rows(web)
      const added = after.find(
        row => !before.some(was => was.name === row.name)
      )
      expect(added, 'the created player’s card').not.equals(undefined)
      joinFrames(joining, added!.name)

      // The move: the guest's number sorts their card past two others
      // (Doby #14 and Kershaw #22 above Mike T #27, who becomes #0).
      const order = (await rows(web)).map(row => row.name)
      const guest = order.findIndex(name => name.includes('game-only player'))
      expect(guest, 'the guest’s card').at.least(0)
      await m.tapOn({ css: byLabel(order[guest]) })
      await m.assertVisible({
        css: '[aria-label="Jersey Number"]',
        timeout: 15000
      })
      await m.tapOn({ css: '[aria-label="Jersey Number"]' })
      await m.eraseText({ characters: 6 })
      await typeIntoField(m, fieldRef('Jersey Number'), guest >= 2 ? '0' : '99')
      let moved: Frame[] = []
      await recordScreen(m, ctx.runDir, 'roster-card-moves-web', async () => {
        ;({ frames: moved } = await sampledChange(
          ctx,
          device,
          log,
          'move',
          { rows: ROWS },
          async () => {
            await m.tapOn({ css: '[aria-label="Save Player"]' })
          },
          900
        ))
      })
      await still(web)
      const sorted = (await rows(web)).map(row => row.name)
      const mover = sorted.find(name => name.includes('game-only player'))!
      expect(
        Math.abs(sorted.indexOf(mover) - guest),
        'places the guest moved'
      ).at.least(2)
      judgeMove(moved, mover)

      // The tab return: Lineup, then Roster.
      await m.tapOn({ css: byLabel('Lineup') })
      await still(web)
      let returning: Frame[] = []
      await recordScreen(m, ctx.runDir, 'roster-tab-return-web', async () => {
        ;({ frames: returning } = await sampledChange(
          ctx,
          device,
          log,
          'tab-return',
          PANELS,
          async () => {
            await m.tapOn({ css: byLabel('Roster') })
          },
          400
        ))
      })
      judgeTabReturn(returning)

      // Box Score, Plan, Box Score and Roster: each view fades over the next.
      await still(web)
      await recordScreen(
        m,
        ctx.runDir,
        'roster-box-score-plan-web',
        async () => {
          for (const [tab, leaving, arriving] of [
            ['Box Score', 'roster', 'boxScore'],
            ['Plan', 'boxScore', 'plan'],
            ['Box Score', 'plan', 'boxScore'],
            ['Roster', 'boxScore', 'roster']
          ]) {
            const { frames } = await sampledChange(
              ctx,
              device,
              log,
              `to ${tab}`,
              PANELS,
              async () => {
                await m.tapOn({ css: byLabel(tab) })
              },
              400
            )
            crossFades(`to ${tab}`, frames, leaving, arriving)
            judgeThumb(`to ${tab}`, frames, tab)
            await still(web)
          }
        }
      )
    }
  }
})

/** Fails unless the join's card faded in and the rows below it slid down to rest. */
function joinFrames(frames: Frame[], added: string): void {
  const card = opacities(frames, `rows#${added}`)
  expect(
    card.find(value => value != null),
    'the new card at first'
  ).below(0.5)
  oneWay(card, 'up', 'the new card’s opacity')
  expect(card.at(-1), 'the new card at rest').closeTo(1, 0.03)
  for (const name of ['Create Player', 'Add Existing Player']) {
    const tops = seriesOf(frames, `rows#${name}`).map(one => one?.y)
    oneWay(tops, 'up', `${name} moving down`)
    // To rest where it ends, never past it.
    const end = tops.at(-1)!
    for (const top of tops)
      if (top != null) expect(top, `${name} past its place`).at.most(end + 1)
  }
}

/** The moved card slides above the rows it passes, never changing its height. */
function judgeMove(frames: Frame[], mover: string): void {
  const own = seriesOf(frames, `rows#${mover}`)
  const heights = own
    .filter((one): one is NonNullable<typeof one> => one != null)
    .map(one => one.height)
  expect(
    Math.max(...heights) - Math.min(...heights),
    'the moved card’s height'
  ).at.most(1)
  const tops = own.map(one => one?.y)
  expect(
    new Set(tops.filter(top => top != null)).size,
    'frames the moved card is drawn on its way'
  ).at.least(3)
  expect(largestStep(tops), 'the moved card’s largest step').below(80)
}

/** Back on Roster, the cards fade in where they rest and the panels cross-fade. */
function judgeTabReturn(frames: Frame[]): void {
  for (const name of namesOf(frames, 'rows')) {
    const drawn = seriesOf(frames, name).filter(
      (one): one is NonNullable<typeof one> => one != null && one.opacity > 0
    )
    if (drawn.length === 0) continue
    const sizes = new Set(drawn.map(one => `${one.width}x${one.height}`))
    expect(sizes.size, `${name} keeps its size`).equals(1)
  }
  crossFades('tab-return', frames, 'lineup', 'roster')
  // The header eases to the Roster's line: no jump between two frames.
  const header = seriesOf(frames, 'header').map(one => one?.height)
  expect(largestStep(header), 'the header’s largest step').below(20)
  // Only the frames the panel is laid out on: before it mounts it reads as a
  // 0x0 box at the origin, which is not a step it takes.
  const roster = seriesOf(frames, 'roster').map(one =>
    one != null && one.width > 0 && one.height > 0 ? one.y : undefined
  )
  expect(largestStep(roster), 'the panels’ largest step').below(20)
}

/** On Box Score the thumb fades where it is; on a tab it comes back and slides. */
function judgeThumb(label: string, frames: Frame[], tab: string): void {
  const thumbs = namesOf(frames, 'thumb')
  const thumb = thumbs.at(-1)
  if (thumb == null) return
  const strength = opacities(frames, thumb)
  const lefts = seriesOf(frames, thumb).map(one => one?.left)
  const fill = opacities(frames, 'fill')
  if (tab === 'Box Score') {
    oneWay(strength, 'down', `${label}: the thumb`)
    expect(strength.at(-1), `${label}: the thumb at rest`).at.most(0.02)
    expect(new Set(lefts).size, `${label}: the thumb stays put`).equals(1)
    oneWay(fill, 'up', `${label}: the pill's fill`)
    expect(fill.at(-1), `${label}: the pill's fill at rest`).closeTo(1, 0.03)
  } else {
    oneWay(strength, 'up', `${label}: the thumb`)
    expect(strength.at(-1), `${label}: the thumb at rest`).closeTo(1, 0.03)
    expect(largestStep(lefts), `${label}: the thumb's largest step`).below(60)
    oneWay(fill, 'down', `${label}: the pill's fill`)
    expect(fill.at(-1) ?? 0, `${label}: the pill's fill at rest`).at.most(0.02)
  }
}
