import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  band,
  inOrder,
  pageLabels,
  type Phone,
  placesIn,
  screenHeight,
  shownNodes,
  tapRow,
  turnOnPhone
} from '../../../rigs/league/draftTurn'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import { label } from '../../../rigs/people/pinnedHeadLogic'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'

type Room = Awaited<ReturnType<typeof seedAgeRoom>>

/** The draft setup's steps, which a started draft no longer shows. */
const SETUP = [
  '^Step \\d: ',
  '^Start draft',
  '^Add players from assessments',
  '^Add player manually',
  '^Add teams'
]

/**
 * The Age draft (Demo Hawks, Lou Gehrig its head coach, then Draft Eagles,
 * with no manager and a proxy allowed; six players from one assessment, in
 * a division with a year, so the league age cutoff is Step 1) on the phone
 * the surface names, and a way to sign in on it as a fixture account.
 */
async function onPhone(ctx: HarnessContext): Promise<{
  m: Phone
  world: FixtureManifest
  room: Room
  platform: 'ios' | 'android'
  as: (role: string) => Promise<void>
}> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  const as = async (role: string): Promise<void> => {
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
    await ctx.signIn(role, m)
    await openInApp(m, appId, appLink(room.path))
    await m.assertVisible({ text: '^Age draft$', timeout: 20000 })
  }
  return { m, world, room, platform, as }
}

/**
 * Scrolls until the label `pattern` names stands just under the header. Out
 * of the page it is not in Android's tree: then the scroll goes up the page
 * until that stops moving, and turns. The page fades out under the header's
 * edge, about 0.145 of the way down an Android phone.
 */
async function underHeader(m: Phone, pattern: string): Promise<void> {
  const target = new RegExp(pattern)
  let up = true
  let last = ''
  for (let attempt = 0; attempt < 24; attempt++) {
    const nodes = await shownNodes(m)
    const height = screenHeight(nodes)
    const places = placesIn(nodes)
    if (places === last) up = !up
    last = places
    const at = nodes.find(n => target.test(label(n)))?.bounds?.y
    const from = at == null ? undefined : at / height
    if (from != null && from > 0.155 && from < 0.25) return
    // Up or down by what is left, a short step at a time.
    const step =
      from == null
        ? up
          ? 0.25
          : -0.25
        : Math.max(-0.3, Math.min(0.3, 0.2 - from))
    const start = step < 0 ? 0.66 : 0.32
    await m.swipe({
      start: `45%, ${Math.round(start * 100)}%`,
      end: `45%, ${Math.round((start + step) * 100)}%`,
      duration: 600
    })
  }
  throw new Error('Could not bring under the header: ' + pattern)
}

/**
 * Scrolls down until every label `pattern` names stands whole above the
 * search field, as the steps are taller than a short phone's page; one that
 * already does stays put. Fails if the page ends before that.
 */
async function clearOfSearch(m: Phone, pattern: string): Promise<void> {
  const target = new RegExp(pattern)
  let foot = Infinity
  let edge = 0
  let last = ''
  for (let attempt = 0; attempt < 12; attempt++) {
    const nodes = await shownNodes(m)
    const height = screenHeight(nodes)
    const feet = nodes
      .filter(n => target.test(label(n)))
      .map(n => n.bounds!.y + n.bounds!.height)
    foot = feet.length === 0 ? Infinity : Math.max(...feet)
    edge = band(nodes).bottom
    const places = placesIn(nodes)
    if (foot < edge || places === last) break
    last = places
    // Up by what is left, a short step at a time.
    const left = foot === Infinity ? 0.25 : (foot - edge) / height + 0.03
    const step = Math.max(0.08, Math.min(0.25, left))
    await m.swipe({
      start: '45%, 66%',
      end: `45%, ${Math.round((0.66 - step) * 100)}%`,
      duration: 600
    })
  }
  expect(foot, `"${pattern}" above the search field`).lessThan(edge)
}

