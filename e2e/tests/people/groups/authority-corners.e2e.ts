import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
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
 * The corners of who may decide a game or a division place for a team, on the
 * `group-corners` world (`src/server/dev/fixtures/leaguePair.ts`): Demo Hawks
 * sits under Demo League A's two divisions, and each scoped person
 * (`cornerLeagueAdmin`, `cornerRegularAdmin`, `cornerPlayoffAdmin`,
 * `cornerTeamAdmin`, `cornerHostAdmin`, `cornerEaglesAdmin`,
 * `cornerScorekeeper`) holds one role. Demo Tournament's host
 * (`cornerHostAdmin`) proposes the games; each person decides in a desktop
 * browser of their own, signed in with their own password.
 */

const WORLD = 'group-corners'
const CLOCK = { clock: CREATION_CLOCK }
const LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** One scenario's world and the host's API, with its own proposal count. */
interface Corners {
  world: FixtureManifest
  ids: Record<string, string>
  host: Api
  sent: number
}

async function cornersOf(ctx: HarnessContext): Promise<Corners> {
  const world = await ctx.fixture(WORLD)
  return {
    world,
    ids: world.ids,
    host: await apiAs(ctx, world.accounts.cornerHostAdmin),
    sent: 0
  }
}

/**
 * A guest game Demo Tournament proposes, by default Demo Eagles at home to
 * Demo Hawks, on its own day in July 2029.
 */
async function sendGame(
  c: Corners,
  options: { home?: string; away?: string; as?: Api } = {}
): Promise<string> {
  const { ids } = c
  const day = ++c.sent
  const sent = await answer<{ id: string }>(
    await (options.as ?? c.host)('POST', '/game-requests', {
      sender: { kind: 'division', id: ids.divisionB },
      game: {
        homeTeamId: options.home ?? ids.teamB,
        awayTeamId: options.away ?? ids.teamA,
        divisionId: ids.divisionB,
        startAt: new Date(Date.UTC(2029, 6, day, 19)).toISOString(),
        venue: 'Demo Corner Field',
        outsideTournament: null,
        status: 'scheduled'
      },
      idempotencyKey: `corner-game-${c.world.nonce}-${day}`
    }),
    201,
    'Proposing the guest game'
  )
  return sent.id
}

/** The game a request published, or null while it has published none. */
async function gameOf(ctx: HarnessContext, request: string): Promise<unknown> {
  const [row] = await rows(
    ctx,
    'SELECT game_id FROM group_requests WHERE id = $1',
    [request]
  )
  return row?.game_id ?? null
}

/** Opens the request's page and presses `button`, then waits for `after`. */
async function decide(
  page: CreationPage,
  request: string,
  after: string,
  button = 'Accept invitation'
): Promise<void> {
  await page.go(`/notifications/${request}`)
  await page.press(button)
  await page.text(after)
}

/** The games either of `teams` plays in, by id: what an exit must keep. */
async function gamesOf(
  ctx: HarnessContext,
  teams: string[]
): Promise<string[]> {
  return (
    await rows(
      ctx,
      'SELECT id FROM games WHERE home_team_id = ANY($1) OR away_team_id = ANY($1) ORDER BY id',
      [teams]
    )
  ).map(row => String(row.id))
}

/** Scrolls the page down until `value` is on screen, as a person reads to the end. */
async function scrollTo(page: CreationPage, value: string): Promise<void> {
  for (let step = 0; step < 20; step++) {
    const shown = await page.web.page.evaluate((wanted: string) => {
      const node = [...document.querySelectorAll<HTMLElement>('div,span')]
        .filter(
          candidate =>
            candidate.childElementCount === 0 &&
            candidate.closest('[aria-hidden="true"]') == null &&
            // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Sucrase would compile `?.` to a helper the page does not have.
            candidate.textContent != null &&
            candidate.textContent.includes(wanted)
        )
        .at(-1)
      if (node == null) return false
      const bounds = node.getBoundingClientRect()
      return bounds.top >= 50 && bounds.bottom <= window.innerHeight
    }, value)
    if (shown) return
    await page.m.scroll({ direction: 'DOWN' })
  }
  throw new Error(`"${value}" never came into view`)
}

async function closeAll(pages: CreationPage[]): Promise<void> {
  for (const page of pages) await page.close().catch(() => undefined)
}

