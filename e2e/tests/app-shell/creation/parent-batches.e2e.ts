import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  type Api,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows,
  until
} from '../../../rigs/people/creationWeb'
import { containing, lastPathPart } from '../../../rigs/people/creationWebLogic'

/**
 * Parent changes sent as one batch from the link screen, and a team taking
 * back its consent, on the `group-review` world
 * (`src/server/dev/fixtures/leaguePair.ts`): Demo Visitors' administrator
 * (`standaloneAdmin`) asks, and Demo League A's (`leagueAdmin`) or Demo League
 * B's (`hostAdmin`) agrees, each in a desktop browser of their own.
 */

const WORLD = 'group-review'
const CLOCK = { clock: CREATION_CLOCK }

/** Applies parent `actions` as the person `api` signs in as, after their preview. */
async function linkParents(api: Api, actions: unknown[]): Promise<void> {
  const preview = await answer<{ expected: unknown }>(
    await api('POST', '/parent-previews', { actions }),
    200,
    'Previewing the parent change'
  )
  await answer(
    await api('PUT', '/parent-links', { actions, expected: preview.expected }),
    200,
    'Applying the parent change'
  )
}

async function leagueOf(ctx: HarnessContext, team: string): Promise<unknown> {
  return (
    await rows(ctx, 'SELECT league_id FROM teams WHERE id = $1', [team])
  )[0]?.league_id
}

async function parentDivisions(
  ctx: HarnessContext,
  team: string
): Promise<string[]> {
  return (
    await rows(
      ctx,
      'SELECT division_id FROM division_team_parents WHERE team_id = $1',
      [team]
    )
  )
    .map(row => String(row.division_id))
    .sort()
}

async function gamesOf(ctx: HarnessContext, team: string): Promise<string[]> {
  return (
    await rows(
      ctx,
      'SELECT id FROM games WHERE home_team_id = $1 OR away_team_id = $1 ORDER BY id',
      [team]
    )
  ).map(row => String(row.id))
}

/** Whether `url` is the public search of `collection` for `query`. */
function searchedFor(url: string, collection: string, query: string): boolean {
  const asked = new URL(url)
  return (
    asked.pathname.endsWith(collection) &&
    asked.searchParams.get('view') === 'public' &&
    asked.searchParams.get('query') === query
  )
}

/** Waits for the batch's Send invitation to be enabled. */
async function sendable(page: CreationPage): Promise<void> {
  await until(
    'Send invitation to be enabled',
    async () =>
      await page.web.web.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[role="button"]')].some(
          node =>
            node.textContent === 'Send invitation' &&
            node.getAttribute('aria-disabled') !== 'true'
        )
      )
  )
}

async function closeAll(pages: CreationPage[]): Promise<void> {
  for (const page of pages) await page.close().catch(() => undefined)
}

/**
 * E5/E13: a second standalone parent division's conflict is resolved into one
 * explicit three-action batch that both sides' administrators approve, so
 * the team and its two divisions share one league; then an explicit
 * cross-league detach and attach takes the child administrator's removal
 * consent and the destination league's acceptance, drops the parent divisions
 * that no longer fit, and keeps the team's competition and its games.
 */
