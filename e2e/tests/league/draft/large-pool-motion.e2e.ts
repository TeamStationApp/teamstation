import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { lumaDiffs, recordScreen, videoSize } from '../../../core/video'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { stripShows, stripTabs } from '../../../rigs/app/tabPillPhone'
import { seedRoom } from '../../../rigs/league/draftRoom'
import { type Phone, shownNodes, tapRow } from '../../../rigs/league/draftTurn'
import { seedPickedDraft } from '../../../rigs/league/pickedDraft'
import { inProgramSeason } from '../../../rigs/league/programSeason'
import { label } from '../../../rigs/people/pinnedHeadLogic'
import {
  insertRows,
  people,
  repeatedFrames,
  screenOf
} from '../../../rigs/search/resultLines'
import { stackSql } from '../../../rigs/umpires/seed'

/** The pool's players: `large-pool.e2e.ts`'s size. */
const POOL = 300
/** Their first names, in turn: "b" picks out the Bens, a quarter of the pool. */
const FIRSTS = ['Ava', 'Ben', 'Cy', 'Dee'] as const
/**
 * The first names of the players picked, one a sample, which no other
 * shares (the board shows a first name and an initial) and which sort them
 * to the top.
 */
const PICKED = ['Abe', 'Abi', 'Abu'] as const

/**
 * The pool's toggle: two tabs here, one button that changes its words on the
 * base ("Show picked players", "Show available only").
 */
const SHOW_PICKED = '^Show picked( players)?$'
const SHOW_AVAILABLE = '^Show available( only)?$'

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** One change, recorded: its frames while the screen moved, and the repeats. */
interface Framed {
  frames: number
  repeated: number
}

/**
 * Records the screen around `act` and counts, from the first to the last
 * recorded frame that changed, the frames that repeat the one before: the
 * frames the phone did not draw in time while the pool moved.
 *
 * Mason does not stream a leased phone at 60 fps
 * (`mason-gap:screen-stream-60fps`: the stream ends with no picture), so this uses Mason's recorder, which
 * writes about 15 frames a second. A repeat then means the phone drew
 * nothing new for a whole recorded frame: a coarse count, read only against
 * the same count on the base, on the same phone.
 */
async function framed(
  ctx: HarnessContext,
  m: Phone,
  name: string,
  act: () => Promise<void>
): Promise<Framed> {
  const screen = await screenOf(m)
  const { file } = await recordScreen(
    m,
    ctx.runDir,
    `large-pool-motion-${name}`,
    async () => {
      await sleep(800)
      await act()
      await sleep(1500)
    }
  )
  const size = videoSize(file)
  const scale = size.width / screen.width
  // The band between the app's header and its tab bar.
  const diffs = lumaDiffs(
    { video: file },
    {
      x: 0,
      y: screen.height * 0.12 * scale,
      w: size.width,
      h: screen.height * 0.72 * scale
    }
  )
  const counted = repeatedFrames(diffs)
  expect(counted.frames, `${name}: frames while the pool moved`).gt(0)
  return counted
}

/** The median of three or more numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * A live draft of `POOL` players on the Android app, the league
 * administrator picking for every team (each allows a proxy), three samples
 * of: one pick (its row leaves, a history row comes), one Show available ↔
 * Show picked toggle (two bodies swap), and one letter typed in "Find a
 * player", then deleted (the body changes). Each is recorded (see `framed`) and
 * its repeated frames counted; the log gives each sample and each step's
 * median share of repeated frames. The spec judges no fixed rate: the row
 * compares these medians with the same scenario on the base, on the same
 * phone (`performance-relative-not-absolute`). It needs only what the
 * Draft2 base already draws, so it runs there unchanged.
 */
