import { expect } from 'chai'

import { pageFor, REQUEST_HOLD_GAP } from '../../../core/masonGap'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  openPage,
  rows,
  until
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * The creation review's corners on the `group-review` world
 * (`src/server/dev/fixtures/leaguePair.ts`), each in a desktop browser
 * signed in as the world's people: a reloaded creation screen works out its
 * parent's place and time zone, an administrator of more than fifty divisions
 * makes a team's game an exhibition, a renamed opponent leaves an
 * invitation's words alone, and a late read of a screen that has gone cannot
 * replace the one on show.
 */

const WORLD = 'group-review'
const CLOCK = { clock: CREATION_CLOCK }

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * E3/E4: a team created from its league, on a reloaded screen, is offered
 * the league's place; a division created from the league takes the league's
 * time zone.
 */
async function parentLocalityTimezone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts, nonce } = world
  const locality = {
    city: 'Demo Harbor',
    region: 'Demo Coast',
    country: 'US',
    placeId: null,
    timezone: 'America/New_York'
  }
  const leagueApi = await apiAs(ctx, accounts.leagueAdmin)
  await answer(
    await leagueApi('PUT', `/groups/league/${ids.leagueA}`, { locality }),
    200,
    "Moving Demo League A's place"
  )
  const league = await openPage(ctx, 'leagueAdmin', CLOCK)
  try {
    // Reloaded creation works its context out again rather than relying on
    // what the navigation remembered.
    await league.go(`/create/team?parentKind=league&parentId=${ids.leagueA}`)
    await league.reload()
    const teamName = `Demo Context Team ${nonce}`
    await league.fill('Team name', teamName)
    await league.press('Continue')
    await league.text('Choose this team’s city and state.')
    await league.text('Demo Harbor, Demo Coast')
    await ctx.checkpoint(
      'team-place-from-league',
      { expect: [{ text: containing('Demo Harbor, Demo Coast') }] },
      league.m
    )
    await league.press('Continue')
    await league.press('Use initials')
    await league.press('Create Team')
    await league.present('[aria-label="Team sections"]')
    await ctx.checkpoint(
      'team-created',
      {
        expect: [{ text: containing(teamName) }],
        readBack: async () => {
          const [team] = await rows(
            ctx,
            'SELECT locality FROM teams WHERE name = $1',
            [teamName]
          )
          expect(team?.locality).deep.equals(locality)
        }
      },
      league.m
    )
    const divisionName = `Demo Context Division ${nonce}`
    await league.go(
      `/create/division?parentKind=league&parentId=${ids.leagueA}`
    )
    await league.fill('Division name', divisionName)
    await league.press('Continue')
    await league.press('Fall 2026', 'radio')
    // Made in a league, it shows the league's picture: no photo step.
    await league.press('Create Division')
    await league.present('[aria-label="Division settings"]')
    await ctx.checkpoint(
      'division-created',
      {
        expect: [{ text: containing(divisionName) }],
        readBack: async () => {
          const [division] = await rows(
            ctx,
            'SELECT timezone FROM divisions WHERE name = $1',
            [divisionName]
          )
          expect(division?.timezone).equals('America/New_York')
        }
      },
      league.m
    )
  } finally {
    await league.close()
  }
}

/**
 * E4/E6: a team page's game is a scrimmage or exhibition in no division, however
 * many divisions its administrator keeps; divisions schedule their own games.
 */
