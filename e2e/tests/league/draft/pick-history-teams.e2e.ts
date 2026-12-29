import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import {
  type Box,
  checkMotion,
  type MotionFlag,
  type MotionSamples,
  seriesOf
} from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  pillBehind,
  stripShows,
  stripTabs
} from '../../../rigs/app/tabPillPhone'
import { proof, still } from '../../../rigs/league/assessmentPeople'
import { type Phone, shownNodes, tapRow } from '../../../rigs/league/draftTurn'
import {
  PICK_TEAMS,
  type PickedDraft,
  seedPickedDraft
} from '../../../rigs/league/pickedDraft'
import { label } from '../../../rigs/people/pinnedHeadLogic'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import { element, until } from '../../../rigs/umpires/web'

const ALL = 'All'
const HISTORY = '[data-testid="draft-pick-history"]'
const NONE = 'No picks yet.'

/** The page's gap between two parts, 0.7 rem, in CSS pixels. */
const GAP = 11.2

/** The pill `name` of the strip. */
const pill = (name: string): string =>
  `${HISTORY} [role="tab"][aria-label="${name}"]`

/** Waits until the history lists exactly `rows`, each by its first line. */
async function listed(web: WebSession, rows: string[]): Promise<void> {
  await until(
    web,
    (css: string, wanted: string[], none: string) => {
      const holder = document.querySelector<HTMLElement>(
        css + ' [data-testid="draft-picks-shown"]'
      )
      if (holder === null) return false
      // A list fading out beside the new one counts as not there yet.
      if (holder.querySelector('[aria-hidden="true"]') !== null) return false
      const lines = holder.innerText
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== '' && !line.startsWith('Confirmed by'))
      return (
        JSON.stringify(lines) ===
        JSON.stringify(wanted.length === 0 ? [none] : wanted)
      )
    },
    HISTORY,
    rows,
    NONE
  )
}

/** Waits until the pill `name` is the one chosen. */
async function chosenIs(web: WebSession, name: string): Promise<void> {
  await element(web, `${pill(name)}[aria-selected="true"]`)
}

/**
 * Makes the page scroll as on a computer with its settings untouched. Some of
 * the browsers' computers always show scrollbars and have scroll animation
 * off: there the strip is 15 px narrower, and the browser takes a scroll that
 * the strip asks to animate in one frame. Scrollbars take no room, and where
 * the browser does not animate, the page does so itself, for as long as
 * Chromium would. A scroll asked for without animation still jumps.
 */