async function pickAndToggle(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const { draft, path } = await seedRoom(ctx, world, 'Large draft')
  await sql('update draft_teams set allow_proxy=true where draft_id=$1', [
    draft
  ])
  const names = Array.from(
    { length: POOL },
    (_, at) =>
      [
        at < PICKED.length ? PICKED[at] : FIRSTS[at % FIRSTS.length],
        'Pool ' + String(at + 1).padStart(3, '0')
      ] as [string, string]
  )
  const pool = await people(sql, names)
  await insertRows(
    sql,
    'draft_players',
    pool.map(user => ({ draft_id: draft, user_id: user }))
  )
  await inProgramSeason(ctx, world, pool)
  await sql("update league_drafts set state='live' where id=$1", [draft])

  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  await openInApp(m, appId, appLink(path))
  await m.assertVisible({ text: '^Large draft$', timeout: 60000 })
  const lines = [
    `$ npm run -s e2e -- run e2e/tests/league/draft/large-pool-motion.e2e.ts --scenario pick-and-toggle --surface android-app`,
    ctx.device('phone')
  ]
  const write = (): void => {
    writeFileSync(
      ctx.artifact('large-pool-frames.log'),
      lines.join('\n') + '\n'
    )
  }
  const steps = ['pick', 'toggle', 'type', 'delete'] as const
  const seen: Record<(typeof steps)[number], Framed[]> = {
    pick: [],
    toggle: [],
    type: [],
    delete: []
  }
  const note = (
    step: (typeof steps)[number],
    sample: number,
    counted: Framed
  ): void => {
    seen[step].push(counted)
    lines.push(
      `${step} ${sample}: ${counted.frames} frames while it moved, ${counted.repeated} repeated`
    )
    write()
  }

  for (let sample = 1; sample <= PICKED.length; sample++) {
    await tapRow(m, '^Player details for ' + PICKED[sample - 1] + ' ')
    await m.tapOn({ text: '^Select player$', timeout: 15000 })
    await m.assertVisible({ id: 'draft-confirm-pick', timeout: 15000 })
    note(
      'pick',
      sample,
      await framed(ctx, m, `pick-${sample}`, async () => {
        await m.tapOn({ id: 'draft-confirm-pick' })
      })
    )

    await m.scrollUntilVisible({
      element: { text: SHOW_PICKED },
      direction: 'DOWN',
      timeout: 20000
    })
    note(
      'toggle',
      sample,
      await framed(ctx, m, `toggle-${sample}`, async () => {
        await m.tapOn({ text: SHOW_PICKED })
      })
    )
    await m.tapOn({ text: SHOW_AVAILABLE, timeout: 15000 })
    await sleep(1000)

    // The pool's rows brought up to the header, then the keyboard up before
    // the recording: neither the your-turn card's passing glare nor the
    // keyboard's slide is the pool's motion.
    for (let i = 0; i < 2; i++) {
      await m.swipe({ start: '45%, 61%', end: '45%, 20%', duration: 900 })
      await sleep(700)
    }
    await m.tapOn({ id: 'search-field-input', timeout: 15000 })
    await sleep(2500)
    note(
      'type',
      sample,
      await framed(ctx, m, `type-${sample}`, async () => {
        await m.inputText({ text: 'b' })
      })
    )
    note(
      'delete',
      sample,
      await framed(ctx, m, `delete-${sample}`, async () => {
        // The delete key: Mason's eraseText can answer "Cleared" and erase
        // nothing on some Android sessions.
        await m.pressKey({ key: 'delete' })
      })
    )
    await m.hideKeyboard()
    await sleep(1000)
    await m.scrollUntilVisible({
      element: { text: '^Draft pool .*' },
      direction: 'UP',
      timeout: 20000
    })
  }
  for (const step of steps)
    lines.push(
      `${step} median: ${median(seen[step].map(one => one.frames))} frames, ${median(seen[step].map(one => one.repeated))} repeated, share ${median(seen[step].map(one => one.repeated / one.frames)).toFixed(3)}`
    )
  write()
}

/**
 * The same draft with 300 picks standing, so Pick history holds them all: a
 * press of a team's pill, of All again, and of the same team's again, three
 * samples of each, recorded and counted as above. The row compares each
 * median share with the base's Show picked toggle on the same phone and
 * draft size.
 */
async function pills(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const { name, path } = await seedPickedDraft(ctx, world, {
    picks: POOL,
    players: POOL + 1
  })
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  await openInApp(m, appId, appLink(path))
  await m.assertVisible({ text: `^${name}$`, timeout: 60000 })
  await m.scrollUntilVisible({
    element: { text: '^Pick history$' },
    direction: 'DOWN',
    timeout: 60000
  })
  // The strip in the upper half, its rows filling the screen under it. How
  // far the scroll above went differs from phone to phone.
  const nodes = await shownNodes(m)
  const heading = nodes.find(n => label(n) === 'Pick history')?.bounds
  if (heading == null) throw new Error('No Pick history on screen')
  const height = Math.max(
    ...nodes.map(n => (n.bounds == null ? 0 : n.bounds.y + n.bounds.height))
  )
  const from = Math.min(heading.y, height * 0.7)
  const x = heading.x + 20
  if (heading.y > height * 0.4)
    await m.swipe({
      start: `${Math.round(x)},${Math.round(from)}`,
      end: `${Math.round(x)},${Math.round(from - (heading.y - height * 0.3))}`,
      duration: 1500
    })
  await stripShows(m, ['All', 'Demo Hawks'])
  const press = async (pill: string): Promise<void> => {
    const [, hawks] = stripTabs(await shownNodes(m), ['All', 'Demo Hawks'])
    const [all] = stripTabs(await shownNodes(m), ['All'])
    const { box } = pill === 'All' ? all : hawks
    await m.tapOn({
      point: `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
    })
  }
  const lines = [
    `$ npm run -s e2e -- run e2e/tests/league/draft/large-pool-motion.e2e.ts --scenario pills --surface android-app`,
    ctx.device('phone')
  ]
  const steps = ['team', 'all', 'team-again'] as const
  const seen: Record<(typeof steps)[number], Framed[]> = {
    team: [],
    all: [],
    'team-again': []
  }
  for (let sample = 1; sample <= 3; sample++) {
    for (const step of steps) {
      const counted = await framed(ctx, m, `${step}-${sample}`, async () => {
        await press(step === 'all' ? 'All' : 'Demo Hawks')
      })
      seen[step].push(counted)
      lines.push(
        `${step} ${sample}: ${counted.frames} frames while it moved, ${counted.repeated} repeated`
      )
    }
    await press('All')
    await sleep(1500)
  }
  for (const step of steps)
    lines.push(
      `${step} median: ${median(seen[step].map(one => one.frames))} frames, ${median(seen[step].map(one => one.repeated))} repeated, share ${median(seen[step].map(one => one.repeated / one.frames)).toFixed(3)}`
    )
  writeFileSync(ctx.artifact('large-pool-pills.log'), lines.join('\n') + '\n')
}

export default defineHarness({
  id: 'league/draft/large-pool-motion',
  title:
    'A pick, a pool toggle and a search keystroke on a 300-player live draft on an Android phone, recorded, their repeated frames counted for a comparison with the base on the same phone',
  kind: 'e2e',
  covers: [
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/components/Expanding.tsx',
    'src/app/components/MotionListCard.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'pick-and-toggle': pickAndToggle, pills }
})
