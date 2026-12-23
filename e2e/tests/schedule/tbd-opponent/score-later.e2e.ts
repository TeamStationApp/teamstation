import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { type CoachApp, openCoachApp } from '../../../rigs/coach/coachApp'
import {
  apiAs,
  bodyText,
  chooseTeam,
  GATE,
  gateChoice,
  gateUp,
  gone,
  heroOffers,
  inPlace,
  labelled,
  lineUpGuests,
  onWeb,
  open,
  openSide,
  painted,
  pitchesOn,
  playHalves,
  present,
  proposed,
  ravensGameWithAwayTbd,
  seasonTeams,
  seeded,
  sees,
  sides,
  signedIn,
  type StackApi,
  tapButton,
  tapCss,
  tapHero,
  tapScoring,
  tapStill,
  TBD,
  teamFacts,
  until
} from '../../../rigs/schedule/gameScene'

/**
 * Scoring a game whose side is TBD (#203), on the `tbd-opponent` world:
 * Score on a game whose Away is TBD shows the open-side sheet first, and
 * Score against TBD plays it against a new placeholder team named TBD kept
 * by Ravens (E5); a season game with both sides TBD gets one placeholder a
 * side, kept by and under the season (E6), reached by its Score button too
 * (E7); a coach who does not score fills the side with his lineup (E8); and
 * a game with both teams named is scored as before, with no placeholder made
 * (E9). Scheduling such a game
 * is `schedule/tbd-opponent/schedule-later`.
 *
 * Every scenario drives Chromium at the phone width the plan's pictures use,
 * on the scoring screen, which draws its field in 3D, and reads what the
 * server holds through the stack's API.
 */

/** The scoring pad's Ball button, below the last play's row that may also read Ball. */
const BALL = { text: 'Ball', below: { text: 'MORE' } }

/** The browser an app opened on the web runs in. */
function browserOf(app: CoachApp): WebSession {
  if (app.web == null) throw new Error('This scenario runs in a browser')
  return app.web
}

/** Fails if anything on the page matches `css` now. */
async function missing(session: WebSession, css: string): Promise<void> {
  const found = await session.web.evaluate(
    (selector: string) => document.querySelector(selector) != null,
    css
  )
  expect(found, `${css} on the page`).equals(false)
}

/** Opens the game's scoring screen as the signed-in scorer. */
async function openScore(
  ctx: HarnessContext,
  session: WebSession,
  gameId: string
): Promise<void> {
  await open(ctx, session, `/games/${encodeURIComponent(gameId)}/score`)
}

/**
 * Waits for the scoring pad to take a pitch: its Ball button enabled and in
 * place, and no save in flight.
 */
async function padIdle(session: WebSession, timeout = 30_000): Promise<void> {
  await until(
    session,
    'the pad’s Ball button, with no save in flight',
    timeout,
    () => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return (
        ball != null &&
        ball.getAttribute('aria-disabled') !== 'true' &&
        document.querySelector('[data-testid="scoringSaveStatus"]') == null
      )
    }
  )
  await inPlace(session, '[aria-label="Ball"]')
}

/** Waits for the scoring screen: its 3D field drawn, and the pad idle. */
async function padReady(session: WebSession): Promise<void> {
  await inPlace(session, 'canvas[data-field-ready="true"]', 60_000)
  await padIdle(session, 60_000)
}

/**
 * Gives the batting TBD side nine placeholder players from the scoring
 * screen's Set Lineup, and saves its lineup.
 */
async function placeholderLineup(session: WebSession): Promise<void> {
  // Each tap waits for its target to be in place: the editor and the
  // player sheet slide in.
  await tapCss(session, labelled('Set Lineup'))
  await tapCss(session, '[aria-label="Roster"][aria-selected]')
  await tapCss(session, labelled('Create Player'))
  // An outside team's roster is placeholders: the count picker opens at once.
  await tapCss(session, labelled('Player count 9'))
  await present(session, '[aria-label="Player count 9"][aria-selected="true"]')
  await tapCss(session, labelled('Create'))
  // The sheet closes once the nine are made.
  await gone(session, labelled('Player count 9'))
  // Each placeholder, tapped on the Lineup tab, bats in that order, and
  // leaves the bench once it is in the lineup.
  await tapCss(session, '[aria-label="Lineup"][aria-selected]')
  for (const letter of 'ABCDEFGHI') {
    await tapCss(session, labelled(`Add TBD ${letter} to Lineup`))
    await gone(session, labelled(`Add TBD ${letter} to Lineup`))
  }
  await tapCss(session, labelled('Save Rosters'))
  await gone(session, labelled('Save Rosters'), 30_000)
}

