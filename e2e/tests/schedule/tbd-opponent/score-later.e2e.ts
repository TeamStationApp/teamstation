import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  apiAs,
  bodyText,
  chooseTeam,
  labelled,
  onWeb,
  open,
  openSide,
  pitchesOn,
  playHalves,
  proposed,
  ravensGameWithAwayTbd,
  RequestLog,
  seasonTeams,
  seeded,
  sees,
  sides,
  signedIn,
  type StackApi,
  tapButton,
  tapCss,
  TBD,
  teamFacts
} from '../../../rigs/schedule/gameScene'

/**
 * Scoring a game whose side is TBD (#203), on the `tbd-opponent` world:
 * Score on a game whose Away is TBD shows the open-side card first, and
 * Score against TBD plays it against a new placeholder team named TBD kept
 * by Ravens (E5); a season game with both sides TBD gets one placeholder a
 * side, kept by and under the season (E6); and a game with both teams named
 * is scored as before, with no placeholder made (E7). Scheduling such a game
 * is `schedule/tbd-opponent/schedule-later`.
 *
 * Every scenario drives Chromium at the phone width the plan's pictures use,
 * on the scoring screen, which draws its field in 3D, and reads what the
 * server holds through the stack's API.
 */

/** The field's positions, each made-up player's in batting order. */
const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF'] as const

/** The scoring pad's Ball button, below the last play's row that may also read Ball. */
const BALL = { text: 'Ball', below: { text: 'MORE' } }

/** Opens the game's scoring screen as the signed-in scorer. */
async function openScore(
  ctx: HarnessContext,
  web: WebSession,
  gameId: string
): Promise<void> {
  await open(ctx, web, `/games/${encodeURIComponent(gameId)}/score`)
}

/** Waits for the scoring pad, ready for a pitch. */
async function padReady(web: WebSession): Promise<void> {
  await eventually(async () => {
    const ready = await web.page.evaluate(() => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return ball != null && ball.getAttribute('aria-disabled') !== 'true'
    })
    expect(ready, 'the pad’s Ball button').equals(true)
  }, 60_000)
  await new Promise(resolve => setTimeout(resolve, 1500))
}

/**
 * Gives the batting TBD side nine placeholder players from the scoring
 * screen's Set Lineup, and saves its lineup.
 */