async function standaloneParentConflict(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts, nonce } = world
  const standalone = await apiAs(ctx, accounts.standaloneAdmin)
  const extraName = `Demo Extra Standalone ${nonce}`
  const extra = await answer<{ id: string }>(
    await standalone('POST', '/divisions', {
      name: extraName,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC',
      idempotencyKey: `review-extra-standalone-${nonce}`
    }),
    201,
    'Creating the second standalone division'
  )
  await linkParents(standalone, [
    {
      operation: 'attach',
      child: { kind: 'team', id: ids.standaloneTeam },
      parent: { kind: 'division', id: ids.standaloneDivision }
    }
  ])
  const pages: CreationPage[] = []
  try {
    const owner = await openPage(ctx, 'standaloneAdmin', {
      ...CLOCK,
      observeNetwork: true
    })
    const league = await openPage(ctx, 'leagueAdmin', CLOCK)
    const otherLeague = await openPage(ctx, 'hostAdmin', CLOCK)
    pages.push(owner, league, otherLeague)
    await owner.go(
      `/groups/team/${ids.standaloneTeam}/link?target=division&relationship=parent&direction=parents`
    )
    // The extra division is the owner's own, so the list of their groups shows
    // it before the search for its name answers; that answer clears the
    // page's error, so the division is chosen only once it has come.
    const { network } = owner.web
    const since = await network.mark()
    await owner.fill('Search by name or city', extraName)
    await network.waitForResponse(
      {
        url: '/divisions',
        where: request => searchedFor(request.url, '/divisions', extraName)
      },
      { since, timeout: 20000, need: 'finished' }
    )
    await owner.press(`Choose ${extraName}`)
    await owner.text('Two or more parent divisions must share a league')
    for (const name of [ids.standaloneDivisionName, extraName]) {
      await owner.press('Add another parent change')
      await owner.press('Find a division')
      await owner.fill('Search additional group', name)
      await owner.press(`Choose change ${name}`)
      await owner.fill('Search additional group', ids.leagueAName)
      await owner.press(`Choose change ${ids.leagueAName}`)
    }
    await owner.press('Review all parent changes')
    const adding = `Add ${ids.leagueAName} as parent of ${ids.standaloneTeamName}`
    await owner.text(adding)
    await sendable(owner)
    await ctx.checkpoint(
      'compatible-parent-batch',
      { expect: [{ text: containing(adding) }, { text: 'Send invitation' }] },
      owner.m
    )
    await owner.press('Send invitation')
    await owner.text('Pending')
    const requestId = lastPathPart(await owner.web.web.url())
    await owner.press('Accept invitation')
    await owner.text('Pending')
    await league.go(`/notifications/${requestId}`)
    await league.press('Accept invitation')
    await league.text('Accepted')
    await ctx.checkpoint(
      'batch-accepted',
      {
        expect: [{ text: containing('Accepted') }],
        readBack: async () => {
          expect(await leagueOf(ctx, ids.standaloneTeam)).equals(ids.leagueA)
          expect(await parentDivisions(ctx, ids.standaloneTeam)).deep.equals(
            [extra.id, ids.standaloneDivision].sort()
          )
        }
      },
      league.m
    )

    // Into Demo Tournament, with a game against Demo Eagles, both of which
    // the move to Demo League B must keep.
    const host = await apiAs(ctx, accounts.hostAdmin)
    const participation = await answer<{ id: string }>(
      await standalone('POST', '/relationship-requests', {
        kind: 'participation',
        divisionId: ids.divisionB,
        teamId: ids.standaloneTeam,
        sender: { kind: 'team', id: ids.standaloneTeam },
        idempotencyKey: `review-preserved-competition-${nonce}`
      }),
      201,
      'Asking to join Demo Tournament'
    )
    expect(
      await answer(
        await host(
          'POST',
          `/relationship-requests/${participation.id}/accept`,
          {}
        ),
        200,
        "Demo Tournament's acceptance"
      )
    ).property('status', 'accepted')
    const game = await answer<{ id: string }>(
      await standalone('POST', '/game-requests', {
        sender: { kind: 'team', id: ids.standaloneTeam },
        game: {
          homeTeamId: ids.standaloneTeam,
          awayTeamId: ids.teamB,
          divisionId: null,
          startAt: '2027-07-01T19:00:00Z',
          venue: 'Demo park',
          status: 'scheduled'
        },
        idempotencyKey: `review-preserved-game-${nonce}`
      }),
      201,
      'Proposing the exhibition'
    )
    expect(
      await answer(
        await host('POST', `/game-requests/${game.id}/accept`, {}),
        200,
        "Demo Eagles' acceptance"
      )
    ).property('status', 'accepted')
    const priorGames = await gamesOf(ctx, ids.standaloneTeam)
    await owner.go(
      `/groups/team/${ids.standaloneTeam}/link?target=league&relationship=parent&direction=parents`
    )
    await owner.fill('Search by name or city', ids.leagueBName)
    await owner.press(`Choose ${ids.leagueBName}`)
    await owner.text('Break the current league relationship')
    await owner.press('Add another parent change')
    await owner.press('Remove parent')
    await owner.fill('Search additional group', ids.standaloneTeamName)
    await owner.press(`Choose change ${ids.standaloneTeamName}`)
    await owner.fill('Search additional group', ids.leagueAName)
    await owner.press(`Choose change ${ids.leagueAName}`)
    await owner.press('Review all parent changes')
    await owner.text('Remove')
    await ctx.checkpoint(
      'cross-league-batch',
      { expect: [{ text: containing('Remove') }] },
      owner.m
    )
    await owner.press('Send invitation')
    await owner.text('Pending')
    const moveId = lastPathPart(await owner.web.web.url())
    // The league losing the team has nothing to decide.
    const leagueApi = await apiAs(ctx, accounts.leagueAdmin)
    expect(
      await answer(
        await leagueApi('GET', `/me/notifications/${moveId}`),
        200,
        "Demo League A's view of the move"
      )
    ).property('canAct', false)
    await otherLeague.go(`/notifications/${moveId}`)
    await otherLeague.press('Accept invitation')
    await otherLeague.text('Accepted')
    await ctx.checkpoint(
      'cross-league-accepted',
      {
        expect: [{ text: containing('Accepted') }],
        readBack: async () => {
          expect(await leagueOf(ctx, ids.standaloneTeam)).equals(ids.leagueB)
          expect(await parentDivisions(ctx, ids.standaloneTeam)).deep.equals([])
          expect(
            await rows(
              ctx,
              'SELECT team_id FROM division_teams WHERE division_id = $1 AND team_id = $2 AND active',
              [ids.divisionB, ids.standaloneTeam]
            )
          ).length(1)
          expect(await gamesOf(ctx, ids.standaloneTeam)).deep.equals(priorGames)
        }
      },
      otherLeague.m
    )
  } finally {
    await closeAll(pages)
  }
}