/** Calls `count` balls on the pad, each saved before the next. */
async function balls(
  session: WebSession,
  api: StackApi,
  gameId: string,
  count: number
): Promise<void> {
  for (let i = 0; i < count; i++) {
    const before = await pitchesOn(api, gameId)
    await session.m.tapOn(BALL)
    await eventually(async () => {
      expect(await pitchesOn(api, gameId), 'the pitch on the server').gt(before)
    }, 30_000)
    await padIdle(session)
  }
}

/**
 * E5: the Ravens scorekeeper opens Score on a Ravens game whose Away is TBD.
 * The open-side sheet shows; Score against TBD puts one placeholder team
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

  const app = await openCoachApp(ctx, 'ravensScorekeeper')
  const session = browserOf(app)
  await app.openGame(gameId)
  await heroOffers(session, ['Score'])
  await tapScoring(session)
  await gateUp(session, 'The opponent is TBD')
  await painted(session)
  await ctx.checkpoint('scoring-gate', {
    expect: [
      { text: 'The opponent is TBD' },
      { text: 'Choose the team in Game Settings before you score.*' },
      { text: 'Score against TBD' },
      { text: 'Choose team' }
    ],
    // The sheet alone writes nothing.
    readBack: async () => {
      expect(await sides(api, gameId)).deep.equals({
        home: ravens,
        away: null
      })
    }
  })
  await session.m.takeScreenshot({
    path: ctx.artifact('open-side-card-after.png')
  })

  await tapStill(session, gateChoice('Score against TBD'))
  await sees(session, 'Insufficient batting lineup.', 60_000)
  await placeholderLineup(session)
  await padReady(session)
  const filled = await sides(api, gameId)
  expect(filled.home).equals(ravens)
  expect(filled.away, 'the Away placeholder').not.equals(null)
  await sees(session, TBD)

  // Two pitches, then balls until four walks force in Away's run.
  await balls(session, api, gameId, 2)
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
  await session.m.takeScreenshot({
    path: ctx.artifact('scoring-against-tbd.png')
  })
  await balls(session, api, gameId, 14)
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
 * E6: the season's scorekeeper, who holds no team role, opens Score on a
 * season game with both sides TBD. The sheet says both teams are TBD; Score
 * against TBD makes two placeholders, one a side, each kept by the season
 * and under it but not competing in it; the scoring screen opens on both,
 * and a pitch is kept.
 */
async function seasonBothScored(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { season } = world.ids
  const admin = await apiAs(ctx, world.accounts.seasonAdmin)
  const gameId = await proposed(
    admin,
    world,
    { kind: 'season', id: season },
    { home: null, away: null },
    'tbd-both'
  )
  expect(await sides(admin, gameId)).deep.equals({ home: null, away: null })
  const teamsBefore = await seasonTeams(admin, season)

  const session = await signedIn(ctx, 'seasonScorekeeper')
  await openScore(ctx, session, gameId)
  await gateUp(session, 'Both teams are TBD')
  await ctx.checkpoint('scoring-gate-both', {
    expect: [{ text: 'Both teams are TBD' }, { text: 'Score against TBD' }]
  })
  await tapStill(session, gateChoice('Score against TBD'))
  // Neither side has anybody: the screen asks for a pitcher.
  await sees(session, 'Assign a pitcher', 60_000)
  const scorer = await apiAs(ctx, world.accounts.seasonScorekeeper)
  const filled = await sides(scorer, gameId)
  expect(filled.home).not.equals(null)
  expect(filled.away).not.equals(null)
  expect(filled.home).not.equals(filled.away)
  for (const team of [filled.home!, filled.away!]) {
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
    const teamId = await lineUpGuests(scorer, gameId, side, name)
    expect(teamId).equals(side === 'home' ? filled.home : filled.away)
  }
  await openScore(ctx, session, gameId)
  await padReady(session)
  await ctx.checkpoint('season-both-scoring', {
    expect: [{ text: TBD }, { text: 'Ball' }]
  })
  await balls(session, scorer, gameId, 1)
  await ctx.checkpoint('season-both-pitch', {
    expect: [{ text: TBD }],
    readBack: async () => {
      expect(await pitchesOn(scorer, gameId), 'the pitch kept').gt(0)
      expect(await sides(scorer, gameId)).deep.equals(filled)
    }
  })
}

