import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  apiAs,
  guardiansWorld,
  shown,
  signedIn,
  sqlRows,
  tabNames,
  tap,
  topButtons,
  visit,
  where
} from '../../../rigs/people/guardianPages'
import {
  containing,
  literal,
  teamRowsOf,
  teamRowText
} from '../../../rigs/people/guardianPagesLogic'

/** The highlight rows' labels: `<team> Double, <when>`. */
async function highlightRows(
  session: WebSession,
  team: string
): Promise<string[]> {
  return (
    await session.web.evaluate(
      (name: string) =>
        [
          ...document.querySelectorAll(
            `[role="button"][aria-label^="${name} "]`
          )
        ].map(node => node.getAttribute('aria-label')),
      team
    )
  ).map(label => label ?? '')
}

/**
 * Waits for a Teams tab row of `team` on the screen on top: a button that
 * reads the team's initials and then its name, as `teamRowsOf` keeps.
 */
async function teamRowShown(session: WebSession, team: string): Promise<void> {
  await session.web.waitFor(
    (name: string) =>
      [
        ...document.querySelectorAll('[data-scene-role="top"] [role="button"]')
      ].some(node => {
        const text = String(node.textContent)
        const at = text.indexOf(name)
        return at > 0 && /^[A-Z0-9]+$/.test(text.slice(0, at))
      }),
    { timeout: 20000 },
    team
  )
}

/** The video filter's pill, as it reads. */
async function pill(session: WebSession): Promise<string> {
  return (
    (await session.web.evaluate(() => {
      const node = document.querySelector('[aria-label="Filter videos"]')
      return node === null ? null : node.textContent
    })) ?? ''
  )
}

/**
 * The Player screen opened from a team: the team's coach opens a player
 * from the roster and finds Videos and Stats narrowed to that team, a
 * filter pill over the videos, a Teams tab, and Settings holding the name,
 * the jersey, the positions and the hands. The player's guardian reads the
 * Teams tab with every team the child plays on, newest first.
 */