async function scrollsEase(web: WebSession): Promise<void> {
  await web.web.evaluate(async () => {
    const style = document.createElement('style')
    style.textContent =
      '* { scrollbar-width: none } *::-webkit-scrollbar { display: none }'
    document.head.append(style)
    const probe = document.createElement('div')
    probe.style.cssText =
      'position:fixed;left:0;top:0;width:50px;height:50px;overflow:auto;opacity:0'
    const long = document.createElement('div')
    long.style.cssText = 'width:2000px;height:1px'
    probe.append(long)
    document.body.append(probe)
    probe.scroll({ left: 1000, behavior: 'smooth' })
    await new Promise(resolve => requestAnimationFrame(resolve))
    const animates = probe.scrollLeft < 1000
    probe.remove()
    if (animates) return
    const plain = Reflect.get(Element.prototype, 'scroll') as (
      to: ScrollToOptions
    ) => void
    const latest = new WeakMap<Element, number>()
    let count = 0
    Element.prototype.scroll = function (
      this: Element,
      ...args: [ScrollToOptions?] | [number, number]
    ): void {
      const [to] = args
      const run = ++count
      latest.set(this, run)
      if (typeof to !== 'object' || to.behavior !== 'smooth') {
        Reflect.apply(plain, this, args)
        return
      }
      const from = { left: this.scrollLeft, top: this.scrollTop }
      const most = {
        left: this.scrollWidth - this.clientWidth,
        top: this.scrollHeight - this.clientHeight
      }
      const way = (side: 'left' | 'top'): number => {
        const wanted = to[side]
        if (wanted === undefined) return 0
        return Math.min(Math.max(wanted, 0), most[side]) - from[side]
      }
      const by = { left: way('left'), top: way('top') }
      const ms =
        (Math.sqrt(Math.max(Math.abs(by.left), Math.abs(by.top))) / 60) * 1000
      let start = 0
      const step = (now: number): void => {
        if (latest.get(this) !== run) return
        if (start === 0) start = now - 1000 / 60
        const done = ms === 0 ? 1 : Math.min((now - start) / ms, 1)
        const eased = 1 - (1 - done) ** 2
        plain.call(this, {
          left: from.left + by.left * eased,
          top: from.top + by.top * eased
        })
        if (done < 1) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    }
  })
}

/** The space between the pool's table and Draft settings. */
async function settingsGap(web: WebSession): Promise<number> {
  return await web.web.evaluate(() => {
    const at = (id: string): DOMRect =>
      document
        .querySelector(`[data-scene-role="top"] [data-testid="${id}"]`)!
        .getBoundingClientRect()
    return at('draft-settings').top - at('draft-pool-table').bottom
  })
}

/** Each box of the strip's one selected pill, frame by frame. */
function pillBoxes(s: MotionSamples): Box[] {
  const ids = Object.keys(s.tracks).filter(
    id => s.tracks[id].label === 'glass-tab-pill'
  )
  expect(ids, 'one strip on the page').length(1)
  const boxes = seriesOf(s)
    .get(ids[0])!
    .filter(box => box !== undefined)
  expect(boxes, 'the pill, in every frame').length(s.frames.length)
  return boxes
}

/**
 * Whether `flag` is a label turning active or idle as the pill passes it. The
 * strip draws a label as active as the pill covers it, so a pill that crosses
 * a short one between two frames turns it whole. The label is told from a
 * card's line of the same words by its place: a face of the strip, or words
 * inside one. A pill that stands still turns nothing.
 */
function turnedByPill(flag: MotionFlag, s: MotionSamples): boolean {
  if (flag.kind !== 'pop-in' && flag.kind !== 'pop-out') return false
  const [before, after] = flag.frames
  const pill = pillBoxes(s)
  if (
    Math.abs(pill[after][0] - pill[before][0]) <= 1 &&
    Math.abs(pill[after][2] - pill[before][2]) <= 1
  )
    return false
  const series = seriesOf(s)
  const isFace = (id: string): boolean =>
    s.tracks[id].label.startsWith('glass-tab-face-')
  const faces = Object.keys(s.tracks).filter(isFace)
  const inFace = (box: Box): boolean =>
    faces.some(id => {
      const face = series.get(id)![after]
      return (
        face !== undefined &&
        box[0] >= face[0] - 1 &&
        box[1] >= face[1] - 1 &&
        box[0] + box[2] <= face[0] + face[2] + 1 &&
        box[1] + box[3] <= face[1] + face[3] + 1
      )
    })
  const opacity = (box: Box | undefined): number =>
    box === undefined || box[5] === 0 ? 0 : box[4]
  return flag.elements.every(name => {
    // Everything of that name that came or went between the two frames.
    const popped = Object.keys(s.tracks).filter(id => {
      const [a, b] = [before, after].map(i => opacity(series.get(id)![i]))
      return s.tracks[id].label === name && Math.abs(a - b) > 0.9
    })
    return (
      popped.length > 0 &&
      popped.every(id => {
        const box = series.get(id)![after]
        return box !== undefined && (isFace(id) || inFace(box))
      })
    )
  })
}

/** Checks the pill slid to its tab over several frames, in no great jump. */
function expectPillSlides(s: MotionSamples, name: string): void {
  const lefts = pillBoxes(s).map(box => box[0])
  const steps = lefts
    .slice(1)
    .map((left, i) => Math.abs(left - lefts[i]))
    .filter(step => step > 0.5)
  const way = Math.abs(lefts[lefts.length - 1] - lefts[0])
  expect(way, `${name}: the pill's way`).gt(50)
  expect(steps.length, `${name}: frames the pill moved in`).gte(5)
  expect(Math.max(...steps), `${name}: the pill's longest step`).lt(way / 2)
}

/**
 * On the web, at desktop and at phone width: the space the
 * section leaves before a first pick and after its undo; the pills in draft
 * order and what each lists; and the choice kept while the team's first pick
 * turns "No picks yet." into a card and its undo brings the words back.
 */
async function onWeb(ctx: HarnessContext): Promise<void> {
  for (const size of [WIDE, NARROW]) {
    const world = await ctx.fixture('umpire-league')
    const room = await seedPickedDraft(ctx, world, { picks: 0 })
    const web = await signedIn(ctx, world, 'ada', size, {
      clock: false,
      path: room.path
    })
    // The your-turn card's sweep never rests: hidden, the page can settle.
    await web.web.evaluate(() => {
      const style = document.createElement('style')
      style.textContent =
        '[data-testid="draft-your-turn-sweep"] { display: none !important }'
      document.head.append(style)
    })
    await scrollsEase(web)
    const flags: string[] = []
    const moves = async (
      name: string,
      act: () => Promise<void>
    ): Promise<void> => {
      const report = await checkMotion(
        motionPage(web.m),
        `${name}-${size.width}`,
        act,
        {
          dir: ctx.artifact('motion'),
          strip: false,
          // Shared parts older than this page's change, tracked in #686.
          ignore: ['settings-pill-button', 'segmented-pill-fill']
        }
      )
      expect(report.changed, `${name}: something moved`).eq(true)
      const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
        samples: MotionSamples
      }
      expectPillSlides(samples, report.label)
      flags.push(
        ...report.flags
          .filter(flag => !turnedByPill(flag, samples))
          .map(flag => `${report.label}: ${flag.detail}`)
      )
    }
    await element(web, '[data-testid="draft-settings"]')
    await still(web)
    expect(await settingsGap(web), 'before a pick').closeTo(GAP, 1)
    await room.pick()
    await listed(web, ['1. Hank Aaron', 'Demo Hawks'])
    await room.undo()
    await element(web, HISTORY, true)
    await still(web)
    expect(await settingsGap(web), 'after its undo').closeTo(GAP, 1)

    for (let turn = 1; turn <= 3; turn++) await room.pick()
    const all = [
      '3. Willie Mays',
      'Foxes',
      '2. Babe Ruth',
      'Comets',
      '1. Hank Aaron',
      'Demo Hawks'
    ]
    await listed(web, all)
    await chosenIs(web, ALL)
    const pills = await web.web.evaluate(
      (css: string) =>
        [...document.querySelectorAll(css + ' [role="tab"]')].map(tab =>
          String(tab.getAttribute('aria-label'))
        ),
      HISTORY
    )
    expect(pills).deep.eq([ALL, ...PICK_TEAMS])
    await web.web.evaluate((css: string) => {
      document.querySelector(css)!.scrollIntoView({ block: 'center' })
    }, HISTORY)
    await still(web)
    await moves('team-pill', async () => {
      await web.m.tapOn({ css: pill('Comets'), timeout: 15000 })
      await listed(web, ['2. Babe Ruth'])
    })
    if (size === WIDE) await proof(ctx, web, 'pick-history-after.png')
    await moves('team-with-none', async () => {
      await web.m.tapOn({ css: pill('Owls'), timeout: 15000 })
      await listed(web, [])
    })
    await still(web)
    await room.pick()
    await listed(web, ['4. Ty Cobb'])
    await chosenIs(web, 'Owls')
    await room.undo()
    await listed(web, [])
    await chosenIs(web, 'Owls')
    await still(web)
    await moves('back-to-all', async () => {
      await web.m.tapOn({ css: pill(ALL), timeout: 15000 })
      await listed(web, all)
    })
    expect(flags, 'each change eases').deep.eq([])
    await web.close()
  }
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Brings the strip on screen, whichever side of it the page stands: down to
 * the section below it, then up to its heading, which a short screen has
 * passed.
 */
async function toStrip(m: Phone): Promise<void> {
  await m.scrollUntilVisible({
    element: { text: '^Draft settings$' },
    direction: 'DOWN',
    timeout: 30000
  })
  await m.scrollUntilVisible({
    element: { text: '^Pick history$' },
    direction: 'UP',
    timeout: 30000
  })
  await stripShows(m, [ALL, PICK_TEAMS[0]])
}

/** Taps the pill `name`, swiping the strip to it when it is off the side. */
async function tapPill(m: Phone, name: string): Promise<void> {
  const names = [ALL, ...PICK_TEAMS]
  for (let attempt = 0; attempt < 8; attempt++) {
    const nodes = await shownNodes(m)
    const width = Math.min(
      ...nodes
        .filter(n => n.bounds?.x === 0 && n.bounds.y === 0)
        .map(n => n.bounds!.width)
    )
    const tabs = stripTabs(
      nodes,
      names.filter(one => nodes.some(n => label(n) === one))
    )
    // The strip's row, from whichever pill of it shows.
    const y = tabs[0].box.y + tabs[0].box.height / 2
    const box = tabs.find(one => one.name === name)?.box
    const middle = box == null ? undefined : box.x + box.width / 2
    if (middle != null && middle > 24 && middle < width - 24) {
      await m.tapOn({ point: `${Math.round(middle)},${Math.round(y)}` })
      return
    }
    const back =
      middle != null ? middle <= 24 : names.indexOf(name) < names.length / 2
    const at = (share: number): string =>
      `${Math.round(width * share)},${Math.round(y)}`
    await m.swipe({
      start: back ? at(0.3) : at(0.7),
      end: back ? at(0.7) : at(0.3),
      duration: 400
    })
    await pause(600)
  }
  throw new Error('No pill ' + name)
}

/**
 * Waits until nothing on screen reads `words`. An Android phone's
 * `assertNotVisible` looks once, before the page has polled.
 */
async function gone(m: Phone, words: RegExp): Promise<void> {
  const until = Date.now() + 20000
  while ((await shownNodes(m)).some(n => words.test(label(n)))) {
    if (Date.now() > until) throw new Error(`Still shows ${String(words)}`)
    await pause(500)
  }
}

/** Checks the history names `rows` and none of `absent`. */
async function reads(
  m: Phone,
  rows: string[],
  absent: string[] = []
): Promise<void> {
  for (const row of rows)
    await m.assertVisible({ text: `^${row}(,.*)?$`, timeout: 20000 })
  for (const row of absent) await gone(m, new RegExp(`^${row}(,.*)?$`))
}

/** How far Draft settings stands below the table, both on screen. */
async function phoneGap(m: Phone): Promise<number> {
  await m.scrollUntilVisible({
    element: { text: '^Draft settings$' },
    direction: 'DOWN',
    timeout: 30000
  })
  await pause(800)
  const nodes = await shownNodes(m)
  const table = nodes.find(n => n.id?.endsWith('draft-pool-table') === true)
  const settings = nodes.find(n => label(n) === 'Draft settings')
  if (table?.bounds == null || settings?.bounds == null)
    throw new Error('The table and Draft settings are not both on screen')
  return settings.bounds.y - (table.bounds.y + table.bounds.height)
}

/**
 * The same on a phone, its pill presses recorded. On an iPhone the strip's
 * glass is read from a screenshot before any tap on it, each way it first
 * appears: with the first pick, as the screen opens, and back from Publish.
 */
async function onPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room: PickedDraft = await seedPickedDraft(ctx, world, { picks: 0 })
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  const open = async (): Promise<void> => {
    await openInApp(m, appId, appLink(room.path))
    await m.assertVisible({ text: `^${room.name}$`, timeout: 30000 })
  }
  const glass = async (way: string): Promise<void> => {
    if (platform !== 'ios') return
    await toStrip(m)
    const file = ctx.artifact(`pick-history-glass-${way}.png`)
    expect(
      await pillBehind(m, [ALL, PICK_TEAMS[0]], file),
      `the glass behind All, ${way}`
    ).eq(ALL)
  }
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  await open()
  const before = await phoneGap(m)
  await room.pick()
  // The page shows the pick at its next poll, where Draft settings stood: a
  // scroll begun before then goes past the place. Its row may open below the
  // foot of the screen.
  await m.assertVisible({ text: '^Pick history$', timeout: 20000 })
  await m.scrollUntilVisible({
    element: { text: '^1\\. Hank Aaron(,.*)?$' },
    direction: 'DOWN',
    timeout: 30000
  })
  await toStrip(m)
  await reads(m, ['1\\. Hank Aaron'])
  await glass('first-pick')
  await room.undo()
  await gone(m, /^Pick history$/)
  expect(await phoneGap(m), 'the space the section leaves').closeTo(before, 2)

  for (let turn = 1; turn <= 3; turn++) await room.pick()
  await m.stopApp({ appId })
  await launchAppFresh(m, { appId, clearState: false })
  await open()
  await glass('as-it-opens')
  await toStrip(m)
  await recordScreen(
    m,
    ctx.runDir,
    `pick-history-pills-${platform}`,
    async () => {
      await pause(1200)
      await tapPill(m, 'Comets')
      await reads(
        m,
        ['2\\. Babe Ruth'],
        ['3\\. Willie Mays', '1\\. Hank Aaron']
      )
      await pause(800)
      await tapPill(m, 'Owls')
      await reads(m, ['No picks yet\\.'], ['2\\. Babe Ruth'])
      await pause(800)
      await room.pick()
      await reads(m, ['4\\. Ty Cobb'], ['No picks yet\\.'])
      await pause(1200)
      await room.undo()
      await reads(m, ['No picks yet\\.'], ['4\\. Ty Cobb'])
      await pause(1200)
      await tapPill(m, ALL)
      await reads(m, ['3\\. Willie Mays', '2\\. Babe Ruth'])
      await pause(800)
    }
  )
  await m.takeScreenshot(ctx.artifact(`pick-history-all-${platform}.png`))

  await stackSql(ctx)(
    "update league_drafts set state='finished', version=version+1 where id=$1",
    [room.draft]
  )
  await tapRow(m, '^Review publication$')
  await m.assertVisible({ text: '^Review roster placements$', timeout: 20000 })
  await tapRow(m, '^Back$')
  await m.assertVisible({ text: `^${room.name}$`, timeout: 20000 })
  await glass('back-from-publish')
  await toStrip(m)
  await reads(m, ['3\\. Willie Mays'])
}

async function pills(ctx: HarnessContext): Promise<void> {
  if (ctx.surface === 'web-chromium') await onWeb(ctx)
  else await onPhone(ctx)
}

export default defineHarness({
  id: 'league/draft/pick-history-teams',
  title:
    'A draft’s Pick history lists every team’s picks or one team’s, by a strip of pills that keeps its choice as picks come and go',
  kind: 'e2e',
  covers: [
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/components/MotionListCard.tsx',
    'src/app/components/rowWindow.ts',
    'src/app/components/StateCrossFade.tsx',
    'src/app/components/Expanding.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['hidden-element', 'wrong-data'],
  manual: false,
  scenarios: { pills }
})