/**
 * A league administrator's draft in setup reads as numbered steps, top to
 * bottom: Step 1 the league age cutoff, Step 2 the players (one card of
 * Add players from assessments, Add player manually, the sources and the
 * manual additions, the counts under it), Step 3 Add teams from division, Add
 * teams and the team order, Step 4 the pick order, then Start draft, and the pool below. Two
 * pictures show each pair, Steps 1 and 2 and Steps 3 and 4: its top under
 * the header, and its last row clear of the search field.
 */
async function numberedSetup(ctx: HarnessContext): Promise<void> {
  const { m, platform, as } = await onPhone(ctx)
  await as('ada')
  const labels = await pageLabels(m)
  for (const [step, words, last] of [
    [
      'steps-1-2',
      '^Step 1: Choose league age cutoff \\(optional\\)$',
      '^Manual additions'
    ],
    ['steps-3-4', '^Step 3: Select teams and order$', '^(Pick|Snake) order$']
  ]) {
    await underHeader(m, words)
    await m.takeScreenshot({
      path: ctx.artifact(`numbered-setup-${step}-${platform}.png`)
    })
    await clearOfSearch(m, last)
    await m.takeScreenshot({
      path: ctx.artifact(`numbered-setup-${step}-foot-${platform}.png`)
    })
  }
  await ctx.checkpoint(
    'numbered-setup',
    {
      readBack: async () => {
        inOrder(
          labels,
          [
            '^Step 1: Choose league age cutoff \\(optional\\)$',
            '^League age cutoff',
            '^Step 2: Choose players$',
            '^Add players from assessments',
            '^Add player manually',
            '^Age draft readings',
            '^Manual additions',
            '^1 assessment · 6 distinct players · \\d+ unrated$',
            '^Step 3: Select teams and order$',
            '^Add teams from division$',
            '^Add teams$',
            '^Team order$',
            '^(1\\. |Open |Reorder )Demo Hawks$',
            '^(2\\. |Open |Reorder )Draft Eagles$',
            '^Step 4: Select pick order$',
            '^Pick order$',
            '^Start draft',
            '^Draft pool · 6$'
          ],
          ['^Current pick · ', '^Draft settings$', '^Step 5: ']
        )
      }
    },
    m
  )
}

/**
 * Records the phone's screen around `act` and the change it starts, a
 * board's poll later at most, as `<name>-<platform>.mp4`: the frames show
 * what no web check can, a control left behind by the row it sits in.
 */
async function recorded(
  ctx: HarnessContext,
  m: Phone,
  name: string,
  act: () => Promise<void>
): Promise<void> {
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  await recordScreen(m, ctx.runDir, `${name}-${platform}`, async () => {
    await act()
    await new Promise(resolve => setTimeout(resolve, 6500))
  })
}

/**
 * The buttons that slide beside another keep to their row on a phone while
 * the page moves around it, each change recorded: the your-turn card opens
 * for the manager over the pool's Sort row; for the administrator Undo comes
 * beside Pause and Finish, and Finish draft closes the turn above them; and
 * on the results page a wider Coverage slides Columns and Export CSV.
 */
