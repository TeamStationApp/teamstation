import { expect } from 'chai'

import {
  leagueTint,
  personTint,
  teamTint
} from '../../../../src/app/components/teamTile'
import { makeId } from '../../../../src/common/ids'
import type { CheckpointSpec } from '../../../core/checkpoint'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { Web } from '../../../core/webReads'
import { overlayScrollbars } from '../../../rigs/motionSession'
import {
  giveLeaguePicture,
  leavesReading,
  leavesWith,
  named,
  openChat,
  openPicker,
  openSettled,
  picturesOf,
  rowOf,
  screens,
  tileBeside,
  tilesOf
} from '../../../rigs/platform/displayNames'
import { tileTint } from '../../../rigs/platform/geometry'
import {
  absent,
  contains,
  control,
  maskGlow,
  PHONE,
  scrollTo,
  signedInPage,
  stableGolden
} from '../../../rigs/platform/groupPages'

/**
 * How the app names people and draws tiles, on the `display-names` world: a
 * league administrator reads the league's other administrator, Cal Ripken,
 * in full on the people list and in the new-message picker, while the
 * league's plain member reads `Cal R`; Josh Smith and Josh Staumont both read
 * `Josh S` to the member on the division's people list, told apart by their
 * affiliation lines; every person, team and league tile sits on its tint; the
 * division, which has no picture, draws the league's; a Demo Hawks practice
 * names its coach in full for the administrator and short for the member; and
 * the division's coach reads a player Demo Owls holds only by an open add
 * short, with no guardian of his. Each scenario seeds its own world and signs
 * in as its reader.
 */

/**
 * Every page here asks for reduced motion: a person's affiliation line that
 * is too long for its row scrolls through itself as a ticker, which a
 * golden would catch part way. And every page draws its hours in one zone,
 * not in that of the machine its browser runs on.
 */
const STILL = { still: true, timeZone: 'UTC' }

/**
 * A desktop's window, for the division's people: a spectator's row there has
 * a pill beside the name, which on a phone cuts the affiliation line short.
 */
const DESKTOP = { width: 1280, height: 900 }

/** Throws the problem a geometry check found, if any. */
function holds(problem: string | undefined): void {
  if (problem !== undefined) throw new Error(problem)
}

/** The world, and a phone page signed in as `role`. */
async function reader(
  ctx: HarnessContext,
  role: string
): Promise<{
  world: FixtureManifest
  web: Awaited<ReturnType<typeof signedInPage>>
}> {
  const world = await ctx.fixture('display-names')
  const web = await signedInPage(ctx, role, PHONE, STILL)
  return { world, web }
}

/**
 * Makes the two Joshes members of the league, so its division's list holds
 * them, among its spectators: nobody is on that list only for playing, and a
 * league's own list holds its admins and staff alone.
 */
async function joshesJoinLeague(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  for (const userId of [world.ids.joshSmith, world.ids.joshStaumont])
    await control(ctx).sql(
      'insert into league_members (id, user_id, league_id, joined_at) values ($1, $2, $3, now())',
      [makeId('leagueMember'), userId, world.ids.leagueA]
    )
}

/**
 * Makes Lou Piniella a coach of the league itself, so its list has a Staff
 * row. Not part of the world: the role is carried down to every division and
 * team of the league, whose own lists would change with it.
 */
async function louCoachesLeague(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  await control(ctx).sql(
    `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
       values ($1, $2, 'league', $3, 'coach', $4, now())`,
    [
      makeId('scopeRole'),
      world.ids.louPiniella,
      world.ids.leagueA,
      world.accounts.leagueAdmin.userId
    ]
  )
}

/** Checks that the row of the person named `name` holds each of `lines`. */
async function rowHolds(
  web: Web,
  name: string,
  lines: string[]
): Promise<void> {
  const row = await rowOf(web, name)
  for (const line of lines) expect(row, `the row of ${name}`).includes(line)
}

/**
 * Checkpoint `id` with its picture, the page scrolled to `at` when given.
 * Mason's browsers differ in whether a scrollbar takes width, and one that
 * does cuts names short, so the page is scrolled, read and pictured with
 * scrollbars that take none, as on a phone and a Mac. `also` names more to
 * mask; `glow` masks what shines through the header from tiles under it.
 */