/**
 * E15: a host's proposal has three parties; a team takes back the approval
 * it recorded while the other team has not answered, and that closes the
 * proposal without a game.
 */
async function withdrawApproval(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts, nonce } = world
  const leagueApi = await apiAs(ctx, accounts.leagueAdmin)
  const pending = await answer<{ id: string }>(
    await leagueApi('POST', '/game-requests', {
      sender: { kind: 'division', id: ids.divisionA },
      game: {
        homeTeamId: ids.standaloneTeam,
        awayTeamId: ids.teamB,
        divisionId: ids.divisionA,
        startAt: '2027-07-02T19:00:00Z',
        venue: 'Demo pending park',
        status: 'scheduled'
      },
      idempotencyKey: `review-retract-consent-${nonce}`
    }),
    201,
    'Proposing the three-party game'
  )
  const owner = await openPage(ctx, 'standaloneAdmin', CLOCK)
  try {
    await owner.go(`/notifications/${pending.id}`)
    await owner.press('Accept invitation')
    await owner.text('Pending')
    await owner.press('Withdraw invitation')
    await owner.text('Cancelled')
    await ctx.checkpoint(
      'approval-withdrawn',
      {
        expect: [{ text: containing('Cancelled') }],
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'SELECT game_id FROM group_requests WHERE id = $1',
            [pending.id]
          )
          expect(row?.game_id ?? null).equals(null)
        }
      },
      owner.m
    )
  } finally {
    await owner.close()
  }
}

export default defineHarness({
  id: 'app-shell/creation/parent-batches',
  title:
    'Parent changes go as one approved batch across leagues, and a team can take back its consent',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/routes/groups.ts',
    'src/server/routes/gameApprovals.ts',
    'src/server/groups/relationships.ts',
    'src/server/groups/requests.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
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
    'standalone-parent-conflict': standaloneParentConflict,
    'withdraw-approval': withdrawApproval
  }
})