async function manyDivisionsExhibition(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const league = await openPage(ctx, 'leagueAdmin', CLOCK)
  try {
    await league.go(`/teams/${ids.teamA}?tab=schedule`)
    await league.press('Add Game')
    await league.text('always creates a scrimmage/exhibition game')
    const divisionChoice = await league.web.web.evaluate(() =>
      [...document.querySelectorAll('[role="button"]')].some(node => {
        const label = node.getAttribute('aria-label')
        return (
          node.closest(
            '[aria-hidden="true"], [data-testid="navigation-sidebar"]'
          ) == null &&
          label !== null &&
          /division/i.test(label)
        )
      })
    )
    expect(divisionChoice, 'a control that chooses a division').equals(false)
    await ctx.checkpoint(
      'exhibition-only',
      {
        expect: [
          { text: containing('always creates a scrimmage/exhibition game') }
        ],
        readBack: async () => {
          const [owned] = await rows(
            ctx,
            "SELECT count(*)::int AS n FROM scope_roles WHERE user_id = $1 AND scope_type = 'division' AND role = 'admin'",
            [accounts.leagueAdmin.userId]
          )
          expect(Number(owned?.n)).greaterThan(50)
        }
      },
      league.m
    )
  } finally {
    await league.close()
  }
}

/**
 * E10/E20: renaming the opponent while an invitation waits leaves the
 * invitation's words as they were, through a reload and into its accepted
 * history.
 */
async function renameKeepsHistory(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts, nonce } = world
  const leagueApi = await apiAs(ctx, accounts.leagueAdmin)
  const frozen = await answer<{ id: string }>(
    await leagueApi('POST', '/game-requests', {
      sender: { kind: 'division', id: ids.divisionA },
      game: {
        homeTeamId: ids.teamA,
        awayTeamId: ids.teamB,
        divisionId: ids.divisionA,
        startAt: '2027-04-01T19:00:00Z',
        status: 'scheduled'
      },
      idempotencyKey: `browser-frozen-game-${nonce}`
    }),
    201,
    'Inviting Demo Eagles'
  )
  const title = `${ids.teamBName} invited to game vs. ${ids.teamAName}`
  const renamed = `Demo Renamed Eagles ${nonce}`
  const otherLeague = await openPage(ctx, 'hostAdmin', CLOCK)
  try {
    await otherLeague.go(`/notifications/${frozen.id}`)
    await otherLeague.text(title)
    const hostApi = await apiAs(ctx, accounts.hostAdmin)
    await answer(
      await hostApi('PUT', `/groups/team/${ids.teamB}`, { name: renamed }),
      200,
      'Renaming Demo Eagles'
    )
    await otherLeague.reload()
    await otherLeague.text(title)
    await ctx.checkpoint(
      'title-kept-after-rename',
      {
        expect: [{ text: containing(title) }],
        readBack: async () => {
          const [team] = await rows(
            ctx,
            'SELECT name FROM teams WHERE id = $1',
            [ids.teamB]
          )
          expect(team?.name).equals(renamed)
        }
      },
      otherLeague.m
    )
    // Live affiliation rows may show the new name; the invitation keeps its own.
    await otherLeague.press('Accept invitation')
    await otherLeague.text('Accepted')
    await otherLeague.text(title)
    await ctx.checkpoint(
      'accepted-history-kept',
      {
        expect: [{ text: containing('Accepted') }, { text: containing(title) }],
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'SELECT game_id FROM group_requests WHERE id = $1',
            [frozen.id]
          )
          expect(row?.game_id ?? null).not.equals(null)
        }
      },
      otherLeague.m
    )
  } finally {
    await otherLeague.close()
  }
}

/**
 * E20 QA: the league's read, held while its division is opened and let go
 * once the division is on show, answers late or is abandoned with its screen;
 * neither replaces the division or changes its Create Team parent.
 */