/**
 * E7: the season's scorekeeper reaches scoring by the Score button of a
 * season game with both sides TBD, before the first scoring write and after
 * it. Cancel changes nothing and comes back to the game's page; Choose team
 * opens Game Settings; Score against TBD gives each side its own placeholder,
 * and the game then opens in scoring with no sheet.
 */
async function bothTbdScoreButton(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { season } = world.ids
  const gameId = await proposed(
    await apiAs(ctx, world.accounts.seasonAdmin),
    world,
    { kind: 'season', id: season },
    { home: null, away: null },
    'tbd-button'
  )
  const scorer = await apiAs(ctx, world.accounts.seasonScorekeeper)
  const unnamed = { home: null, away: null }
  const app = await openCoachApp(ctx, 'seasonScorekeeper')
  const session = browserOf(app)
  await app.openGame(gameId)
  await heroOffers(session, ['Score'])
  await tapScoring(session)
  await gateUp(session, 'Both teams are TBD')
  await painted(session)
  await ctx.checkpoint('score-button-gate', {
    expect: [
      { text: 'Both teams are TBD' },
      { text: 'Score against TBD' },
      { text: 'Choose team' }
    ]
  })
  await session.m.takeScreenshot({
    path: ctx.artifact('open-side-card-both.png')
  })

  await tapStill(session, gateChoice('Cancel'))
  await gone(session, GATE)
  await heroOffers(session, ['Score'])
  expect(await sides(scorer, gameId), 'after Cancel').deep.equals(unnamed)

  await tapScoring(session)
  await gateUp(session, 'Both teams are TBD')
  await tapStill(session, gateChoice('Choose team'))
  await sees(session, 'Game Settings')
  await sees(session, 'You need administrator access to change this game.')
  expect(await sides(scorer, gameId), 'after Choose team').deep.equals(unnamed)
  await tapButton(session, 'Cancel')
  await heroOffers(session, ['Score'])

  await tapScoring(session)
  await gateUp(session, 'Both teams are TBD')
  await tapStill(session, gateChoice('Score against TBD'))
  // Neither side has anybody: the screen asks for a pitcher.
  await sees(session, 'Assign a pitcher', 60_000)
  await gone(session, GATE)
  const filled = await sides(scorer, gameId)
  expect(filled.home, 'the Home placeholder').not.equals(null)
  expect(filled.away, 'the Away placeholder').not.equals(null)
  expect(filled.home).not.equals(filled.away)
  for (const team of [filled.home!, filled.away!])
    expect(await teamFacts(scorer, team)).deep.include({
      name: TBD,
      external: true
    })

  // Out of scoring and in again: the season's scorekeeper keeps the button,
  // and nothing is left to ask.
  await tapCss(session, labelled('Open scoring menu'))
  await tapCss(session, labelled('Exit Current Game'))
  await heroOffers(session, ['Score'])
  await tapScoring(session)
  await sees(session, 'Assign a pitcher', 60_000)
  await ctx.checkpoint('scored-again-without-sheet', {
    expect: [{ text: 'Both teams are TBD', absent: true }],
    readBack: async () => {
      expect(await sides(scorer, gameId)).deep.equals(filled)
    }
  })
  await missing(session, GATE)
}

/**
 * E8: the Ravens coach, who does not score, opens Coach on a Ravens game
 * whose Away is TBD. The same sheet asks about a lineup. Cancel leaves the
 * game open; Choose team opens Game Settings over Coach Game, and the sheet
 * is up again on the way back; Set lineup against TBD opens the lineup
 * editor, saves the Ravens' nine and gives Away its placeholder, which has
 * no lineup.
 */
