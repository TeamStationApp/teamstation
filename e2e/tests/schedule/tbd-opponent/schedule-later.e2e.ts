import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiAs,
  apiGet,
  apiSend,
  bodyText,
  chooseTbd,
  chooseTeam,
  details,
  disabled,
  divisionTeams,
  inPlace,
  labelled,
  onWeb,
  open,
  openSide,
  painted,
  ravensGameWithAwayTbd,
  saveToGame,
  seeded,
  sees,
  selectorClosed,
  sides,
  signedIn,
  tapButton,
  tapCss,
  TBD
} from '../../../rigs/schedule/gameScene'

/**
 * Scheduling a game whose opponent is TBD (#203), on the `tbd-opponent`
 * world: Create Game from a team page leaves Away as TBD and saves with no
 * team attached (E1); Game Settings later assigns Herons to that side
 * through Herons' approval, keeping the game (E2); a division page leaves both
 * sides TBD, then names Home (E3); and Save stays disabled while Away is
 * unchosen, its selector offering the TBD row (E4). Scoring such a game is
 * `schedule/tbd-opponent/score-later`.
 *
 * Every scenario drives Chromium at the phone width the plan's pictures use,
 * and reads what the server holds through the stack's API.
 */

/**
 * E4: with Away unchosen Save stays disabled and nothing is scheduled; the
 * Away selector lists the TBD row.
 */
