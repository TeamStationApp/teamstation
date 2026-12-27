/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import { gone, takesTap } from '../../../rigs/schedule/gameScene'
import {
  apiAs,
  contains,
  fill,
  holding,
  type Names,
  namesOf,
  pathMatches,
  pathOf,
  person,
  rows,
  signedIn,
  visit,
  WORLD
} from './divisionWeb'

/**
 * A division administrator's direct actions save at once where they hold
 * every approval, and stay requests where someone else must approve, on the
 * `division-refinements` world in a phone-sized browser:
 *
 * - `relationships-save` (E1): Demo Visitors joins Demo Regular (its
 *   administrator is the admin too) with Save, back on the division, a
 *   detailed toast that clears, the membership active; then a parent change
 *   batch saves, Demo Regular now Demo Visitors' parent.
 * - `connection-resend` (E2, E6): inviting Demo Eagles, which the admin does
 *   not administer, stays a request on its notification page; once the
 *   admin administers Demo Eagles too, Submit again applies it.
 * - `self-promotion` (E3): inviting oneself to administer a placeholder the
 *   division holds saves, and the team is a full one.
 * - `other-recipient-pending` (E3): inviting someone else leaves the
 *   invitation pending and the placeholder a placeholder.
 * - `people-existing-account`, `people-unknown-account` (E4): Add people
 *   adds an existing account and says so; an unknown address is invited.
 * - `game-two-members` (E5): a game between two active members publishes
 *   at once, on the game's page, with no approval asked.
 * - `game-nonmember-resend` (E5, E6): a game against a nonmember waits for
 *   its consent; once it is a member, Submit again publishes it.
 *
 * The world's division begins as `groupFixture` left it: no team in it yet
 * (each scenario empties it), Demo Visitors administered by the admin.
 */

const PHONE = { width: 402, height: 874 }

interface Direct {
  ctx: HarnessContext
  world: FixtureManifest
  names: Names
  web: WebSession
  source: string
}

/**
 * Seeds the world as the legacy module began, and opens a phone-sized
 * browser signed in as the division's administrator.
 */
async function begin(ctx: HarnessContext): Promise<Direct> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  // groupFixture made the division with no participants, and gave its
  // administrator Demo Visitors' administration (role_direct_team).
  await rows(ctx, 'delete from division_teams where division_id = $1', [
    ids.division
  ])
  await rows(
    ctx,
    `insert into scope_roles (id, user_id, scope_type, scope_id, role)
     values ($1, $2, 'team', $3, 'admin')`,
    [makeId('scopeRole'), person(world, 'admin').userId, ids.Visitors]
  )
  const web = await signedIn(ctx, 'admin', PHONE)
  return {
    ctx,
    world,
    names: namesOf(world),
    web,
    source: `/groups/division/${ids.division}`
  }
}

/** Opens `path`, waits for `wanted`, and gives the page a moment to settle. */
async function go(run: Direct, path: string, wanted: string): Promise<void> {
  await visit(run.ctx, run.web, path)
  await contains(run.web, wanted)
  await new Promise(resolve => setTimeout(resolve, 150))
}

/**
 * Taps the button labelled `label` once a tap on it reaches it: scrolled to
 * the middle, then moved past the floating navigation, which covers part
 * of the window and which visibility alone does not see.
 */
