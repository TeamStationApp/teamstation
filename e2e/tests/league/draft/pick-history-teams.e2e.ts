import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { checkMotion } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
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
import { motionPage } from '../../../rigs/masonMotion'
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
      flags.push(...report.flags.map(flag => `${report.label}: ${flag.detail}`))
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

/** Brings the strip on screen. */
async function toStrip(m: Phone): Promise<void> {
  await m.scrollUntilVisible({
    element: { text: '^Draft settings$' },
    direction: 'DOWN',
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

/** Checks the history names `rows` and none of `absent`. */
async function reads(
  m: Phone,
  rows: string[],
  absent: string[] = []
): Promise<void> {
  for (const row of rows)
    await m.assertVisible({ text: `^${row}(,.*)?$`, timeout: 20000 })
  for (const row of absent)
    await m.assertNotVisible({ text: `^${row}(,.*)?$`, timeout: 15000 })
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
  await reads(m, ['1\\. Hank Aaron'])
  await glass('first-pick')
  await room.undo()
  await m.assertNotVisible({ text: '^Pick history$', timeout: 20000 })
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
  await m.assertVisible({ text: '^Publish placements$', timeout: 20000 })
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