/**
 * E6: league-only, regular-season-only, playoff-only and direct team
 * administrators each accept a raw guest game alone; nothing enrols the team
 * in the host division; a scorekeeper cannot decide.
 */
async function inheritedAdminsAccept(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids } = c
  const pages: CreationPage[] = []
  try {
    for (const role of [
      'cornerLeagueAdmin',
      'cornerRegularAdmin',
      'cornerPlayoffAdmin',
      'cornerTeamAdmin'
    ]) {
      const id = await sendGame(c)
      const page = await openPage(ctx, role, CLOCK)
      pages.push(page)
      await page.go(`/notifications/${id}`)
      await page.text('Pending')
      await page.press('Accept invitation')
      await page.text('Accepted')
      await ctx.checkpoint(
        `${role}-accepted`,
        {
          expect: [{ text: containing('Accepted') }],
          readBack: async () => {
            expect(await gameOf(ctx, id)).not.equals(null)
            expect(
              await rows(
                ctx,
                'SELECT 1 FROM division_teams WHERE division_id = $1 AND team_id = $2',
                [ids.divisionB, ids.teamA]
              )
            ).length(0)
          }
        },
        page.m
      )
    }
    const protectedRequest = await sendGame(c)
    const scorekeeper = await apiAs(ctx, c.world.accounts.cornerScorekeeper)
    expect(
      (
        await scorekeeper(
          'POST',
          `/game-requests/${protectedRequest}/accept`,
          {}
        )
      ).status
    ).equals(403)
    const plain = await openPage(ctx, 'cornerScorekeeper', CLOCK)
    pages.push(plain)
    await plain.go(`/notifications/${protectedRequest}`)
    await plain.text('Not found')
    await ctx.checkpoint(
      'scorekeeper-not-found',
      {
        expect: [
          { text: containing('Not found') },
          { text: 'Accept invitation', absent: true }
        ],
        readBack: async () => {
          expect(await gameOf(ctx, protectedRequest)).equals(null)
        }
      },
      plain.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E19: entering and leaving the host's competition keeps every game and opens
 * no private part of another matchup; the exit ends the division membership
 * while Teams keeps the historical participant and Schedule its games; a raw
 * guest invitation still works after the exit.
 */
async function competitionExit(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids, world } = c
  const teamAdmin = await apiAs(ctx, world.accounts.cornerTeamAdmin)
  // A game Demo Hawks already played as a guest, which Teams and Schedule keep.
  const earlier = await sendGame(c)
  await answer(
    await teamAdmin('POST', `/game-requests/${earlier}/accept`, {}),
    200,
    "Demo Hawks' acceptance of the earlier game"
  )
  const pages: CreationPage[] = []
  try {
    const host = await openPage(ctx, 'cornerHostAdmin', CLOCK)
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    pages.push(host, direct)
    const join = await answer<{ id: string }>(
      await c.host('POST', '/relationship-requests', {
        sender: { kind: 'division', id: ids.divisionB },
        kind: 'participation',
        teamId: ids.teamA,
        divisionId: ids.divisionB,
        idempotencyKey: `corner-participation-${world.nonce}`
      }),
      201,
      'Inviting Demo Hawks into Demo Tournament'
    )
    const roster = async (): Promise<unknown> =>
      await answer(
        await teamAdmin('GET', `/teams/${ids.teamA}/roster`),
        200,
        "Demo Hawks' roster"
      )
    const rosterBefore = await roster()
    await decide(direct, join.id, 'Accepted')
    expect(await roster()).deep.equals(rosterBefore)
    await host.go(`/groups/division/${ids.divisionB}`)
    await host.press('Teams', 'tab')
    await host.text(ids.teamAName)
    // The host division and league opened to their spectators: nothing the
    // app reads, and nothing in the API sets them, so the stack's own
    // database does, as the legacy check did.
    const control = controlOf(ctx)
    await control.sql(
      "UPDATE divisions SET spectator_access = 'division' WHERE id = $1",
      [ids.divisionB]
    )
    await control.sql(
      "UPDATE leagues SET spectator_access = 'league' WHERE id = $1",
      [ids.leagueB]
    )
    const externalName = `Demo Corner External ${world.nonce}`
    const stub = await answer<{ id: string }>(
      await c.host('POST', '/teams', {
        name: externalName,
        external: true,
        custodian: { kind: 'division', id: ids.divisionB },
        locality: LOCALITY,
        idempotencyKey: `corner-external-team-${world.nonce}`
      }),
      201,
      'Creating the external team'
    )
    const approvedExternal = await sendGame(c, { away: stub.id })
    const otherGame = await gameOf(ctx, approvedExternal)
    expect(otherGame).not.equals(null)
    // Not a member of either side: the reduced view every signed-in
    // non-member gets, with the members' parts held back.
    expect(
      await answer(
        await teamAdmin('GET', `/games/${String(otherGame)}`),
        200,
        'The other matchup, read by Demo Hawks'
      )
    ).deep.include({ nonMemberView: true, canScore: false })
    await direct.go(`/groups/division/${ids.divisionB}`)
    // The guest is on the division's schedule; its games are in 2029.
    await direct.press('All', 'tab')
    await direct.text(externalName)
    await ctx.checkpoint(
      'guest-participation',
      { expect: [{ text: containing(externalName) }] },
      direct.m
    )
    const teams = [ids.teamA, ids.teamB, stub.id]
    const beforeGames = await gamesOf(ctx, teams)
    expect(
      (
        await teamAdmin(
          'DELETE',
          `/divisions/${ids.divisionB}/memberships/${ids.teamA}`
        )
      ).status
    ).equals(200)
    await host.reload()
    await host.press('Teams', 'tab')
    // Historical game participants remain visible after the membership ends.
    await host.text(ids.teamAName)
    await ctx.checkpoint(
      'exit-keeps-participant',
      {
        expect: [{ text: containing(ids.teamAName) }],
        readBack: async () => {
          expect(
            await rows(
              ctx,
              'SELECT team_id FROM division_teams WHERE division_id = $1 AND team_id = $2 AND active',
              [ids.divisionB, ids.teamA]
            )
          ).deep.equals([])
        }
      },
      host.m
    )
    await host.press('Schedule', 'tab')
    await host.press('All', 'tab')
    await host.text(ids.teamAName)
    expect(await gamesOf(ctx, teams)).deep.equals(beforeGames)
    const raw = await sendGame(c)
    await decide(direct, raw, 'Accepted')
    await ctx.checkpoint(
      'raw-guest-after-exit',
      {
        expect: [{ text: containing('Accepted') }],
        readBack: async () => {
          expect(await gameOf(ctx, raw)).not.equals(null)
        }
      },
      direct.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E18: a division's custody of an external team stands in for it without
 * enrolling it; promoting the team to a full one voids the placeholder
 * consent, and its new administrator accepts afresh; the published game stays.
 */
async function custodyPromotion(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids, world } = c
  const stub = await answer<{ id: string }>(
    await c.host('POST', '/teams', {
      name: `Demo Corner External ${world.nonce}`,
      external: true,
      custodian: { kind: 'division', id: ids.divisionB },
      locality: LOCALITY,
      idempotencyKey: `corner-external-team-${world.nonce}`
    }),
    201,
    'Creating the external team'
  )
  // The custodian division's own say publishes the external team's game at once.
  const approvedExternal = await sendGame(c, { away: stub.id })
  const otherGame = await gameOf(ctx, approvedExternal)
  expect(otherGame).not.equals(null)
  const pages: CreationPage[] = []
  try {
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    const externalAdmin = await openPage(ctx, 'standaloneAdmin', CLOCK)
    pages.push(direct, externalAdmin)
    const pending = await sendGame(c, { home: stub.id, away: ids.teamA })
    const promotion = await answer<{ id: string }>(
      await c.host('POST', '/relationship-requests', {
        sender: { kind: 'team', id: stub.id },
        kind: 'promotion',
        teamId: stub.id,
        recipientEmail: world.accounts.standaloneAdmin.email,
        idempotencyKey: `corner-promote-external-${world.nonce}`
      }),
      201,
      'Promoting the external team'
    )
    await decide(externalAdmin, promotion.id, 'Accepted')
    await decide(direct, pending, 'Pending')
    await ctx.checkpoint(
      'placeholder-consent-voided',
      {
        expect: [{ text: containing('Pending') }],
        readBack: async () => {
          expect(await gameOf(ctx, pending)).equals(null)
        }
      },
      direct.m
    )
    await decide(externalAdmin, pending, 'Accepted')
    await ctx.checkpoint(
      'new-admin-accepts',
      {
        expect: [{ text: containing('Accepted') }],
        readBack: async () => {
          expect(
            await rows(ctx, 'SELECT id FROM games WHERE id = $1', [otherGame])
          ).length(1)
          expect(
            await rows(ctx, 'SELECT 1 FROM division_teams WHERE team_id = $1', [
              stub.id
            ])
          ).length(0)
        }
      },
      externalAdmin.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E10: a division's game that needs two unrelated teams' consent is one shared
 * proposal; one team's decline closes it in the other team's own browser.
 */
async function twoTeamDecline(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids } = c
  const pages: CreationPage[] = []
  try {
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    const externalAdmin = await openPage(ctx, 'standaloneAdmin', CLOCK)
    pages.push(direct, externalAdmin)
    const bothTeams = await sendGame(c, {
      home: ids.teamA,
      away: ids.standaloneTeam
    })
    await direct.go(`/notifications/${bothTeams}`)
    await externalAdmin.go(`/notifications/${bothTeams}`)
    await direct.text('Pending')
    await externalAdmin.text('Pending')
    await direct.press('Decline invitation')
    await direct.text('Declined')
    await externalAdmin.reload()
    await externalAdmin.text('Declined')
    await externalAdmin.lacks('Accept invitation')
    await ctx.checkpoint(
      'declined-for-both',
      {
        expect: [
          { text: containing('Declined') },
          { text: 'Accept invitation', absent: true }
        ],
        readBack: async () => {
          expect(await gameOf(ctx, bothTeams)).equals(null)
        }
      },
      externalAdmin.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E21: two administrators' approvals at the same moment publish one game,
 * and both their browsers read the one result.
 */
async function concurrentApproval(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { world } = c
  const pages: CreationPage[] = []
  try {
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    const league = await openPage(ctx, 'cornerLeagueAdmin', CLOCK)
    pages.push(direct, league)
    const raceId = await sendGame(c)
    await direct.go(`/notifications/${raceId}`)
    await league.go(`/notifications/${raceId}`)
    await direct.text('Pending')
    await league.text('Pending')
    const teamAdmin = await apiAs(ctx, world.accounts.cornerTeamAdmin)
    const leagueAdmin = await apiAs(ctx, world.accounts.cornerLeagueAdmin)
    const racing = await Promise.all([
      teamAdmin('POST', `/game-requests/${raceId}/accept`, {}),
      leagueAdmin('POST', `/game-requests/${raceId}/accept`, {})
    ])
    expect(racing.map(response => response.status)).deep.equals([200, 200])
    const answers = (await Promise.all(
      racing.map(async response => await response.json())
    )) as Array<{ gameId: string }>
    expect(answers[0].gameId).equals(answers[1].gameId)
    await direct.reload()
    await league.reload()
    await direct.text('Accepted')
    await league.text('Accepted')
    for (const [name, page] of [
      ['direct-accepted', direct],
      ['league-accepted', league]
    ] as const)
      await ctx.checkpoint(
        name,
        {
          expect: [{ text: containing('Accepted') }],
          readBack: async () => {
            expect(await gameOf(ctx, raceId)).equals(answers[0].gameId)
          }
        },
        page.m
      )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E7: a regular-season game, a playoff game and an explicitly outside-division
 * game stand side by side on one team; the outside one keeps no division
 * though the team has two management parents.
 */
async function coexistingGames(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids, world } = c
  const pages: CreationPage[] = []
  try {
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    const externalAdmin = await openPage(ctx, 'standaloneAdmin', CLOCK)
    pages.push(direct, externalAdmin)
    for (const [label, divisionId, role, day] of [
      ['Regular fixture', ids.divisionA, 'cornerRegularAdmin', 20],
      ['Playoff fixture', ids.playoffs, 'cornerPlayoffAdmin', 21],
      ['Outside classic', null, 'cornerTeamAdmin', 22]
    ] as const) {
      const sender = await apiAs(ctx, world.accounts[role])
      const created = await answer<{ id: string }>(
        await sender('POST', '/game-requests', {
          sender:
            divisionId == null
              ? { kind: 'team', id: ids.teamA }
              : { kind: 'division', id: divisionId },
          game: {
            homeTeamId: ids.teamA,
            awayTeamId: ids.standaloneTeam,
            divisionId,
            startAt: new Date(Date.UTC(2029, 6, day, 19)).toISOString(),
            venue: label,
            outsideTournament:
              divisionId == null ? 'Demo off-platform classic' : null,
            status: 'scheduled'
          },
          idempotencyKey: `corner-combined-${world.nonce}-${day}`
        }),
        201,
        `Proposing the ${label}`
      )
      await decide(externalAdmin, created.id, 'Accepted')
      const [stored] = await rows(
        ctx,
        'SELECT games.division_id FROM group_requests JOIN games ON games.id = group_requests.game_id WHERE group_requests.id = $1',
        [created.id]
      )
      expect(stored?.division_id ?? null).equals(divisionId)
    }
    await direct.go(`/teams/${ids.teamA}?tab=schedule`)
    await direct.present('[data-testid="scheduleGame"]')
    await scrollTo(direct, 'Outside classic')
    await direct.text('Regular fixture')
    await direct.text('Playoff fixture')
    await direct.text('Outside classic')
    await ctx.checkpoint(
      'team-division-and-external-games',
      {
        expect: [{ text: containing('Outside classic') }],
        readBack: async () => {
          expect(
            (
              await rows(
                ctx,
                'SELECT venue FROM games WHERE home_team_id = $1 AND away_team_id = $2 ORDER BY venue',
                [ids.teamA, ids.standaloneTeam]
              )
            ).map(row => row.venue)
          ).deep.equals([
            'Outside classic',
            'Playoff fixture',
            'Regular fixture'
          ])
        }
      },
      direct.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E21: a division-only proposer whose authority is taken loses the pending
 * details; the stale proposal cannot publish; a current host administrator's
 * fresh proposal publishes with the team's consent.
 */
async function revokedProposer(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids, world } = c
  const pages: CreationPage[] = []
  try {
    const host = await openPage(ctx, 'cornerHostAdmin', CLOCK)
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    const replacementHost = await openPage(ctx, 'hostAdmin', CLOCK)
    pages.push(host, direct, replacementHost)
    const lostAuthority = await sendGame(c)
    const site = await apiAs(ctx, world.accounts.siteAdmin)
    await answer(
      await site(
        'PUT',
        `/manage/division/${ids.divisionB}/people/${world.accounts.cornerHostAdmin.userId}/roles`,
        { admin: false, flags: [] }
      ),
      200,
      "Taking the host's administration away"
    )
    await host.go(`/notifications/${lostAuthority}`)
    await host.text('Pending invitation you sent')
    await host.lacks('Demo Corner Field')
    await ctx.checkpoint(
      'proposer-loses-details',
      {
        expect: [
          { text: containing('Pending invitation you sent') },
          { text: containing('Demo Corner Field'), absent: true }
        ]
      },
      host.m
    )
    await decide(direct, lostAuthority, 'Pending')
    await decide(
      replacementHost,
      lostAuthority,
      'A current host administrator must send a new proposal'
    )
    await ctx.checkpoint(
      'stale-host-refused',
      {
        expect: [
          {
            text: containing(
              'A current host administrator must send a new proposal'
            )
          }
        ],
        readBack: async () => {
          expect(await gameOf(ctx, lostAuthority)).equals(null)
        }
      },
      replacementHost.m
    )
    const renewed = await sendGame(c, {
      as: await apiAs(ctx, world.accounts.hostAdmin)
    })
    await decide(direct, renewed, 'Accepted')
    await ctx.checkpoint(
      'fresh-proposal-published',
      {
        expect: [{ text: containing('Accepted') }],
        readBack: async () => {
          expect(await gameOf(ctx, renewed)).not.equals(null)
        }
      },
      direct.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E17/E19: a team administrator with only a direct role withdraws from a
 * game after the team has left the host competition and lost every
 * inherited parent; the cancelled game stays on the team's and the host's
 * schedules.
 */
async function directWithdraw(ctx: HarnessContext): Promise<void> {
  const c = await cornersOf(ctx)
  const { ids, world } = c
  const teamAdmin = await apiAs(ctx, world.accounts.cornerTeamAdmin)
  // A game the league's administrator accepted for Demo Hawks.
  const first = await sendGame(c)
  const accepted = await answer<{ gameId: string }>(
    await (
      await apiAs(ctx, world.accounts.cornerLeagueAdmin)
    )('POST', `/game-requests/${first}/accept`, {}),
    200,
    "The league administrator's acceptance"
  )
  // Into the host competition and out again.
  const join = await answer<{ id: string }>(
    await c.host('POST', '/relationship-requests', {
      sender: { kind: 'division', id: ids.divisionB },
      kind: 'participation',
      teamId: ids.teamA,
      divisionId: ids.divisionB,
      idempotencyKey: `corner-participation-${world.nonce}`
    }),
    201,
    'Inviting Demo Hawks into Demo Tournament'
  )
  await answer(
    await teamAdmin('POST', `/relationship-requests/${join.id}/accept`, {}),
    200,
    "Demo Hawks' acceptance of the division"
  )
  await answer(
    await teamAdmin(
      'DELETE',
      `/divisions/${ids.divisionB}/memberships/${ids.teamA}`
    ),
    200,
    'Leaving Demo Tournament'
  )
  // Demo Hawks' administrator takes the team out of Demo League A.
  const actions = [
    {
      operation: 'detach',
      child: { kind: 'team', id: ids.teamA },
      parent: { kind: 'league', id: ids.leagueA }
    }
  ]
  const preview = await answer<{ expected: unknown }>(
    await teamAdmin('POST', '/parent-previews', { actions }),
    200,
    'Previewing the detach'
  )
  await answer(
    await teamAdmin('PUT', '/parent-links', {
      actions,
      expected: preview.expected
    }),
    200,
    'Detaching Demo Hawks from Demo League A'
  )
  expect(
    (
      await teamAdmin('POST', `/games/${accepted.gameId}/withdrawals`, {
        teamId: ids.teamA
      })
    ).status
  ).equals(200)
  const withdrawal = `Withdrawal — ${ids.teamAName} withdrew`
  const pages: CreationPage[] = []
  try {
    const direct = await openPage(ctx, 'cornerTeamAdmin', CLOCK)
    const replacementHost = await openPage(ctx, 'hostAdmin', CLOCK)
    pages.push(direct, replacementHost)
    await direct.go(`/teams/${ids.teamA}?tab=schedule`)
    await direct.text('Canceled')
    await direct.text(withdrawal)
    await ctx.checkpoint(
      'team-schedule-withdrawn',
      {
        expect: [{ text: containing(withdrawal) }],
        readBack: async () => {
          expect(
            await rows(ctx, 'SELECT id FROM games WHERE id = $1', [
              accepted.gameId
            ])
          ).length(1)
        }
      },
      direct.m
    )
    await replacementHost.go(`/groups/division/${ids.divisionB}`)
    await replacementHost.press('Schedule', 'tab')
    await replacementHost.press('All', 'tab')
    await replacementHost.present(
      '[data-testid="schedule-display-row"]:not([aria-hidden="true"] *)'
    )
    await scrollTo(replacementHost, withdrawal)
    await replacementHost.text('Canceled')
    await ctx.checkpoint(
      'host-schedule-withdrawn',
      { expect: [{ text: containing(withdrawal) }] },
      replacementHost.m
    )
  } finally {
    await closeAll(pages)
  }
}

export default defineHarness({
  id: 'people/groups/authority-corners',
  title:
    'Inherited, direct, custodial and revoked authority each decide games and division places as they may',
  kind: 'e2e',
  covers: [
    'src/server/routes/gameApprovals.ts',
    'src/server/routes/groups.ts',
    'src/server/groups/requests.ts',
    'src/server/groups/relationships.ts',
    'src/server/games/withdrawn.ts',
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/GroupGameSchedule.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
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
    'inherited-admins-accept': inheritedAdminsAccept,
    'competition-exit': competitionExit,
    'custody-promotion': custodyPromotion,
    'two-team-decline': twoTeamDecline,
    'concurrent-approval': concurrentApproval,
    'coexisting-games': coexistingGames,
    'revoked-proposer': revokedProposer,
    'direct-withdraw': directWithdraw
  }
})