async function rowsKeepButtons(ctx: HarnessContext): Promise<void> {
  const { m, world, room, as } = await onPhone(ctx)
  const sql = stackSql(ctx)
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  /** One change of the draft, which the page reads at its next poll. */
  const moveOn = async (): Promise<void> => {
    await sql('update league_drafts set version=version+1 where id=$1', [
      room.draft
    ])
  }
  const pick = async (turn: number, team: string): Promise<void> => {
    await insert(sql, 'draft_picks', {
      id: newId('draftPick'),
      draft_id: room.draft,
      team_id: team,
      player_id: room.players[turn - 1].id,
      turn,
      actor_id: world.accounts.ada.userId,
      proxy: true
    })
    await moveOn()
  }
  await sql("update league_drafts set state='live' where id=$1", [room.draft])
  await moveOn()
  await as('ada')
  await turnOnPhone(m, 1, 'Demo Hawks')
  await recorded(ctx, m, 'undo-enters', async () => {
    await pick(1, world.ids.hawks)
  })
  await turnOnPhone(m, 2, 'Draft Eagles')
  await tapRow(m, '^Finish draft')
  await m.assertVisible({ text: '^Confirm finish$', timeout: 15000 })
  await recorded(ctx, m, 'finish-closes-turn', async () => {
    await m.tapOn({ text: '^Confirm finish$' })
  })
  // A short phone keeps its place in the pool, below the commands.
  await m.scrollUntilVisible({
    element: { text: '^Review publication$' },
    direction: 'UP',
    timeout: 20000
  })
  await openInApp(
    m,
    appId,
    appLink(
      '/groups/league/' +
        world.ids.league +
        '/assessments/' +
        room.source +
        '/results'
    )
  )
  await m.tapOn({ text: '^Coverage · all$', timeout: 20000 })
  await m.assertVisible({ text: '^Unrated$', timeout: 15000 })
  await recorded(ctx, m, 'coverage-slides', async () => {
    await m.tapOn({ text: '^Complete$' })
  })
  await m.assertVisible({ text: '^Coverage · complete$', timeout: 15000 })

  // Back to a live draft, two picks on: Draft Eagles' second turn.
  await sql("update league_drafts set state='live' where id=$1", [room.draft])
  await pick(2, room.secondTeamId)
  await as('lou')
  await turnOnPhone(m, 3, 'Draft Eagles')
  await m.scrollUntilVisible({
    element: { text: '^Sort and columns$' },
    direction: 'DOWN',
    timeout: 20000
  })
  await recorded(ctx, m, 'card-opens', async () => {
    await pick(3, room.secondTeamId)
  })
  await turnOnPhone(m, 4, 'Demo Hawks')
  await ctx.checkpoint(
    'card-opened',
    { expect: [{ text: '^Your turn to pick\\.$', timeout: 20000 }] },
    m
  )
}

/**
 * After Start draft the steps are gone: the administrator sees the turn
 * rows, the commands, the pool, and Draft settings at the bottom. The
 * manager of the team on the turn sees the your-turn card, opens a player's
 * details, selects and confirms them; the turn moves to Draft Eagles, and
 * the screen still takes taps (the iOS freeze after a confirm).
 */
