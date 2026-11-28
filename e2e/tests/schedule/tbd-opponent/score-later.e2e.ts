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
  gone,
  inPlace,
  labelled,
  onWeb,
  open,
  openSide,
  painted,
  pitchesOn,
  playHalves,
  proposed,
  ravensGameWithAwayTbd,
  divisionTeams,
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
 * by Ravens (E5); a division game with both sides TBD gets one placeholder a
 * side, kept by and under the division (E6); and a game with both teams named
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

/**
 * Waits for the scoring pad to take a pitch: its Ball button enabled and in
 * place, and no save in flight.
 */
async function padIdle(web: WebSession, timeout = 30_000): Promise<void> {
  await eventually(async () => {
    const ready = await web.page.evaluate(() => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return (
        ball != null &&
        ball.getAttribute('aria-disabled') !== 'true' &&
        document.querySelector('[data-testid="scoringSaveStatus"]') == null
      )
    })
    expect(ready, 'the pad’s Ball button, with no save in flight').equals(true)
  }, timeout)
  await inPlace(web, '[aria-label="Ball"]')
}

/** Waits for the scoring screen: its 3D field drawn, and the pad idle. */
async function padReady(web: WebSession): Promise<void> {
  await inPlace(web, 'canvas[data-field-ready="true"]', 60_000)
  await padIdle(web, 60_000)
}

/**
 * Gives the batting TBD side nine placeholder players from the scoring
 * screen's Set Lineup, and saves its lineup.
 */