async function coachSetsLineup(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { ravens } = world.ids
  const api = await apiAs(ctx, world.accounts.ravensCoach)
  const gameId = await proposed(
    api,
    world,
    { kind: 'team', id: ravens },
    { home: ravens, away: null },
    'tbd-coach'
  )
  const unnamed = { home: ravens, away: null }
  const app = await openCoachApp(ctx, 'ravensCoach')
  const session = browserOf(app)
  await app.openGame(gameId)
  await heroOffers(session, ['Coach'])
  await tapHero(session, 'Coach')
  await gateUp(session, 'The opponent is TBD')
  await painted(session)
  await ctx.checkpoint('coach-gate', {
    expect: [
      { text: '.*before you set a lineup.*' },
      { text: 'Set lineup against TBD' },
      { text: 'Choose team' }
    ]
  })
  await session.m.takeScreenshot({
    path: ctx.artifact('open-side-card-coach.png')
  })
  await tapStill(session, gateChoice('Cancel'))
  await gone(session, GATE)
  await heroOffers(session, ['Coach'])
  expect(await sides(api, gameId), 'after Cancel').deep.equals(unnamed)

  await tapHero(session, 'Coach')
  await gateUp(session, 'The opponent is TBD')
  await tapStill(session, gateChoice('Choose team'))
  await sees(session, 'Game Settings')
  await sees(session, 'Away · Team to be decided')
  await tapButton(session, 'Cancel')
  await gateUp(session, 'The opponent is TBD')
  expect(await sides(api, gameId), 'after Choose team').deep.equals(unnamed)

  await tapStill(session, gateChoice('Set lineup against TBD'))
  await present(session, '[data-testid="Coach editor"]', 60_000)
  await gone(session, GATE)
  await sees(session, 'Save Rosters')
  await painted(session)
  const filled = await sides(api, gameId)
  expect(filled.home).equals(ravens)
  expect(filled.away, 'the Away placeholder').not.equals(null)
  await ctx.checkpoint('coach-lineup-against-tbd', {
    expect: [{ text: 'Save Rosters' }],
    readBack: async () => {
      expect(await teamFacts(api, filled.away!)).deep.include({
        name: TBD,
        external: true,
        custodian: { kind: 'team', id: ravens }
      })
      const lineups = await api.client.gameLineups(gameId)
      expect(lineups.home.current?.batters, 'the Ravens lineup').to.have.length(
        9
      )
      expect(
        lineups.away.current?.batters ?? [],
        'the placeholder’s'
      ).to.have.length(0)
      expect(await pitchesOn(api, gameId), 'pitches').equals(0)
      expect(await playHalves(api, gameId), 'plays').deep.equals([])
    }
  })
  await session.m.takeScreenshot({
    path: ctx.artifact('coach-lineup-against-tbd.png')
  })
}

/**
 * E9: a season game of Ravens and Herons, accepted at once as both are
 * active members, is scored as any game is: no open-side sheet, no team
 * made, and its sides stay Ravens and Herons.
 */
async function namedGame(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { season, ravens, herons } = world.ids
  const admin = await apiAs(ctx, world.accounts.seasonAdmin)
  const teamsBefore = await seasonTeams(admin, season)
  const gameId = await proposed(
    admin,
    world,
    { kind: 'season', id: season },
    { home: ravens, away: herons },
    'tbd-named'
  )
  const session = await signedIn(ctx, 'ravensScorekeeper')
  await openScore(ctx, session, gameId)
  await padReady(session)
  await missing(session, GATE)
  expect(await bodyText(session)).not.includes('The opponent is TBD')
  const scorer = await apiAs(ctx, world.accounts.ravensScorekeeper)
  await balls(session, scorer, gameId, 1)
  // The pitch, as the server holds it after the scoring screen's writes, on
  // the game's own two teams, and the season with no team made.
  await ctx.checkpoint('named-game-scored', {
    expect: [{ text: 'Ball' }, { text: 'The opponent is TBD', absent: true }],
    readBack: async () => {
      expect(await pitchesOn(scorer, gameId), 'the pitch kept').gt(0)
      expect(await sides(scorer, gameId)).deep.equals({
        home: ravens,
        away: herons
      })
      expect(
        await seasonTeams(admin, season),
        'the season’s teams'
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
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/gameTabs.ts',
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
    'both-tbd-score-button': bothTbdScoreButton,
    'coach-sets-lineup': coachSetsLineup,
    'named-game': namedGame
  }
})