async function startedSummary(ctx: HarnessContext): Promise<void> {
  const { m, world, room, platform, as } = await onPhone(ctx)
  await as('ada')
  await tapRow(m, '^Start draft')
  await m.assertVisible({ text: '^Confirm start$', timeout: 15000 })
  await recorded(ctx, m, 'start-draft', async () => {
    await m.tapOn({ text: '^Confirm start$' })
  })
  await turnOnPhone(m, 1, 'Demo Hawks')
  await m.takeScreenshot({
    path: ctx.artifact('started-summary-' + platform + '.png')
  })
  const labels = await pageLabels(m)
  await ctx.checkpoint(
    'started-summary',
    {
      readBack: async () => {
        inOrder(
          labels,
          [
            '^Current pick · #1$',
            '^Next team: Round 1 Pick #2$',
            '^Pause draft',
            '^Finish draft',
            '^Draft pool · 6$',
            '^\\d+ available · 0 picked$',
            '^Draft settings$',
            '^League age cutoff',
            '^Age draft readings',
            '^Manual additions',
            '^1 assessment · 6 distinct players',
            '^Team order$',
            '^Pick order$',
            '^Snake order$'
          ],
          [
            ...SETUP,
            '^Undo latest pick',
            '^Pick history$',
            // Demo Hawks has its manager and no proxy: not the admin's turn.
            '^Your turn to pick\\.$'
          ]
        )
      }
    },
    m
  )

  // The manager of the team on the turn.
  await as('lou')
  await turnOnPhone(m, 1, 'Demo Hawks')
  await ctx.checkpoint(
    'your-turn',
    {
      expect: [
        { text: '^Your turn to pick\\.$', timeout: 20000 },
        { text: '^Pick player below\\.$' }
      ]
    },
    m
  )
  await m.takeScreenshot({
    path: ctx.artifact('your-turn-' + platform + '.png')
  })
  const hank = room.players.find(p => p.name === 'Hank Aaron')!
  await tapRow(m, '^Player details for Hank')
  await m.assertVisible({ text: '.*Original readings', timeout: 15000 })
  await m.tapOn({ text: '^Select player$', timeout: 15000 })
  await m.assertVisible({
    text: 'Confirming reserves this player and advances the turn to Draft Eagles.',
    timeout: 15000
  })
  await recorded(ctx, m, 'card-closes', async () => {
    await m.tapOn({ id: 'draft-confirm-pick' })
  })
  await turnOnPhone(m, 2, 'Draft Eagles')
  await m.assertNotVisible({ text: '^Your turn to pick\\.$', timeout: 15000 })
  // The next tap lands: another player's details open, and Done closes them.
  await tapRow(m, '^Player details for Zack')
  await ctx.checkpoint(
    'taps-after-confirm',
    { expect: [{ text: '.*Original readings', timeout: 15000 }] },
    m
  )
  await m.tapOn({ text: '^Done$', timeout: 15000 })
  await m.assertNotVisible({ text: '.*Original readings', timeout: 15000 })
  await m.scrollUntilVisible({
    element: { text: '^Pick history$' },
    direction: 'DOWN',
    timeout: 20000
  })
  const picks = await stackSql(ctx)(
    'select actor_id, player_id, team_id from draft_picks where draft_id=$1 and undone_at is null',
    [room.draft]
  )
  expect(picks.rows).deep.eq([
    {
      actor_id: world.accounts.lou.userId,
      player_id: hank.id,
      team_id: world.ids.hawks
    }
  ])
}

/** How far a settled sheet may stand from the screen's edge, in its pixels. */
const EDGE = 2

/**
 * The sheet `named` once it has come to rest, and the screen's height: its
 * bottom edge is the screen's, both as soon as it settles and later. (An
 * Android modal is first laid out without the room of the system's bars, so
 * a sheet that kept that place stood their height above the edge.)
 */