async function placeholderLineup(web: WebSession): Promise<void> {
  // Each tap waits for its target to be in place: the editor and the
  // player sheet slide in.
  await tapCss(web, labelled('Set Lineup'))
  await tapCss(web, '[aria-label="Roster"][aria-selected]')
  await tapCss(web, labelled('Create Player'))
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
  // The sheet closes once the nine are made.
  await gone(web, labelled('Player count 9'))
  // Each placeholder, tapped on the Lineup tab, bats in that order, and
  // leaves the bench once it is in the lineup.
  await tapCss(web, '[aria-label="Lineup"][aria-selected]')
  for (const letter of 'ABCDEFGHI') {
    await tapCss(web, labelled(`Add TBD ${letter} to Lineup`))
    await gone(web, labelled(`Add TBD ${letter} to Lineup`))
  }
  await tapCss(web, labelled('Save Rosters'))
  await gone(web, labelled('Save Rosters'), 30_000)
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
    await padIdle(web)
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
  const coach = await signedIn(ctx, 'ravensCoach')
  const gameId = await ravensGameWithAwayTbd(ctx, coach, world)
  const api = await apiAs(ctx, world.accounts.ravensScorekeeper)

  const web = await signedIn(ctx, 'ravensScorekeeper')
  await openScore(ctx, web, gameId)
  await sees(web, 'The opponent is TBD', 60_000)
  await sees(web, 'Choose the team in Game Settings before you score.')
  await painted(web)
  await ctx.checkpoint('scoring-gate', {
    expect: [
      { text: 'The opponent is TBD' },
      { text: 'Score against TBD' },
      { text: 'Choose team' }
    ],
    // The card alone writes nothing.
    readBack: async () => {
      expect(await sides(api, gameId)).deep.equals({
        home: ravens,
        away: null
      })
    }
  })
  await web.m.takeScreenshot({ path: ctx.artifact('scoring-gate.png') })

  await tapButton(web, 'Score against TBD')
  await sees(web, 'Insufficient batting lineup.', 60_000)
  await placeholderLineup(web)
  await padReady(web)
  const filled = await sides(api, gameId)
  expect(filled.home).equals(ravens)
  expect(filled.away, 'the Away placeholder').not.equals(null)
  await sees(web, TBD)

  // Two pitches, then balls until four walks force in Away's run.
  await balls(web, api, gameId, 2)
  await ctx.checkpoint('scoring-against-tbd', {
    expect: [{ text: TBD }, { text: 'Ball' }],
    // The gate's write put one placeholder named TBD, kept by Ravens, on Away.
    readBack: async () => {
      expect(await teamFacts(api, filled.away!)).deep.include({
        id: filled.away,
        name: TBD,
        external: true,
        custodian: { kind: 'team', id: ravens }
      })
    }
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
  await ctx.checkpoint('played-away-kept', {
    expect: [{ text: 'Keep played games on their original teams' }],
    readBack: async () => {
      expect(await sides(api, gameId)).deep.equals(filled)
    }
  })
}

/**
 * E6: the division's scorekeeper, who holds no team role, opens Score on a
 * division game with both sides TBD. The card says both teams are TBD; Score
 * against TBD makes two placeholders, one a side, each kept by the division
 * and under it but not competing in it; the scoring screen opens on both,
 * and a pitch is kept.
 */
async function divisionBothScored(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { division } = world.ids
  const admin = await apiAs(ctx, world.accounts.divisionAdmin)
  const gameId = await proposed(
    admin,
    world,
    { kind: 'division', id: division },
    { home: null, away: null },
    'tbd-both'
  )
  expect(await sides(admin, gameId)).deep.equals({ home: null, away: null })
  const teamsBefore = await divisionTeams(admin, division)

  const web = await signedIn(ctx, 'divisionScorekeeper')
  await openScore(ctx, web, gameId)
  await sees(web, 'Both teams are TBD', 60_000)
  await ctx.checkpoint('scoring-gate-both', {
    expect: [{ text: 'Both teams are TBD' }, { text: 'Score against TBD' }]
  })
  await tapButton(web, 'Score against TBD')
  // Neither side has anybody: the screen asks for a pitcher.
  await sees(web, 'Assign a pitcher', 60_000)
  const scorer = await apiAs(ctx, world.accounts.divisionScorekeeper)
  const filled = await sides(scorer, gameId)
  expect(filled.home).not.equals(null)
  expect(filled.away).not.equals(null)
  expect(filled.home).not.equals(filled.away)
  for (const team of [filled.home!, filled.away!]) {
    expect(await teamFacts(scorer, team)).deep.equals({
      id: team,
      name: TBD,
      external: true,
      custodian: { kind: 'division', id: division },
      parentDivisions: [division],
      competesIn: []
    })
  }
  // The division gained the two, under it but not competing in it.
  expect(await divisionTeams(admin, division)).deep.equals({
    children: [...teamsBefore.children, filled.home!, filled.away!].sort(),
    competing: teamsBefore.competing
  })
  // Each side's nine guests and its lineup of them, as the division's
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
    expect(saved[side].teamId).equals(
      side === 'home' ? filled.home : filled.away
    )
  }
  await openScore(ctx, web, gameId)
  await padReady(web)
  await ctx.checkpoint('division-both-scoring', {
    expect: [{ text: TBD }, { text: 'Ball' }]
  })
  await balls(web, scorer, gameId, 1)
  await ctx.checkpoint('division-both-pitch', {
    expect: [{ text: TBD }],
    readBack: async () => {
      expect(await pitchesOn(scorer, gameId), 'the pitch kept').gt(0)
      expect(await sides(scorer, gameId)).deep.equals(filled)
    }
  })
}

/**
 * E7: a division game of Ravens and Herons, accepted at once as both are
 * active members, is scored as any game is: no open-side card, no team
 * made, and its sides stay Ravens and Herons.
 */
async function namedGame(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { division, ravens, herons } = world.ids
  const admin = await apiAs(ctx, world.accounts.divisionAdmin)
  const teamsBefore = await divisionTeams(admin, division)
  const gameId = await proposed(
    admin,
    world,
    { kind: 'division', id: division },
    { home: ravens, away: herons },
    'tbd-named'
  )
  const web = await signedIn(ctx, 'ravensScorekeeper')
  await openScore(ctx, web, gameId)
  await padReady(web)
  expect(await bodyText(web)).not.includes('The opponent is TBD')
  const scorer = await apiAs(ctx, world.accounts.ravensScorekeeper)
  await balls(web, scorer, gameId, 1)
  // The pitch, as the server holds it after the scoring screen's writes, on
  // the game's own two teams, and the division with no team made.
  await ctx.checkpoint('named-game-scored', {
    expect: [{ text: 'Ball' }, { text: 'The opponent is TBD', absent: true }],
    readBack: async () => {
      expect(await pitchesOn(scorer, gameId), 'the pitch kept').gt(0)
      expect(await sides(scorer, gameId)).deep.equals({
        home: ravens,
        away: herons
      })
      expect(
        await divisionTeams(admin, division),
        'the division’s teams'
      ).deep.equals(teamsBefore)
    }
  })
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
    'division-both-scored': divisionBothScored,
    'named-game': namedGame
  }
})