async function placeholderLineup(web: WebSession): Promise<void> {
  await tapCss(web, labelled('Set Lineup'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  await tapCss(web, '[aria-label="Roster"][aria-selected]')
  await new Promise(resolve => setTimeout(resolve, 800))
  await tapCss(web, labelled('Create Player'))
  await new Promise(resolve => setTimeout(resolve, 800))
  // An outside team's roster is placeholders: the count picker opens at once.
  await tapCss(web, labelled('Player count 9'))
  await eventually(async () => {
    // The page has no helpers for `?.` or `??`.
    const chosen = await web.page.evaluate(() => {
      const row = document.querySelector('[aria-label="Player count 9"]')
      return row == null ? null : row.getAttribute('aria-selected')
    })
    expect(chosen, 'nine players chosen').equals('true')
  }, 10_000)
  await tapCss(web, labelled('Create'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  // Each placeholder, tapped on the Lineup tab, bats in that order.
  await tapCss(web, '[aria-label="Lineup"][aria-selected]')
  for (const letter of 'ABCDEFGHI') {
    await tapCss(web, labelled(`Add TBD ${letter} to Lineup`))
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  await tapCss(web, labelled('Save Rosters'))
  await new Promise(resolve => setTimeout(resolve, 1500))
}

/** Calls `count` balls on the pad, each saved before the next. */
async function balls(
  web: WebSession,
  api: StackApi,
  gameId: string,
  count: number
): Promise<void> {
  for (let i = 0; i < count; i++) {
    const before = await pitchesOn(api, gameId)
    await web.m.tapOn(BALL)
    await eventually(async () => {
      expect(await pitchesOn(api, gameId), 'the pitch on the server').gt(before)
    }, 30_000)
    await new Promise(resolve => setTimeout(resolve, 600))
  }
}

/**
 * E5: the Ravens scorekeeper opens Score on a Ravens game whose Away is TBD.
 * The open-side card shows; Score against TBD puts one placeholder team
 * named TBD, kept by Ravens, on the Away side, and the game is scored
 * against it: two pitches, then balls until a run is walked in for Away.
 * Game Settings then refuses to give Away another team.
 */
async function scoreAgainstTbd(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { ravens, herons, heronsName } = world.ids
  const log = new RequestLog(ctx.artifact('scoring-fills-tbd.log'))
  const coach = await signedIn(ctx, 'ravensCoach')
  const gameId = await ravensGameWithAwayTbd(ctx, coach, world)
  const api = await apiAs(ctx, world.accounts.ravensScorekeeper)
  await log.get(api, `/games/${encodeURIComponent(gameId)}`)

  const web = await signedIn(ctx, 'ravensScorekeeper')
  await openScore(ctx, web, gameId)
  await sees(web, 'The opponent is TBD', 60_000)
  await sees(web, 'Choose the team in Game Settings before you score.')
  await ctx.checkpoint('scoring-gate', {
    expect: [
      { text: 'The opponent is TBD' },
      { text: 'Score against TBD' },
      { text: 'Choose team' }
    ]
  })
  await new Promise(resolve => setTimeout(resolve, 800))
  await web.m.takeScreenshot({ path: ctx.artifact('scoring-gate.png') })
  // The card alone writes nothing.
  expect(await sides(api, gameId)).deep.equals({ home: ravens, away: null })

  await tapButton(web, 'Score against TBD')
  await sees(web, 'Insufficient batting lineup.', 60_000)
  await placeholderLineup(web)
  await padReady(web)
  const filled = await sides(api, gameId)
  expect(filled.home).equals(ravens)
  expect(filled.away, 'the Away placeholder').not.equals(null)
  // The gate's write, the first lineup save, as the server now holds it,
  // and the team it put on Away.
  await log.get(api, `/games/${encodeURIComponent(gameId)}/lineups`)
  await log.get(api, `/games/${encodeURIComponent(gameId)}`)
  await log.get(api, `/teams/${encodeURIComponent(filled.away!)}`)
  expect(await teamFacts(api, filled.away!)).deep.include({
    id: filled.away,
    name: TBD,
    external: true,
    custodian: { kind: 'team', id: ravens }
  })
  await sees(web, TBD)

  // Two pitches, then balls until four walks force in Away's run.
  await balls(web, api, gameId, 2)
  await ctx.checkpoint('scoring-against-tbd', {
    expect: [{ text: TBD }, { text: 'Ball' }]
  })
  await web.m.takeScreenshot({
    path: ctx.artifact('scoring-against-tbd.png')
  })
  await balls(web, api, gameId, 14)
  await eventually(async () => {
    const game = await api.client.game(gameId)
    expect(game.awayScore, 'Away’s run').equals(1)
  }, 30_000)
  // Every play is in the top half: Away, the placeholder, batting.
  const halves = await playHalves(api, gameId)
  log.write(`curl "$API/games/${gameId}/events" (each play's half)`, halves)
  expect(halves.length, 'plays stored').gt(0)
  expect(new Set(halves)).deep.equals(new Set(['top']))

  // Away is a played game's team now: Game Settings may not change it.
  const settings = await signedIn(ctx, 'ravensCoach')
  await open(
    ctx,
    settings,
    `/games/${encodeURIComponent(gameId)}/settings`,
    'Game Settings'
  )
  await openSide(settings, `${TBD}, Away`)
  await chooseTeam(settings, heronsName, herons)
  await tapButton(settings, 'Save')
  await sees(settings, 'Keep played games on their original teams')
  expect(await sides(api, gameId)).deep.equals(filled)
}

/**
 * E6: the season's scorekeeper, who holds no team role, opens Score on a
 * season game with both sides TBD. The card says both teams are TBD; Score
 * against TBD makes two placeholders, one a side, each kept by the season
 * and under it but not competing in it; the scoring screen opens on both,
 * and a pitch is kept.
 */
async function seasonBothScored(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { season } = world.ids
  const log = new RequestLog(ctx.artifact('season-both-scored.log'))
  const admin = await apiAs(ctx, world.accounts.seasonAdmin)
  const gameId = await proposed(
    log,
    admin,
    world,
    { kind: 'season', id: season },
    { home: null, away: null },
    'tbd-both'
  )
  expect(await sides(admin, gameId)).deep.equals({ home: null, away: null })
  const teamsBefore = await seasonTeams(admin, season)

  const web = await signedIn(ctx, 'seasonScorekeeper')
  await openScore(ctx, web, gameId)
  await sees(web, 'Both teams are TBD', 60_000)
  await ctx.checkpoint('scoring-gate-both', {
    expect: [{ text: 'Both teams are TBD' }, { text: 'Score against TBD' }]
  })
  await tapButton(web, 'Score against TBD')
  // Neither side has anybody: the screen asks for a pitcher.
  await sees(web, 'Assign a pitcher', 60_000)
  const scorer = await apiAs(ctx, world.accounts.seasonScorekeeper)
  const filled = await sides(scorer, gameId)
  expect(filled.home).not.equals(null)
  expect(filled.away).not.equals(null)
  expect(filled.home).not.equals(filled.away)
  for (const team of [filled.home!, filled.away!]) {
    await log.get(scorer, `/teams/${encodeURIComponent(team)}`)
    expect(await teamFacts(scorer, team)).deep.equals({
      id: team,
      name: TBD,
      external: true,
      custodian: { kind: 'season', id: season },
      parentSeasons: [season],
      competesIn: []
    })
  }
  // The season gained the two, under it but not competing in it.
  expect(await seasonTeams(admin, season)).deep.equals({
    children: [...teamsBefore.children, filled.home!, filled.away!].sort(),
    competing: teamsBefore.competing
  })
  // Each side's nine guests and its lineup of them, as the season's
  // scorekeeper makes them, home first; then the screen, read again,
  // takes a pitch.
  for (const [side, name] of [
    ['home', 'Home'],
    ['away', 'Away']
  ] as const) {
    const guests = []
    for (const [i, position] of POSITIONS.entries())
      guests.push(
        await scorer.client.createGuestPlayer(gameId, side, {
          firstName: name,
          lastName: String(i + 1),
          jersey: String(i + 1),
          positions: [position],
          bats: 'right',
          throws: 'right'
        })
      )
    const read = await scorer.client.gameLineups(gameId)
    const body = {
      side,
      base: read.digest,
      players: guests.map(guest => ({
        gumboId: guest.gumboId,
        fullName: guest.shortName,
        jersey: guest.jersey ?? ''
      })),
      battingOrder: guests.map((_, i) => i),
      defense: Object.fromEntries(POSITIONS.map((position, i) => [position, i]))
    }
    const saved = await scorer.client.saveLineups(gameId, body)
    log.write(
      `curl -X POST "$API/games/${gameId}/lineups" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '${JSON.stringify(body)}'`,
      `200 ${JSON.stringify({ [side]: saved[side].teamId, digest: saved.digest })}`
    )
    expect(saved[side].teamId).equals(
      side === 'home' ? filled.home : filled.away
    )
  }
  await openScore(ctx, web, gameId)
  await padReady(web)
  await ctx.checkpoint('season-both-scoring', {
    expect: [{ text: TBD }, { text: 'Ball' }]
  })
  await balls(web, scorer, gameId, 1)
  expect(await sides(scorer, gameId)).deep.equals(filled)
}

/**
 * E7: a season game of Ravens and Herons, accepted at once as both are
 * active members, is scored as any game is: no open-side card, no team
 * made, and its sides stay Ravens and Herons.
 */
async function namedGame(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { season, ravens, herons } = world.ids
  const log = new RequestLog(ctx.artifact('named-game-unchanged.log'))
  const admin = await apiAs(ctx, world.accounts.seasonAdmin)
  const teamsBefore = await seasonTeams(admin, season)
  await log.get(admin, `/seasons/${encodeURIComponent(season)}`)
  const gameId = await proposed(
    log,
    admin,
    world,
    { kind: 'season', id: season },
    { home: ravens, away: herons },
    'tbd-named'
  )
  const web = await signedIn(ctx, 'ravensScorekeeper')
  await openScore(ctx, web, gameId)
  await padReady(web)
  expect(await bodyText(web)).not.includes('The opponent is TBD')
  const scorer = await apiAs(ctx, world.accounts.ravensScorekeeper)
  await balls(web, scorer, gameId, 1)
  // The lineups and the pitch, as the server holds them after the scoring
  // screen's writes, on the game's own two teams.
  await log.get(scorer, `/games/${encodeURIComponent(gameId)}/lineups`)
  await log.get(scorer, `/games/${encodeURIComponent(gameId)}`)
  expect(await sides(scorer, gameId)).deep.equals({
    home: ravens,
    away: herons
  })
  await log.get(admin, `/seasons/${encodeURIComponent(season)}`)
  expect(await seasonTeams(admin, season), 'the season’s teams').deep.equals(
    teamsBefore
  )
}

export default defineHarness({
  id: 'schedule/tbd-opponent/score-later',
  title:
    'Scoring a game whose team is TBD first plays it against a placeholder named TBD, and a named game makes none',
  kind: 'e2e',
  covers: [
    'src/app/scoring/OpenSideGate.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/scoringSource.ts',
    'src/server/games/openSides.ts',
    'src/common/openSides.ts',
    'src/server/dev/fixtures/tbdOpponent.ts'
  ],
  stack: 'isolated',
  fixtures: ['tbd-opponent'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 6,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'score-against-tbd': scoreAgainstTbd,
    'season-both-scored': seasonBothScored,
    'named-game': namedGame
  }
})