async function sheetAtBottom(
  m: Phone,
  what: string,
  named: (node: { id?: string; label: string }) => boolean,
  log: string[]
): Promise<number> {
  const read = async (): Promise<{ foot: number; tall: number }> => {
    const nodes = await shownNodes(m)
    const sheet = nodes.find(n => named({ id: n.id, label: label(n) }))?.bounds
    if (sheet == null) throw new Error(what + ': no sheet on screen')
    return {
      foot: sheet.y + sheet.height - screenHeight(nodes),
      tall: sheet.height
    }
  }
  await pause(700)
  const first = await read()
  await pause(1500)
  const later = await read()
  log.push(
    `${what}: ${Math.round(later.tall)} high, its bottom ${first.foot.toFixed(1)} from the screen's as it settles, ${later.foot.toFixed(1)} later`
  )
  for (const { foot } of [first, later])
    expect(Math.abs(foot), `${what}: from the screen's bottom`).lte(EDGE)
  expect(Math.abs(later.tall - first.tall), `${what}: its height`).lte(EDGE)
  return later.tall
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The sheets kept drawn while they leave stand on the screen's bottom edge
 * as soon as they have slid up: Remove team, whose failed save grows its
 * error line and moves only its top, Remove player and the results page's
 * Visible columns. Each change is recorded.
 */
async function sheetsAtBottom(ctx: HarnessContext): Promise<void> {
  const { m, world, room, platform, as } = await onPhone(ctx)
  const sql = stackSql(ctx)
  const file = ctx.artifact(`sheets-at-bottom-${platform}.log`)
  const log = [
    `$ npm run -s e2e -- run e2e/tests/league/draft/native-setup-summary.e2e.ts --scenario sheets-at-bottom --surface ${ctx.surface}`
  ]
  const confirm = (node: { id?: string; label: string }): boolean =>
    node.id?.endsWith('confirmed-action-sheet') === true ||
    node.label === 'Confirm change'
  try {
    await as('ada')
    await recorded(ctx, m, 'remove-team-opens', async () => {
      await tapRow(m, '^Remove Draft Eagles$')
      await m.assertVisible({ text: '^Remove team$', timeout: 15000 })
    })
    const asked = await sheetAtBottom(m, 'Remove team', confirm, log)

    // Every save finds the draft changed since the page last read it.
    const changing = { on: true }
    const changes = (async () => {
      while (changing.on) {
        await sql('update league_drafts set version=version+1 where id=$1', [
          room.draft
        ])
        await pause(250)
      }
    })()
    try {
      await recorded(ctx, m, 'remove-team-fails', async () => {
        await m.tapOn({ text: '^Remove team$' })
      })
    } finally {
      changing.on = false
      await changes
    }
    const refused = await sheetAtBottom(
      m,
      'Remove team with its error',
      confirm,
      log
    )
    expect(refused, 'the error line made the sheet taller').greaterThan(asked)
    await recorded(ctx, m, 'remove-team-closes', async () => {
      await m.tapOn({ text: '^Cancel$' })
    })
    await m.assertNotVisible({ text: '^Remove team$', timeout: 15000 })

    await tapRow(m, '^Player details for Zack')
    await m.tapOn({ text: '^Remove from draft pool$', timeout: 15000 })
    await m.assertVisible({ text: '^Remove player$', timeout: 15000 })
    await sheetAtBottom(m, 'Remove player', confirm, log)
    await m.tapOn({ text: '^Cancel$' })
    await m.assertNotVisible({ text: '^Remove player$', timeout: 15000 })

    await openInApp(
      m,
      ctx.app(platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'),
      appLink(
        '/groups/league/' +
          world.ids.league +
          '/assessments/' +
          room.source +
          '/results'
      )
    )
    await recorded(ctx, m, 'columns-opens', async () => {
      await m.tapOn({ text: '^Columns$', timeout: 20000 })
    })
    await sheetAtBottom(
      m,
      'Visible columns',
      node => node.id?.endsWith('assessment-columns-sheet') === true,
      log
    )
    await m.tapOn({ text: '^Done$' })
    await ctx.checkpoint(
      'sheets-closed',
      {
        expect: [
          { text: '^Visible columns$', absent: true },
          { text: '^Columns$', timeout: 15000 }
        ],
        readBack: async () => {
          const kept = await sql(
            'select team_id from draft_teams where draft_id=$1',
            [room.draft]
          )
          expect(kept.rows.length, 'both teams stay').eq(2)
        }
      },
      m
    )
  } finally {
    writeFileSync(file, log.join('\n') + '\n')
  }
}

export default defineHarness({
  id: 'league/draft/native-setup-summary',
  title:
    'A league administrator sets a draft up in numbered steps on a phone, starts it, and the manager on the turn picks with the screen still taking taps',
  kind: 'e2e',
  covers: [
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/DraftTeamOrder.tsx',
    'src/app/components/StepHeader.tsx',
    'src/app/components/Sheet.tsx',
    'src/app/components/useConfirmedAction.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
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
  faults: ['app-crash'],
  manual: false,
  scenarios: {
    'numbered-setup': numberedSetup,
    'started-summary': startedSummary,
    'rows-keep-buttons': rowsKeepButtons,
    'sheets-at-bottom': sheetsAtBottom
  }
})