async function beforeCreate(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const session = await signedIn(ctx, 'ravensCoach')
  await open(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(world.ids.ravens)}/create-game`,
    'Create Game'
  )
  await details(session, world)
  await sees(session, 'Choose Away Team')
  expect(await disabled(session, 'Save'), 'Save with Away unchosen').equals(
    true
  )
  await ctx.checkpoint('away-unchosen', {
    expect: [{ text: 'Choose Away Team' }, { text: world.ids.ravensName }]
  })

  await openSide(session, 'Choose Away Team')
  await sees(session, 'Create Placeholder Team')
  const tbdRow = await session.web.evaluate(
    () => document.querySelector('[data-testid="team-tbd"]') != null
  )
  expect(tbdRow, 'the selector’s TBD row').equals(true)
  await session.m.takeScreenshot({
    path: ctx.artifact('team-selector-tbd.png')
  })
  await tapCss(session, labelled('Cancel team selector'))
  await selectorClosed(session)

  // The row opens it from the keyboard too, as a button does.
  for (const key of ['Enter', 'Space']) {
    await session.m.evalBrowserScript({
      script: `document.querySelector('[aria-label^="Choose Away Team"]').focus()`
    })
    await session.m.pressKey({ key })
    await inPlace(session, '[data-testid="team-tbd"]')
    await tapCss(session, labelled('Cancel team selector'))
    await selectorClosed(session)
  }

  const api = await apiAs(ctx, world.accounts.ravensCoach)
  expect(
    await api.client.teamGames(world.ids.ravens),
    'no Ravens game'
  ).deep.equals([])
}

/**
 * E1: the Ravens coach schedules a game with Away TBD. No team is attached:
 * the game's Away stays open in every answer; the schedule shows TBD with no
 * team link; the API answers `''` and TBD.
 */
async function teamPage(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { ravens, ravensName } = world.ids
  const session = await signedIn(ctx, 'ravensCoach')
  // Ravens holds Home on a team page: that row opens no selector.
  await open(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(ravens)}/create-game`,
    'Create Game'
  )
  await sees(session, ravensName)
  const homeOpens = await session.web.evaluate(
    (name: string) =>
      [...document.querySelectorAll('[role="button"]')].some(node =>
        String(node.getAttribute('aria-label')).startsWith(`${name}, Home`)
      ),
    ravensName
  )
  expect(homeOpens, 'the Home row opens a selector').equals(false)

  const gameId = await ravensGameWithAwayTbd(
    ctx,
    session,
    world,
    'create-game-after'
  )
  const api = await apiAs(ctx, world.accounts.ravensCoach)
  expect(await sides(api, gameId)).deep.equals({ home: ravens, away: null })

  await open(ctx, session, `/teams/${encodeURIComponent(ravens)}?tab=schedule`)
  await sees(session, TBD, 45_000)
  // No link names TBD, or leads to a team with no id.
  const tbdLinks = await session.web.evaluate(
    () =>
      [...document.querySelectorAll('a')].filter(
        node =>
          String(node.textContent).trim() === 'TBD' ||
          /\/teams\/?(?:[?#]|$)/.test(String(node.getAttribute('href')))
      ).length
  )
  expect(tbdLinks, 'links to the open side').equals(0)
  await painted(session)
  await ctx.checkpoint('team-schedule-tbd', { expect: [{ text: TBD }] })
  await session.m.takeScreenshot({
    path: ctx.artifact('team-schedule-tbd.png')
  })

  // The game as the server answers it: Away is `''`, an open side, not a
  // team. The same proposal the scene sent, a day later, through the API:
  // Away is null, and it is accepted at once with no other team to ask. The
  // team's list carries both with Away open.
  await ctx.checkpoint('api-open-side', {
    expect: [{ text: TBD }],
    readBack: async () => {
      const game = (await apiGet(
        api,
        `/games/${encodeURIComponent(gameId)}`
      )) as Record<string, unknown>
      expect([game.homeTeamId, game.awayTeamId]).deep.equals([ravens, ''])
      expect(game.awayTeamName).equals(TBD)
      const proposal = await apiSend(api, 'POST', '/game-requests', {
        sender: { kind: 'team', id: ravens },
        initiatingTeamId: ravens,
        idempotencyKey: `tbd-opponent-${world.nonce}`,
        game: {
          homeTeamId: ravens,
          awayTeamId: null,
          divisionId: null,
          startAt: new Date(
            new Date(String(game.startAt)).getTime() + 86_400_000
          ).toISOString(),
          timezone: 'America/Los_Angeles',
          venue: world.ids.venueName,
          outsideTournament: null,
          exhibition: true,
          status: 'scheduled'
        }
      })
      expect(proposal.status).equals(201)
      const answer = proposal.answer as { status: string; gameId: string }
      expect(answer.status).equals('accepted')
      expect(await sides(api, answer.gameId)).deep.equals({
        home: ravens,
        away: null
      })
      const rows = (await apiGet(
        api,
        `/teams/${encodeURIComponent(ravens)}/games`
      )) as Array<Record<string, unknown>>
      for (const id of [gameId, answer.gameId]) {
        const row = rows.find(each => each.id === id)
        expect(row, `the game ${id} in the team’s list`).not.equals(undefined)
        expect(row?.homeTeamId).equals(ravens)
        expect(row?.awayTeamId).equals('')
        expect(row?.awayTeamName).equals(TBD)
      }
    }
  })
}

/**
 * E2: Game Settings assigns Herons to the open Away side. It waits for
 * Herons' approval; then the same game is Ravens vs Herons on both
 * schedules, with no TBD.
 */
async function assignLater(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { ravens, herons, ravensName, heronsName } = world.ids
  const coach = await signedIn(ctx, 'ravensCoach')
  const gameId = await ravensGameWithAwayTbd(ctx, coach, world)
  await open(
    ctx,
    coach,
    `/games/${encodeURIComponent(gameId)}/settings`,
    'Game Settings'
  )
  await openSide(coach, `${TBD}, Away · Team to be decided`)
  await chooseTeam(coach, heronsName, herons)
  await sees(coach, heronsName)
  await ctx.checkpoint('game-settings-assign', {
    expect: [{ text: heronsName }, { text: ravensName }]
  })
  await coach.m.takeScreenshot({
    path: ctx.artifact('game-settings-assign.png')
  })
  await tapButton(coach, 'Save')
  await sees(coach, `Game proposal sent: ${ravensName} vs ${heronsName}`)
  // Pending until Herons approves.
  const ravensApi = await apiAs(ctx, world.accounts.ravensCoach)
  expect(await sides(ravensApi, gameId)).deep.equals({
    home: ravens,
    away: null
  })

  const heronsCoach = await signedIn(ctx, 'heronsCoach')
  await open(ctx, heronsCoach, '/notifications')
  await tapCss(heronsCoach, '[data-testid="notification-accept"]')
  await eventually(async () => {
    expect(await sides(ravensApi, gameId)).deep.equals({
      home: ravens,
      away: herons
    })
  }, 30_000)

  await open(
    ctx,
    heronsCoach,
    `/teams/${encodeURIComponent(herons)}?tab=schedule`
  )
  await sees(heronsCoach, ravensName, 45_000)
  expect(await bodyText(heronsCoach)).not.includes(TBD)
  await painted(heronsCoach)
  await ctx.checkpoint('team-schedule-assigned', {
    expect: [{ text: ravensName }, { text: TBD, absent: true }]
  })
  await heronsCoach.m.takeScreenshot({
    path: ctx.artifact('team-schedule-assigned.png')
  })

  // The Ravens schedule names Herons too, on the same game.
  const heronsApi = await apiAs(ctx, world.accounts.heronsCoach)
  for (const [api, team] of [
    [ravensApi, ravens],
    [heronsApi, herons]
  ] as const) {
    const game = (await api.client.teamGames(team)).find(
      each => each.id === gameId
    )
    expect(game, `the game on ${team}`).not.equals(undefined)
    expect([game?.homeTeamId, game?.awayTeamId]).deep.equals([ravens, herons])
    expect([game?.homeTeamName, game?.awayTeamName]).deep.equals([
      ravensName,
      heronsName
    ])
  }
}

/**
 * E3: the division administrator schedules a game with both sides TBD, which
 * is accepted on the division's authority, then names Home as Ravens, an
 * active member the division approves for. The division gains no team.
 */
async function divisionBothOpen(ctx: HarnessContext): Promise<void> {
  onWeb(ctx)
  const world = await seeded(ctx)
  const { division, ravens, ravensName, divisionName } = world.ids
  const api = await apiAs(ctx, world.accounts.divisionAdmin)
  const teamsBefore = await divisionTeams(api, division)
  const session = await signedIn(ctx, 'divisionAdmin')
  await open(
    ctx,
    session,
    `/groups/division/${encodeURIComponent(division)}/create-game`,
    'Create Game'
  )
  await details(session, world)
  await openSide(session, 'Choose Home Team')
  await chooseTbd(session)
  await openSide(session, 'Choose Away Team')
  await chooseTbd(session)
  await sees(session, 'Home · Team to be decided')
  await sees(session, 'Away · Team to be decided')
  const gameId = await saveToGame(
    session,
    `Game scheduled: ${TBD} vs ${TBD} in ${divisionName}`
  )
  expect(await sides(api, gameId)).deep.equals({ home: null, away: null })

  await open(
    ctx,
    session,
    `/divisions/${encodeURIComponent(division)}?tab=schedule&when=upcoming`
  )
  await eventually(async () => {
    const text = await bodyText(session)
    expect(text.split(TBD).length - 1, 'TBD on the division schedule').gte(2)
  }, 45_000)
  await painted(session)
  await ctx.checkpoint('division-both-tbd', { expect: [{ text: TBD }] })
  await session.m.takeScreenshot({
    path: ctx.artifact('division-both-tbd.png')
  })

  await open(
    ctx,
    session,
    `/games/${encodeURIComponent(gameId)}/settings`,
    'Game Settings'
  )
  await openSide(session, `${TBD}, Home · Team to be decided`)
  await chooseTeam(session, ravensName, ravens)
  await tapButton(session, 'Save')
  await sees(session, `Game changes saved: ${ravensName} vs ${TBD}`)
  expect(await sides(api, gameId)).deep.equals({ home: ravens, away: null })

  await open(
    ctx,
    session,
    `/divisions/${encodeURIComponent(division)}?tab=schedule&when=upcoming`
  )
  await sees(session, ravensName, 45_000)
  await sees(session, TBD)
  await ctx.checkpoint('division-home-named', {
    expect: [{ text: ravensName }, { text: TBD }],
    readBack: async () => {
      expect(await sides(api, gameId)).deep.equals({
        home: ravens,
        away: null
      })
      expect(
        await divisionTeams(api, division),
        'the division’s teams'
      ).deep.equals(teamsBefore)
    }
  })
}

export default defineHarness({
  id: 'schedule/tbd-opponent/schedule-later',
  title:
    'Create Game can leave a team as TBD, and Game Settings names it later through the usual approval',
  kind: 'e2e',
  covers: [
    'src/app/screens/gameDraft.ts',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/TeamSelectorScene.tsx',
    'src/common/gameApprovals.ts',
    'src/common/openSides.ts',
    'src/server/schedule/gameApprovals.ts',
    'src/server/routes/divisions.ts',
    'src/server/routes/teams.ts',
    'src/server/dev/fixtures/tbdOpponent.ts'
  ],
  stack: 'isolated',
  fixtures: ['tbd-opponent'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 5,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'before-create': beforeCreate,
    'team-page': teamPage,
    'assign-later': assignLater,
    'division-both-open': divisionBothOpen
  }
})