async function act(run: Direct, label: string): Promise<void> {
  const { m, web } = run.web
  const where = async (): Promise<string | null> =>
    await web.evaluate((name: string) => {
      const node = Array.from(
        document.querySelectorAll<HTMLElement>('[role="button"]')
      ).find(each => {
        const aria = each.getAttribute('aria-label')
        return (aria === null ? each.textContent : aria) === name
      })
      if (node == null) return null
      const bounds = node.getBoundingClientRect()
      const at = document.elementFromPoint(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2
      )
      if (at !== null && node.contains(at)) return 'reachable'
      return bounds.y < 60 ? 'UP' : 'DOWN'
    }, label)
  const first = await where()
  await m.scrollUntilVisible({
    element: { text: label, role: 'button' },
    centerElement: true,
    direction: first === 'UP' ? 'UP' : 'DOWN',
    timeout: 10000
  })
  for (let attempt = 0; attempt < 6; attempt++) {
    const blocked = await where()
    if (blocked === null || blocked === 'reachable') break
    if (attempt === 5) throw new Error(`Action stays covered: ${label}`)
    await m.scroll({ direction: blocked })
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  await m.tapOn({ text: label, role: 'button', timeout: 15000 })
  await new Promise(resolve => setTimeout(resolve, 350))
}

/** The id of the notification the page moved to. */
async function notificationId(run: Direct): Promise<string> {
  await pathMatches(run.web, /^\/notifications\//)
  return (await pathOf(run.web)).split('/').pop()!
}

/** A placeholder team Demo Regular holds, made through the API as the admin. */
async function placeholder(run: Direct, name: string): Promise<string> {
  const reply = await apiAs(run.ctx, run.world, 'admin', 'POST', '/teams', {
    kind: 'team',
    name: `${name} ${run.world.nonce}`,
    external: true,
    custodian: { kind: 'division', id: run.world.ids.division },
    idempotencyKey: `direct-${name.replace(/\W+/g, '-')}-${run.world.nonce}`
  })
  expect(reply.status, JSON.stringify(reply.body)).equals(201)
  return (reply.body as { id: string }).id
}

/** The kind of team the stored row is. */
async function teamKind(run: Direct, id: string): Promise<string> {
  const [row] = await rows(run.ctx, 'select kind from teams where id = $1', [
    id
  ])
  return String(row?.kind)
}

/** Makes these teams active members of the division, as the legacy module did. */
async function members(run: Direct, teams: string[]): Promise<void> {
  for (const team of teams)
    await rows(
      run.ctx,
      `insert into division_teams (division_id, team_id, active) values ($1, $2, true)
       on conflict (division_id, team_id) do update set active = true`,
      [run.world.ids.division, team]
    )
}

/** Gives the admin `team`'s administration as well. */
async function administer(run: Direct, team: string): Promise<void> {
  await rows(
    run.ctx,
    `insert into scope_roles (id, user_id, scope_type, scope_id, role)
     values ($1, $2, 'team', $3, 'admin')`,
    [makeId('scopeRole'), person(run.world, 'admin').userId, team]
  )
}

/** E2: inviting Demo Eagles, whom the admin cannot answer for, stays pending. */
async function inviteEagles(run: Direct): Promise<string> {
  await go(
    run,
    `${run.source}/link?target=team&relationship=participation&direction=children`,
    'Join a division'
  )
  await fill(run.web, 'Search by name or city', run.names.Eagles)
  await act(run, `Choose ${run.names.Eagles}`)
  await act(run, 'Send invitation')
  const id = await notificationId(run)
  await run.ctx.checkpoint('participation-invitation-pending', {
    readBack: async () => {
      const [request] = await rows(
        run.ctx,
        'select status from group_requests where id = $1',
        [id]
      )
      expect(request?.status).equals('pending')
    }
  })
  return id
}

/** E5: a new game in the division, Demo Eagles at home, `away` chosen. */
async function newGame(
  run: Direct,
  away: string,
  search = false
): Promise<void> {
  await go(run, `${run.source}/create-game`, 'Create Game')
  // A team's row takes no tap until the answer that brought it has settled.
  const choose = async (name: string): Promise<void> => {
    await takesTap(run.web, `[aria-label=${JSON.stringify(`Choose ${name}`)}]`)
    await act(run, `Choose ${name}`)
  }
  await act(run, 'Choose Home Team, Home')
  await choose(run.names.Eagles)
  await act(run, 'Choose Away Team, Away')
  if (search) {
    await fill(run.web, 'Search all teams', away)
    await gone(run.web, '[data-testid="team-suggested"]')
  }
  await choose(away)
}

export default defineHarness({
  id: 'schedule/divisions/direct-actions',
  title:
    "A division administrator's relationships, invitations, people and games save at once with every approval held, and stay requests otherwise",
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/PromoteExternalScreen.tsx',
    'src/app/screens/AddPeopleScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/groups/relationships.ts',
    'src/server/groups/requests.ts',
    'src/server/schedule/gameApprovals.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  // Invitations to an unknown address and to another administrator send mail.
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'relationships-save': async ctx => {
      const run = await begin(ctx)
      const { ids } = run.world
      await go(
        run,
        `${run.source}/link?target=team&relationship=participation&direction=children`,
        'Join a division'
      )
      await act(run, `Choose ${run.names.Visitors}`)
      await contains(run.web, 'Save')
      await act(run, 'Save')
      await contains(run.web, run.names.Visitors)
      await pathMatches(run.web, /\/link|\/notifications/, true)
      await ctx.checkpoint('participation-added', {
        expect: [{ text: holding('participation added'), timeout: 15000 }],
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'select active from division_teams where division_id = $1 and team_id = $2',
            [ids.division, ids.Visitors]
          )
          expect(row?.active).equals(true)
        }
      })
      // The detailed toast expires.
      await waitForCss(run.web, '[role="alert"]', {
        hidden: true,
        timeout: 7000
      })

      await go(
        run,
        `${run.source}/link?target=team&relationship=parent&direction=children`,
        'Add a management relationship'
      )
      await act(run, `Choose ${run.names.Visitors}`)
      await act(run, 'Add another parent change')
      await act(run, `Choose change ${run.names.Hawks}`)
      await act(run, `Choose change ${run.names.leagueA}`)
      await act(run, 'Review all parent changes')
      await contains(run.web, 'Save')
      await act(run, 'Save')
      await pathMatches(run.web, /\/link|\/notifications/, true)
      await contains(run.web, `parent of ${run.names.Visitors}`)
      await ctx.checkpoint('parent-saved', {
        readBack: async () => {
          const parents = await rows(
            ctx,
            'select team_id from division_team_parents where division_id = $1 and team_id = $2',
            [ids.division, ids.Visitors]
          )
          expect(parents).length(1)
        }
      })
    },
    'connection-resend': async ctx => {
      const run = await begin(ctx)
      const { ids } = run.world
      const pending = await inviteEagles(run)
      await administer(run, ids.Eagles)
      await go(run, `/notifications/${pending}`, 'Submit again')
      await act(run, 'Submit again')
      await pathMatches(run.web, /\/notifications/, true)
      await ctx.checkpoint('participation-applied', {
        expect: [
          { text: holding('division participation added'), timeout: 15000 }
        ],
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'select active from division_teams where division_id = $1 and team_id = $2',
            [ids.division, ids.Eagles]
          )
          expect(row?.active).equals(true)
        }
      })
    },
    'self-promotion': async ctx => {
      const run = await begin(ctx)
      const team = await placeholder(run, 'Demo Placeholder')
      await go(
        run,
        `/groups/team/${team}/invite-administrator`,
        'Invite team administrator'
      )
      await fill(
        run.web,
        'Administrator email',
        person(run.world, 'admin').email
      )
      await contains(run.web, 'Save')
      await act(run, 'Save')
      await contains(run.web, 'administrator added')
      await pathMatches(run.web, /\/notifications|\/invite-administrator/, true)
      await ctx.checkpoint('team-promoted', {
        readBack: async () => {
          expect(await teamKind(run, team)).equals('full')
        }
      })
    },
    'other-recipient-pending': async ctx => {
      const run = await begin(ctx)
      const other = await placeholder(run, 'Demo Other Placeholder')
      await go(
        run,
        `/groups/team/${other}/invite-administrator`,
        'Invite team administrator'
      )
      await fill(
        run.web,
        'Administrator email',
        person(run.world, 'opponent').email
      )
      await act(run, 'Send administrator invitation')
      await notificationId(run)
      await ctx.checkpoint('invitation-pending', {
        readBack: async () => {
          expect(await teamKind(run, other)).equals('external')
        }
      })
    },
    'people-existing-account': async ctx => {
      const run = await begin(ctx)
      const { ids } = run.world
      await go(run, `/groups/team/${ids.Hawks}/settings/people`, 'Add People')
      await fill(run.web, 'E-mail addresses', person(run.world, 'child').email)
      await act(run, 'Add people')
      await contains(run.web, 'Added')
      await run.web.web.waitFor(
        () =>
          !location.pathname.endsWith('/people') &&
          !location.pathname.includes('/notifications'),
        { timeout: 30000 }
      )
      await ctx.checkpoint('person-added', {
        readBack: async () => {
          const found = await rows(
            ctx,
            'select id from memberships where team_id = $1 and user_id = $2',
            [ids.Hawks, person(run.world, 'child').userId]
          )
          expect(found).length(1)
        }
      })
    },
    'people-unknown-account': async ctx => {
      const run = await begin(ctx)
      const { ids } = run.world
      await go(run, `/groups/team/${ids.Hawks}/settings/people`, 'Add People')
      await fill(run.web, 'E-mail addresses', ctx.address('direct-visitor'))
      await run.web.m.scrollUntilVisible({
        element: { text: 'Add people', role: 'button' },
        centerElement: true,
        timeout: 10000
      })
      await act(run, 'Add people')
      await ctx.checkpoint('person-invited', {
        expect: [{ text: holding('Added 0, invited 1'), timeout: 15000 }]
      })
    },
    'game-two-members': async ctx => {
      const run = await begin(ctx)
      const { ids } = run.world
      await members(run, [ids.Eagles, ids.Visitors])
      await newGame(run, run.names.Visitors)
      expect(
        await run.web.web.evaluate(() => String(document.body.textContent)),
        'no approval is asked'
      ).not.includes('must approve this game')
      await act(run, 'Save')
      await pathMatches(run.web, /^\/games\/[^/]+$/)
      await ctx.checkpoint('game-published', {
        expect: [{ text: holding('Game scheduled'), timeout: 15000 }],
        readBack: async () => {
          const games = await rows(
            ctx,
            'select division_id from games where home_team_id = $1 and away_team_id = $2',
            [ids.Eagles, ids.Visitors]
          )
          expect(games).length(1)
          expect(games[0].division_id).equals(ids.division)
        }
      })
    },
    'game-nonmember-resend': async ctx => {
      const run = await begin(ctx)
      const { ids } = run.world
      const team = await placeholder(run, 'Demo Placeholder')
      await members(run, [ids.Eagles, ids.Visitors])
      await newGame(run, `Demo Placeholder ${run.world.nonce}`, true)
      await run.web.m.scrollUntilVisible({
        element: { text: 'Save', role: 'button' },
        centerElement: true,
        timeout: 10000
      })
      await act(run, 'Save')
      const request = await notificationId(run)
      await ctx.checkpoint('consent-pending', {
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'select status from group_requests where id = $1',
            [request]
          )
          expect(row?.status).equals('pending')
        }
      })
      // The placeholder joins the division: its consent is the division's now.
      await members(run, [team])
      await act(run, 'Submit again')
      await pathMatches(run.web, /^\/games\/[^/]+$/)
      await ctx.checkpoint('game-saved', {
        expect: [{ text: holding('Game saved'), timeout: 15000 }],
        readBack: async () => {
          await eventually(async () => {
            const games = await rows(
              ctx,
              'select id from games where home_team_id = $1 and away_team_id = $2',
              [ids.Eagles, team]
            )
            expect(games).length(1)
          })
        }
      })
    }
  }
})