async function lateLeagueRead(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { accounts, nonce } = world
  const leagueApi = await apiAs(ctx, accounts.leagueAdmin)
  const divisionName = `Demo Navigation Division ${nonce}`
  const navigationLeague = await answer<{ id: string }>(
    await leagueApi('POST', '/leagues', {
      name: `Demo Navigation League ${nonce}`,
      locality: {
        city: 'Demo City',
        region: 'Demo Region',
        country: 'US',
        placeId: null,
        timezone: 'UTC'
      },
      idempotencyKey: `browser-navigation-league-${nonce}`
    }),
    201,
    'Creating the navigation league'
  )
  const navigationDivision = await answer<{ id: string }>(
    await leagueApi('POST', '/divisions', {
      name: divisionName,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC',
      parent: { kind: 'league', id: navigationLeague.id },
      idempotencyKey: `browser-navigation-division-${nonce}`
    }),
    201,
    'Creating the navigation division'
  )
  const navigation = await openPage(ctx, 'leagueAdmin', CLOCK)
  const leaguePath = `/api/v1/leagues/${navigationLeague.id}`
  const cdp = await pageFor(navigation.web, REQUEST_HOLD_GAP).createCDPSession()
  try {
    await navigation.go(`/groups/league/${navigationLeague.id}`)
    // A league page opens on its first tab; its divisions have a tab of their own.
    await navigation.press('Divisions', 'tab')
    await navigation.text(divisionName)
    // Only the league's own read is held, once; everything else goes on.
    let held: { requestId: string; networkId?: string } | undefined
    let holding = true
    let landed = false
    await cdp.send('Network.enable')
    cdp.on('Network.loadingFinished', event => {
      if (held?.networkId === event.requestId) landed = true
    })
    cdp.on('Network.loadingFailed', event => {
      if (held?.networkId === event.requestId) landed = true
    })
    cdp.on('Fetch.requestPaused', event => {
      if (holding && new URL(event.request.url).pathname === leaguePath) {
        holding = false
        held = { requestId: event.requestId, networkId: event.networkId }
        return
      }
      cdp
        .send('Fetch.continueRequest', { requestId: event.requestId })
        .catch(() => undefined)
    })
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${leaguePath}*` }]
    })
    // The page read again, by its address, while the league's read is held.
    await navigation.reload()
    const paused = await until('the league read to be held', async () => held)
    await navigation.press(`Open ${divisionName}`)
    await navigation.present('[aria-label="Division settings"]')
    await cdp
      .send('Fetch.continueRequest', { requestId: paused.requestId })
      .catch(() => {
        // The screen that asked has gone, and its read with it.
        landed = true
      })
    await until('the late league read to land or be abandoned', async () =>
      landed ? true : undefined
    )
    // A moment for the late read to take effect, if it would.
    await sleep(1000)
    expect(new URL(await navigation.web.web.url()).pathname).equals(
      `/groups/division/${navigationDivision.id}`
    )
    await navigation.lacks('Create Division')
    await ctx.checkpoint(
      'group-navigation-current',
      {
        expect: [
          { text: containing(divisionName) },
          { text: 'Create Division', absent: true }
        ]
      },
      navigation.m
    )
    await navigation.press('Teams', 'tab')
    await navigation.press('Create team')
    const placeholder = await until(
      'the team form or its kind of team',
      async () =>
        await navigation.web.web.evaluate(() =>
          document.querySelector('[aria-label="Placeholder team"]') != null
            ? 'choose'
            : window.location.pathname === '/create/team'
              ? 'form'
              : undefined
        )
    )
    if (placeholder === 'choose') await navigation.press('Team')
    await navigation.waitPath(
      path => path === '/create/team',
      'the Create Team form'
    )
    const params = new URL(await navigation.web.web.url()).searchParams
    expect(params.get('parentKind')).equals('division')
    expect(params.get('parentId')).equals(navigationDivision.id)
  } finally {
    await cdp.send('Fetch.disable').catch(() => undefined)
    await navigation.close()
  }
}

export default defineHarness({
  id: 'app-shell/creation/review',
  title:
    'Creation works out its parent after a reload, keeps team games exhibitions and invitations as sent, and ignores a late read',
  kind: 'e2e',
  covers: [
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/GroupGameSchedule.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/routes/groups.ts',
    'src/server/routes/gameApprovals.ts',
    'src/server/groups/createGroup.ts'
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
    'parent-locality-timezone': parentLocalityTimezone,
    'many-divisions-exhibition': manyDivisionsExhibition,
    'rename-keeps-history': renameKeepsHistory,
    'late-league-read': lateLeagueRead
  }
})