async function player(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { ids, nonce } = world
  const { makeId } = await import('../../../../src/common/ids')
  // A Hawks game outside any division, with one highlight of Alfonso's, so a
  // division narrows the Hawks' videos; and a stat line for Alfonso in all
  // three games, so the filter has Demo Regular to offer.
  const extra = {
    id: makeId('game'),
    videoId: makeId('video'),
    startAt: new Date('2026-10-03T18:00:00Z')
  }
  await sqlRows(
    ctx,
    `INSERT INTO games (id, home_team_id, away_team_id, division_id, start_at, venue, status, home_score, away_score, timezone)
     VALUES ($1, $2, $3, NULL, $4, 'Demo Field', 'final', 4, 1, 'UTC')`,
    [extra.id, ids.teamA, ids.standaloneTeam, extra.startAt.toISOString()]
  )
  await sqlRows(
    ctx,
    `INSERT INTO videos (id, game_id, kind, title, storage, status, start_at, duration_sec)
     VALUES ($1, $2, 'program', 'Demo game video', 'spaces', 'ready', $3, $4)`,
    [
      extra.videoId,
      extra.id,
      extra.startAt.toISOString(),
      Number(ids.videoSeconds)
    ]
  )
  const at = new Date(extra.startAt.getTime() + 30 * 60_000).toISOString()
  await sqlRows(
    ctx,
    'INSERT INTO events (id, "gameId", "startTime", "battingTeamId", gumbo) VALUES ($1, $2, $3, $4, $5::jsonb)',
    [
      `evt_guardians_${nonce}_extra`,
      extra.id,
      at,
      ids.teamA,
      JSON.stringify({
        about: {
          atBatIndex: 0,
          inning: 1,
          halfInning: 'bottom',
          isScoringPlay: false,
          startTime: at
        },
        result: { eventType: 'double', awayScore: 0, homeScore: 0 },
        credits: [
          {
            eventType: 'double',
            label: 'Double: Alfonso S',
            teamId: ids.teamA,
            creditUserId: Number(ids.alfonsoGumbo),
            credit: { name: 'Alfonso S', role: 'batter', position: null }
          }
        ]
      })
    ]
  )
  for (const gameId of [ids.game1, ids.game2, extra.id])
    await sqlRows(
      ctx,
      `INSERT INTO game_player_stats (id, game_id, gumbo_id, team_id, pa, ab, h, singles, computed_at)
       VALUES ($1, $2, $3, $4, 4, 4, 1, 1, now())`,
      [makeId('gamePlayerStats'), gameId, Number(ids.alfonsoGumbo), ids.teamA]
    )

  // The coach opens Alfonso from the roster.
  const coach = await signedIn(ctx, 'teamCoach')
  await visit(ctx, coach, `/teams/${ids.teamA}?tab=team`)
  await shown(coach, 'PLAYERS')
  await coach.m.tapOn({ css: '[aria-label^="Alfonso S"]', timeout: 15000 })
  await waitForCss(coach, '[aria-label="Filter videos"]', {
    timeout: 20000
  })
  await shown(coach, 'Home run')
  const opened = await where(coach)
  expect(opened.pathname).equals(`/players/${ids.alfonso}`)
  expect(opened.search).equals(`?onTeam=${ids.teamA}`)
  expect(await tabNames(coach)).deep.equals(['Videos', 'Stats', 'Teams'])
  // Narrowed to the Hawks: the pill says so, and every row is a Hawks play,
  // the division's four and the game outside it.
  expect(await pill(coach)).includes(ids.teamAName)
  const hawks = await highlightRows(coach, ids.teamAName)
  expect(hawks).has.length(5)
  expect(hawks.filter(label => label.includes('Oct 3, 2026'))).has.length(1)
  await ctx.checkpoint(
    'player-team',
    {
      expect: [
        { text: literal('Filter videos') },
        { text: containing('Home run') }
      ]
    },
    coach.m
  )

  // A division narrows the list to its games.
  await coach.m.tapOn({ css: '[aria-label="Filter videos"]', timeout: 15000 })
  await shown(coach, 'Which games?')
  // The choice reads the division's name over its year (the world's Demo
  // Regular is 2026's), and a radio is found by its whole accessible name:
  // maestro-d matches text with a role exactly, never as a pattern.
  await coach.m.tapOn({
    text: `${ids.divisionAName} 2026`,
    role: 'radio',
    timeout: 15000
  })
  await tap(coach, 'Show these')
  await coach.web.waitFor(
    (name: string) =>
      document.querySelectorAll(`[role="button"][aria-label^="${name} "]`)
        .length === 4,
    { timeout: 20000 },
    ids.teamAName
  )
  const regular = await highlightRows(coach, ids.teamAName)
  expect(regular).has.length(4)
  expect(regular.filter(label => label.includes('Oct 3, 2026'))).deep.equals([])
  expect(await pill(coach)).includes(ids.divisionAName)
  expect((await where(coach)).searchParams.get('vdivision')).equals(
    ids.divisionA
  )

  // Teams: only the teams the coach can see, each once with Alfonso's number
  // there; the game outside any division adds no second Hawks row.
  await tap(coach, 'Teams', 'tab')
  // The division's name is already on the Videos pane's pill: the tab is
  // there once a team row is.
  await teamRowShown(coach, ids.teamAName)
  const coachRows = teamRowsOf(await topButtons(coach), [
    ids.teamAName,
    ids.secondTeamName
  ])
  expect(coachRows).has.length(1)
  expect(
    coachRows[0].endsWith(
      teamRowText({
        team: ids.teamAName,
        division: ids.divisionAName,
        positions: ['SS', '2B'],
        jersey: '7'
      })
    )
  ).equals(true)
  expect((await where(coach)).searchParams.get('tab')).equals('teams')

  // Settings beside the team: the name a roster manager may correct, the
  // jersey and positions, and the hands.
  await tap(coach, 'Player settings')
  await waitForCss(coach, 'input[aria-label="Jersey number"]', {
    timeout: 20000
  })
  const form = await coach.web.evaluate(() => ({
    name: [
      document.querySelector<HTMLInputElement>(
        'input[aria-label="First name"]'
      )!.value,
      document.querySelector<HTMLInputElement>('input[aria-label="Last name"]')!
        .value
    ],
    jersey: document.querySelector<HTMLInputElement>(
      'input[aria-label="Jersey number"]'
    )!.value,
    // The positions are spots on a field, each a button that says whether
    // it is selected.
    on: [
      ...document.querySelectorAll(
        '[role="button"][aria-selected="true"][aria-label^="Player position "]'
      )
    ]
      .map(node =>
        String(node.getAttribute('aria-label')).replace('Player position ', '')
      )
      .sort((a, b) => a.localeCompare(b)),
    hands: [...document.querySelectorAll('[role="radio"]')].map(node =>
      String(node.getAttribute('aria-label'))
    )
  }))
  expect(form.name).deep.equals(['Alfonso', 'Soriano'])
  expect(form.jersey).equals('7')
  expect(form.on).deep.equals(['2B', 'SS'])
  // Opened for a team, Settings holds the hands beside the jersey and
  // positions.
  expect(form.hands).deep.equals([
    'Throws Left',
    'Throws Right',
    'Bats Left',
    'Bats Switch',
    'Bats Right'
  ])
  await ctx.checkpoint(
    'player-settings-team',
    {
      readBack: async () => {
        // What the form shows is what the team has saved for him.
        const asCoach = await apiAs(ctx, world.accounts.teamCoach)
        const roster = await asCoach('GET', `/teams/${ids.teamA}/roster`)
        expect(
          (roster.body as Array<{ userId: string }>).find(
            row => row.userId === ids.alfonso
          )
        ).deep.include({ jersey: form.jersey, positions: ['SS', '2B'] })
      }
    },
    coach.m
  )

  // The guardian sees every team Alfonso plays on, newest division first.
  const guardian = await signedIn(ctx, 'guardian')
  await visit(
    ctx,
    guardian,
    `/players/${ids.alfonso}?tab=teams&onTeam=${ids.teamA}`
  )
  await shown(guardian, ids.secondTeamName)
  await teamRowShown(guardian, ids.secondTeamName)
  expect(await tabNames(guardian)).deep.equals([
    'Videos',
    'Stats',
    'Walk-up',
    'Teams'
  ])
  const guardianRows = teamRowsOf(await topButtons(guardian), [
    ids.teamAName,
    ids.secondTeamName
  ])
  expect(guardianRows).has.length(2)
  expect(
    guardianRows[0].endsWith(
      teamRowText({
        team: ids.secondTeamName,
        division: ids.playoffsName,
        positions: ['P'],
        jersey: '9'
      })
    )
  ).equals(true)
  expect(
    guardianRows[1].endsWith(
      teamRowText({
        team: ids.teamAName,
        division: ids.divisionAName,
        positions: ['SS', '2B'],
        jersey: '7'
      })
    )
  ).equals(true)
  await ctx.checkpoint(
    'player-teams-tab',
    { expect: [{ text: containing(ids.secondTeamName) }] },
    guardian.m
  )
}

export default defineHarness({
  id: 'people/players/team-player',
  title:
    'A player opened from a team: videos and stats narrowed to it, its Teams tab, and Settings beside it',
  kind: 'e2e',
  covers: [
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/PlayerTeamsTab.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/server/routes/players.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: { player }
})
