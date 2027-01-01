import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { pageFor, REQUEST_HOLD_GAP } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import {
  answer,
  type Api,
  apiAs,
  controlOf,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * Game proposals between the `league-pair` world's groups: Demo Tournament's
 * host (`hostAdmin`) proposes, Demo Hawks' administrator (`leagueAdmin`)
 * consents, declines or withdraws, and Demo Visitors' (`standaloneAdmin`)
 * declines a team's own exhibition. Nothing is published until every team
 * has said yes, and a change waits for new consent.
 */

const WORLD = 'league-pair'

/** Demo Tournament's host proposes Demo Eagles at home to Demo Hawks; Demo Hawks accepts. */
async function publishedGame(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string> {
  const { ids } = world
  const host = await apiAs(ctx, world.accounts.hostAdmin)
  const team = await apiAs(ctx, world.accounts.leagueAdmin)
  const sent = await answer<{ id: string }>(
    await host('POST', '/game-requests', {
      sender: { kind: 'division', id: ids.divisionB },
      game: {
        homeTeamId: ids.teamB,
        awayTeamId: ids.teamA,
        divisionId: ids.divisionB,
        startAt: '2029-07-01T18:30:00Z',
        venue: 'Demo Field',
        outsideTournament: null,
        status: 'scheduled'
      },
      idempotencyKey: `published-${world.nonce}`
    }),
    201,
    'Proposing the game'
  )
  const accepted = await answer<{ gameId: string | null }>(
    await team('POST', `/game-requests/${sent.id}/accept`, {}),
    200,
    "Demo Hawks' acceptance"
  )
  expect(accepted.gameId).not.equals(null)
  return accepted.gameId!
}

/** A team chosen in the game form's team selector. */
async function chooseTeam(
  page: CreationPage,
  side: 'Home' | 'Away',
  name: string
): Promise<void> {
  await page.press(`Choose ${side} Team, ${side}`)
  await page.fill('Search all teams', name)
  await page.press(`Choose ${name}`)
  await page.gone('[data-testid="team-selector"]')
}

async function venueOf(ctx: HarnessContext, game: string): Promise<unknown> {
  return (await rows(ctx, 'SELECT venue FROM games WHERE id = $1', [game]))[0]
    ?.venue
}

/** A guest team's consent publishes the division's game, with one id everywhere. */
async function divisionGuestApproval(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const host = await openPage(ctx, 'hostAdmin', { clock: CREATION_CLOCK })
  const team = await openPage(ctx, 'leagueAdmin', { clock: CREATION_CLOCK })
  try {
    await host.go(`/groups/division/${ids.divisionB}`)
    await host.press('Schedule', 'tab')
    await host.press('Create Game')
    await chooseTeam(host, 'Home', ids.teamBName)
    await chooseTeam(host, 'Away', ids.teamAName)
    await host.chooseDate('Date', '2029-07-01')
    await host.chooseTime('Start time', '18:30')
    await host.fill('Venue name (optional)', 'Demo Field')
    // A date outside the division's own dates warns, and only warns.
    await host.text('outside the division’s reference')
    await ctx.checkpoint(
      'division-date-warning',
      { expect: [{ text: containing('This date is outside the division') }] },
      host.m
    )
    await host.press('Dismiss date warning')
    await host.textGone('This date is outside the division')
    // The date row's label carries the date it shows.
    await host.present('[role="button"][aria-label="Date: 2029-07-01"]')
    await ctx.checkpoint(
      'game-form',
      {
        expect: [
          { text: 'Date: 2029-07-01' },
          {
            text: containing('This date is outside the division'),
            absent: true
          }
        ]
      },
      host.m
    )
    await host.press('Save')
    await host.text('Pending')
    const requestId = await host.pathId()
    await ctx.checkpoint(
      'proposal-pending',
      {
        expect: [{ text: containing('Pending') }],
        readBack: async () => {
          expect(
            await rows(ctx, 'SELECT id FROM games WHERE division_id = $1', [
              ids.divisionB
            ])
          ).length(0)
        }
      },
      host.m
    )
    // Decided on its card in the list.
    const accept = `Accept ${ids.teamAName} invited to game vs. ${ids.teamBName}`
    await team.go('/notifications')
    await team.present(`[aria-label="${accept}"]`)
    await ctx.checkpoint(
      'invitation-card',
      { expect: [{ text: containing(accept) }] },
      team.m
    )
    await team.press(accept)
    await team.gone(`[aria-label="${accept}"]`)
    expect(new URL(await team.url()).pathname).equals('/notifications')
    await team.press('History')
    await team.text('Accepted')
    const published = (
      await rows(ctx, 'SELECT game_id FROM group_requests WHERE id = $1', [
        requestId
      ])
    )[0]?.game_id as string | null
    expect(published).not.equals(null)
    // All of the division's schedule: the game is dated after the division's own
    // dates. A row shows the away team over "@ <home>".
    await host.go(`/groups/division/${ids.divisionB}?tab=schedule&when=all`)
    await host.text(`${ids.teamAName}@ ${ids.teamBName}`)
    const anybody = await apiAs(ctx, null)
    await ctx.checkpoint(
      'division-schedule',
      {
        expect: [{ text: containing(`@ ${ids.teamBName}`) }],
        readBack: async () => {
          // A published game reaches each public listing as its notice is applied.
          for (const route of [
            `/teams/${ids.teamA}`,
            `/teams/${ids.teamB}`,
            `/divisions/${ids.divisionB}`
          ])
            await eventually(async () => {
              const body = await answer<{ games: Array<{ id: string }> }>(
                await anybody('GET', route),
                200,
                route
              )
              expect(
                body.games.map(game => game.id),
                route
              ).includes(published)
            }, 15000)
          // Competing in one game enrolls Demo Hawks in nothing.
          expect(
            await rows(
              ctx,
              'SELECT team_id FROM division_teams WHERE division_id = $1 AND team_id = $2',
              [ids.divisionB, ids.teamA]
            )
          ).length(0)
        }
      },
      host.m
    )
  } finally {
    await host.close()
    await team.close()
  }
}

/** A change to a published game waits for consent; a decline leaves the game as it was. */
async function materialChangeConsent(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const game = await publishedGame(ctx, world)
  const host = await openPage(ctx, 'hostAdmin', { clock: CREATION_CLOCK })
  const team = await openPage(ctx, 'leagueAdmin', { clock: CREATION_CLOCK })
  try {
    await host.go(`/groups/division/${ids.divisionB}/create-game?game=${game}`)
    await host.text('Game Settings')
    await host.fill('Venue name (optional)', 'Demo Revised Field')
    await host.press('Save')
    await host.text('Game proposal sent')
    const revision = (
      await rows(
        ctx,
        "SELECT id FROM group_requests WHERE game_id = $1 AND status = 'pending'",
        [game]
      )
    )[0]?.id as string
    expect(revision, 'a pending revision').to.be.a('string')
    await ctx.checkpoint(
      'revision-pending',
      {
        expect: [{ text: containing('Game proposal sent') }],
        readBack: async () => {
          expect(await venueOf(ctx, game)).equals('Demo Field')
        }
      },
      host.m
    )
    await team.go(`/notifications/${revision}`)
    await team.press('Decline invitation')
    await team.text('Declined')
    await ctx.checkpoint(
      'revision-declined',
      {
        expect: [{ text: containing('Declined') }],
        readBack: async () => {
          expect(await venueOf(ctx, game)).equals('Demo Field')
        }
      },
      team.m
    )
  } finally {
    await host.close()
    await team.close()
  }
}

/** A team's own exhibition proposal: declined by the opponent, listed to delete, kept in the record. */
async function teamExhibitionDecline(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const team = await openPage(ctx, 'leagueAdmin', { clock: CREATION_CLOCK })
  const opponent = await openPage(ctx, 'standaloneAdmin', {
    clock: CREATION_CLOCK
  })
  const addGame = async (date: string): Promise<void> => {
    await team.go(`/groups/team/${ids.teamA}`)
    await team.press('Schedule', 'tab')
    await team.press('Add Game')
    await chooseTeam(team, 'Away', ids.standaloneTeamName)
    await team.chooseDate('Date', date)
  }
  const decline = async (request: string): Promise<void> => {
    await opponent.go(`/notifications/${request}`)
    await opponent.press('Decline invitation')
    await opponent.text('Declined')
  }
  try {
    await team.go(`/groups/team/${ids.teamA}`)
    await team.press('Schedule', 'tab')
    await team.press('Add Game')
    await team.text('always creates a scrimmage/exhibition game')
    await chooseTeam(team, 'Away', ids.standaloneTeamName)
    await team.chooseDate('Date', '2029-07-02')
    await team.chooseTime('Start time', '17:00')
    await team.fill(
      'Outside tournament (optional)',
      'Demo Off-platform Classic'
    )
    await team.press('Save')
    await team.text('Pending')
    const outside = await team.pathId()
    await decline(outside)
    // Declined proposals are listed in the team's settings, to delete.
    await team.go(`/groups/team/${ids.teamA}/settings`)
    await team.text('Declined')
    await ctx.checkpoint(
      'declined-listed',
      { expect: [{ text: 'Delete declined entry' }] },
      team.m
    )
    await team.press('Delete declined entry')
    await team.textGone('Delete declined entry')
    await ctx.checkpoint(
      'declined-hidden',
      {
        expect: [{ text: 'Delete declined entry', absent: true }],
        readBack: async () => {
          // Hidden from the sender only: the record keeps the decline.
          expect(
            (
              await rows(
                ctx,
                'SELECT status FROM group_requests WHERE id = $1',
                [outside]
              )
            )[0]?.status
          ).equals('declined')
        }
      },
      team.m
    )

    // A team-origin game keeps the team that sent it.
    await addGame('2029-07-03')
    await team.fill('Venue name (optional)', 'Demo Team Division Field')
    await team.press('Save')
    await team.text('Pending')
    const teamDivision = await team.pathId()
    expect(
      (
        await rows(
          ctx,
          'SELECT initiating_team_id FROM group_requests WHERE id = $1',
          [teamDivision]
        )
      )[0]?.initiating_team_id
    ).equals(ids.teamA)
    await decline(teamDivision)
    await team.go(`/groups/team/${ids.teamA}/settings`)
    await team.text('Demo Team Division Field')
    await team.text('Declined')
    await ctx.checkpoint(
      'team-origin-declined',
      { expect: [{ text: containing('Demo Team Division Field') }] },
      team.m
    )
    await team.press('Delete declined entry')
    await team.textGone('Demo Team Division Field')
    await ctx.checkpoint(
      'team-origin-hidden',
      {
        expect: [
          { text: containing('Demo Team Division Field'), absent: true },
          { text: 'Delete declined entry', absent: true }
        ]
      },
      team.m
    )
  } finally {
    await team.close()
    await opponent.close()
  }
}

/** Sending a declined proposal again replaces it everywhere, and a slow read shows no stale controls. */
async function resendReplaces(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const teamApi: Api = await apiAs(ctx, world.accounts.leagueAdmin)
  const opponentApi: Api = await apiAs(ctx, world.accounts.standaloneAdmin)
  const stale = (
    await answer<{ id: string }>(
      await teamApi('POST', '/game-requests', {
        sender: { kind: 'division', id: ids.divisionA },
        initiatingTeamId: ids.teamA,
        game: {
          homeTeamId: ids.teamA,
          awayTeamId: ids.standaloneTeam,
          divisionId: ids.divisionA,
          startAt: '2029-07-04T19:00:00Z',
          venue: 'Demo Resend Field',
          status: 'scheduled'
        },
        idempotencyKey: `browser-review-resend-${world.nonce}`
      }),
      201,
      'Proposing the game to resend'
    )
  ).id
  await answer(
    await opponentApi('POST', `/game-requests/${stale}/decline`, {}),
    200,
    "Demo Visitors' decline"
  )
  const team = await openPage(ctx, 'leagueAdmin', {
    clock: CREATION_CLOCK,
    observeNetwork: true
  })
  const held: HTTPRequest[] = []
  let holding = true
  const intercept = (request: HTTPRequest): void => {
    if (request.isInterceptResolutionHandled()) return
    if (
      holding &&
      request.method() === 'GET' &&
      request.url().includes('/me/notifications/inv_') &&
      !request.url().endsWith(stale)
    )
      held.push(request)
    else request.continue().catch(() => undefined)
  }
  try {
    await team.go(`/notifications/${stale}`)
    await team.text('Declined')
    const hold = pageFor(team.web, REQUEST_HOLD_GAP)
    await hold.setRequestInterception(true)
    hold.on('request', intercept)
    try {
      await team.press('Submit again')
      await team.waitPath(
        path => !path.endsWith(stale),
        'the replacement request to open'
      )
      await team.text('Loading invitation')
      await team.lacks('Declined')
      await ctx.checkpoint(
        'replacement-loading',
        {
          expect: [
            { text: containing('Loading invitation') },
            { text: containing('Declined'), absent: true }
          ]
        },
        team.m
      )
    } finally {
      holding = false
      for (const request of held)
        await request.continue().catch(() => undefined)
      hold.off('request', intercept)
      await hold.setRequestInterception(false)
    }
    await team.text('Pending')
    const replacement = await team.pathId()
    // The team's settings list its proposals; the division's whole schedule
    // shows the pending game.
    for (const path of [
      `/groups/team/${ids.teamA}/settings`,
      `/groups/division/${ids.divisionA}?tab=schedule&when=all`
    ]) {
      await team.go(path)
      await team.text('Demo Resend Field')
      await team.lacks('Declined')
    }
    await team.go(`/notifications/${replacement}`)
    await team.press('Withdraw invitation')
    await team.text('Cancelled')
    await ctx.checkpoint(
      'replacement-withdrawn',
      {
        expect: [{ text: containing('Cancelled') }],
        readBack: async () => {
          // The old request keeps its history.
          expect(
            (
              await rows(
                ctx,
                'SELECT status FROM group_requests WHERE id = $1',
                [stale]
              )
            )[0]?.status
          ).equals('declined')
        }
      },
      team.m
    )
  } finally {
    await team.close()
  }
}

/** A team withdraws even from a final game, which keeps its scores and says who withdrew. */
async function withdrawFinal(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const game = await publishedGame(ctx, world)
  // No API makes a game final short of scoring it pitch by pitch, so the
  // final score is the stack's setup, as a scorer would have left it.
  await controlOf(ctx).sql(
    "UPDATE games SET status = 'final', home_score = 5, away_score = 4 WHERE id = $1",
    [game]
  )
  const withdrew = `Withdrawal — ${ids.teamAName} withdrew`
  const team = await openPage(ctx, 'leagueAdmin', { clock: CREATION_CLOCK })
  const host = await openPage(ctx, 'hostAdmin', { clock: CREATION_CLOCK })
  try {
    // A team withdraws in the game's settings; its schedule then shows the
    // game cancelled by that withdrawal.
    await team.go(`/games/${game}/settings`)
    await team.press(`Withdraw ${ids.teamAName}`)
    await team.press('Confirm withdrawal')
    await team.waitPath(
      path => !path.endsWith('/settings'),
      'the settings to close'
    )
    await team.go(`/teams/${ids.teamA}?tab=schedule`)
    await team.text(withdrew)
    await ctx.checkpoint(
      'team-schedule-withdrawal',
      {
        expect: [{ text: containing(withdrew) }],
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'SELECT cancellation_reason, withdrawn_by_team_id, home_score, away_score FROM games WHERE id = $1',
            [game]
          )
          expect(row).deep.equals({
            cancellation_reason: 'withdrawal',
            withdrawn_by_team_id: ids.teamA,
            home_score: 5,
            away_score: 4
          })
        }
      },
      team.m
    )
    await host.go(`/groups/division/${ids.divisionB}?tab=schedule&when=all`)
    await host.text(withdrew)
    await ctx.checkpoint(
      'division-schedule-withdrawal',
      { expect: [{ text: containing(withdrew) }] },
      host.m
    )
  } finally {
    await team.close()
    await host.close()
  }
}

export default defineHarness({
  id: 'people/games/proposals',
  title:
    'Game proposals wait for every team, a change waits for new consent, and a team can decline, resend or withdraw',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/GroupGameSchedule.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/routes/gameApprovals.ts',
    'src/server/schedule/gameApprovals.ts',
    'src/server/games/withdrawn.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 14,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  scenarios: {
    'division-guest-approval': divisionGuestApproval,
    'material-change-consent': materialChangeConsent,
    'team-exhibition-decline': teamExhibitionDecline,
    'resend-replaces': resendReplaces,
    'withdraw-final': withdrawFinal
  }
})