async function pictured(
  ctx: HarnessContext,
  web: WebSession,
  world: FixtureManifest,
  id: string,
  options: Omit<CheckpointSpec, 'golden'> & {
    at?: string
    also?: string[]
    glow?: boolean
  }
): Promise<void> {
  const { at, also = [], glow = false, ...checks } = options
  await overlayScrollbars(web, async () => {
    if (at != null) await scrollTo(web, at)
    const mask = glow ? [...also, await maskGlow(web)] : also
    await ctx.checkpoint(id, {
      ...checks,
      golden: await stableGolden(web, world.nonce, mask)
    })
  })
}

export default defineHarness({
  id: 'platform/display-names/labels-and-tiles',
  title:
    'Each reader sees people named in full or short as their role allows, twins told apart by their lines, and every tile on its tint',
  kind: 'e2e',
  covers: [
    'src/server/users/readerNames.ts',
    'src/server/users/nameBook.ts',
    'src/server/users/personAffiliations.ts',
    'src/common/names.ts',
    'src/app/components/teamTile.ts',
    'src/app/components/initials.ts',
    'src/app/components/FittedInitials.tsx',
    'src/app/components/PeopleList.tsx',
    'src/app/screens/LevelPeopleTab.tsx',
    'src/app/screens/OrgsTab.tsx',
    'src/app/screens/eventAttendance.ts'
  ],
  stack: 'isolated',
  fixtures: ['display-names'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['layout-shift', 'missing-font'],
  manual: false,
  scenarios: {
    'admin-reads-full-name': async ctx => {
      const world = await ctx.fixture('display-names')
      await louCoachesLeague(ctx, world)
      const web = await signedInPage(ctx, 'leagueAdmin', PHONE, STILL)
      await openSettled(ctx, web, screens(world).leaguePeople, 'Cal Ripken')
      await pictured(ctx, web, world, 'league-admins', {
        at: 'Cal Ripken',
        expect: [{ text: 'Cal Ripken' }],
        readBack: async () => {
          expect(await leavesReading(web, 'Cal R'), 'no Cal R').equals(0)
          await rowHolds(web, 'Cal Ripken', [named(world, 'Demo Owls')])
          await rowHolds(web, 'Lou Piniella', [
            'Coach',
            named(world, 'Demo Hawks')
          ])
        }
      })
    },

    'picker-full-name': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openPicker(ctx, web, 'Ripken')
      await contains(web, 'Cal Ripken')
      await pictured(ctx, web, world, 'chat-picker', {
        expect: [{ text: 'Cal Ripken' }],
        readBack: async () => {
          expect(await leavesReading(web, 'Cal R'), 'no Cal R').equals(0)
          await rowHolds(web, 'Cal Ripken', [named(world, 'Demo Owls')])
        }
      })
    },

    'roster-guardian-line': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openSettled(ctx, web, screens(world).hawks, 'Josh Smith')
      await pictured(ctx, web, world, 'team-roster', {
        at: 'Josh Smith',
        expect: [{ text: 'Josh Smith' }],
        readBack: async () => {
          // His guardian's line names her, and no team.
          const guardians = await leavesWith(web, 'Guardians:')
          expect(guardians).include('Guardians: Ken Griffey')
          for (const line of guardians)
            expect(line).not.include(named(world, 'Demo Hawks'))
        },
        glow: true
      })
    },

    'division-draws-league-picture': async ctx => {
      const world = await ctx.fixture('display-names')
      // The league's picture, stored as its administrator uploads one.
      const picture = await giveLeaguePicture(ctx, world)
      const web = await signedInPage(ctx, 'leagueAdmin', PHONE, STILL)
      const division = named(world, 'Demo Regular')
      await openSettled(
        ctx,
        web,
        screens(world).division,
        named(world, 'Demo Hawks')
      )
      await pictured(ctx, web, world, 'division-picture', {
        readBack: async () => {
          await eventually(async () => {
            const tile = await tileBeside(web, division, picture)
            expect(tile.pictures.length, 'the league’s picture').greaterThan(0)
            expect(tile.letters, 'no initials').deep.equals([])
          }, 15000)
        }
      })
      // And its chats, in the chat list.
      await openChat(ctx, web, '/chat', division)
      const chatRows = `[aria-label*="${division}"]`
      await pictured(ctx, web, world, 'division-chat', {
        readBack: async () => {
          expect(
            await web.web.evaluate(
              (css: string) => document.querySelectorAll(css).length,
              chatRows
            )
          ).greaterThan(0)
          await eventually(async () => {
            expect(
              (await picturesOf(web, picture, chatRows)).length,
              'the division’s chats draw the league’s picture'
            ).greaterThan(0)
          }, 15000)
        },
        // The division's, league's and teams' chats are listed in an order
        // their ids set: each row of this world's is masked whole.
        also: [`[aria-label*="${world.nonce}"]`]
      })
    },

    'tiles-on-tints': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      const { ids, accounts } = world
      const hawks = named(world, 'Demo Hawks')
      await openSettled(
        ctx,
        web,
        screens(world).division,
        named(world, 'Demo Owls')
      )
      await ctx.checkpoint('team-tile', {
        readBack: async () => {
          holds(
            tileTint(
              await tilesOf(web, 'DH', `[aria-label="Open ${hawks}"]`),
              teamTint(ids.teamA),
              'Demo Hawks on the division’s teams'
            )
          )
        }
      })
      await openSettled(ctx, web, screens(world).leaguePeople, 'Cal Ripken')
      await ctx.checkpoint('person-tile', {
        readBack: async () => {
          holds(
            tileTint(
              await tilesOf(web, 'CR'),
              personTint(accounts.secondAdmin.userId)!,
              'Cal Ripken'
            )
          )
        }
      })
      // Demo League B has no picture, nor has its team, Demo Eagles, nor
      // the reader. Its division Demo Tournament shows them: its Teams tab
      // Demo Eagles, its Orgs tab Demo League B.
      await openSettled(
        ctx,
        web,
        screens(world).tournamentTeams,
        named(world, 'Demo Eagles')
      )
      await ctx.checkpoint('eagles-tile', {
        readBack: async () => {
          holds(
            tileTint(
              await tilesOf(web, 'DE'),
              teamTint(ids.teamB),
              'Demo Eagles on Demo Tournament’s teams'
            )
          )
        }
      })
      await openSettled(
        ctx,
        web,
        screens(world).tournamentOrgs,
        named(world, 'Demo League B')
      )
      await pictured(ctx, web, world, 'tiles', {
        readBack: async () => {
          holds(
            tileTint(
              await tilesOf(web, 'DL'),
              leagueTint(ids.leagueB),
              'Demo League B, Demo Tournament’s Parent League'
            )
          )
          holds(
            tileTint(
              await tilesOf(web, 'BR'),
              personTint(accounts.leagueAdmin.userId)!,
              'the reader himself'
            )
          )
        }
      })
    },

    'practice-coach-full': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openSettled(ctx, web, screens(world).practice, 'Lou Piniella')
      await pictured(ctx, web, world, 'event-attendance', {
        // The last row, so the page stands at its end: part way down it stops
        // where the header's title is half faded in.
        at: 'Ken Griffey',
        expect: [{ text: 'Lou Piniella' }],
        readBack: async () => {
          const lou = await leavesWith(web, 'Lou ')
          expect(lou).length.greaterThan(0)
          for (const name of lou) expect(name).equals('Lou Piniella')
          expect(await leavesWith(web, 'Coach')).length.greaterThan(0)
          await rowHolds(web, 'Josh Smith', ['B:R • T:R'])
          await rowHolds(web, 'Ken Griffey', ['Guardian of Josh Smith'])
          // The practice's hours, in the page's own zone.
          const hours = await leavesWith(web, 'PM')
          expect(hours.map(text => text.replace(/\s/g, ' '))).include(
            '5:00 PM – 8:00 PM'
          )
        },
        glow: true
      })
    },

    'member-reads-short-names': async ctx => {
      const world = await ctx.fixture('display-names')
      await louCoachesLeague(ctx, world)
      const web = await signedInPage(ctx, 'member', PHONE, STILL)
      await openSettled(ctx, web, screens(world).leaguePeople, 'Cal R')
      await pictured(ctx, web, world, 'member-admins', {
        at: 'Cal R',
        expect: [{ text: 'Cal R' }],
        readBack: async () => {
          await absent(web, 'Cal Ripken')
          await rowHolds(web, 'Cal R', [named(world, 'Demo Owls')])
          await rowHolds(web, 'Lou P', ['Coach', named(world, 'Demo Hawks')])
          holds(
            tileTint(
              await tilesOf(web, 'CR'),
              personTint(world.accounts.secondAdmin.userId)!,
              'Cal Ripken, to the member'
            )
          )
        }
      })
    },

    'twin-names-with-lines': async ctx => {
      const world = await ctx.fixture('display-names')
      await joshesJoinLeague(ctx, world)
      const web = await signedInPage(ctx, 'member', DESKTOP, STILL)
      await openSettled(ctx, web, screens(world).divisionPeople, 'Josh S')
      await pictured(ctx, web, world, 'twin-names', {
        at: 'Josh S',
        readBack: async () => {
          expect(await leavesReading(web, 'Josh S'), 'two Josh S').equals(2)
          await absent(web, 'Josh Sm')
          await absent(web, 'Josh St')
          const lines = await leavesWith(web, 'Guardians:')
          expect(lines).include(
            `Guardians: Ken G · ${named(world, 'Demo Hawks')}`
          )
          expect(lines).include(
            `Guardians: Tony G · ${named(world, 'Demo Owls')}`
          )
          // The reader's own row, by its whole label: the sidebar, which a
          // page this wide has, shows the reader's name too.
          expect(
            await web.web.evaluate(
              (label: string) =>
                Array.from(document.querySelectorAll('[aria-label]')).filter(
                  node => node.getAttribute('aria-label') === label
                ).length,
              `Barry Larkin, ${named(world, 'Demo Owls')}`
            ),
            'the reader’s row, with his team'
          ).equals(1)
        }
      })
    },

    'practice-coach-short': async ctx => {
      const { world, web } = await reader(ctx, 'member')
      await openSettled(ctx, web, screens(world).practice, 'Lou P')
      await ctx.checkpoint('event-attendance-member', {
        expect: [{ text: 'Lou P' }],
        readBack: async () => {
          const lou = await leavesWith(web, 'Lou ')
          expect(lou).length.greaterThan(0)
          for (const name of lou) expect(name).equals('Lou P')
        }
      })
    },

    'division-coach-reads-held-player': async ctx => {
      const { world, web } = await reader(ctx, 'divisionCoach')
      const pages = screens(world)
      // The division's list holds no players, only Ken Griffey, Josh Smith's
      // guardian, in full.
      await openSettled(ctx, web, pages.divisionPeople, 'Ken Griffey')
      await ctx.checkpoint('division-people', {
        expect: [{ text: 'Ken Griffey' }],
        readBack: async () => {
          for (const name of [
            'Josh Smith',
            'Josh Staumont',
            'Rickey H',
            'Rickey Henderson'
          ])
            // No row of theirs; Ken's line may still name the child he guards.
            expect(await leavesReading(web, name), name).equals(0)
        }
      })
      await openSettled(ctx, web, pages.hawks, 'Josh Smith')
      await ctx.checkpoint('hawks-in-full', {
        expect: [{ text: 'Josh Smith' }],
        readBack: async () => {
          await contains(web, 'Ken Griffey')
        }
      })
      // On Demo Owls' Team tab he reads the settled player in full, but
      // Rickey Henderson, held only by an open add, short, and no guardian
      // of his.
      await openSettled(ctx, web, pages.owls, 'Rickey H')
      await pictured(ctx, web, world, 'held-player', {
        at: 'Rickey H',
        expect: [{ text: 'Rickey H' }, { text: 'Josh Staumont' }],
        readBack: async () => {
          await absent(web, 'Rickey Henderson')
          for (const name of ['Dave Winfield', 'Dave W', 'Winfield'])
            expect(await leavesWith(web, name), name).deep.equals([])
          const line = await rowOf(web, 'Rickey H')
          expect(line).include('Rickey H')
          expect(line).not.include('Guardian')
          expect(line).not.include('Dave')
        },
        glow: true
      })
    }
  }
})
