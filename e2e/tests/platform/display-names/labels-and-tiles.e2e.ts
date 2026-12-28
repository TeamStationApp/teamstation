import { expect } from 'chai'

import {
  leagueTint,
  personTint,
  teamTint
} from '../../../../src/app/components/teamTile'
import { makeId } from '../../../../src/common/ids'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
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
  PHONE,
  scrollTo,
  signedInPage,
  stableGolden
} from '../../../rigs/platform/groupPages'

/**
 * How the app names people and draws tiles, on the `display-names` world: a
 * league administrator reads Lakes's other administrator, Cal Ripken, in
 * full on the people list and in the new-message picker, while the league's
 * plain member reads `Cal R`; Josh Smith and Josh Staumont both read
 * `Josh S` to the member on the division's people list, told apart by their
 * affiliation lines; every person, team and league tile sits on its tint; the
 * division, which has no picture, draws the league's; a Demo Hawks practice names its coach in full
 * for the administrator and short for the member; and the division's coach
 * reads a player Demo Owls holds only by an open add short, with no guardian
 * of his. Each scenario seeds its own world and signs in as its reader.
 */

/**
 * Every page here asks for reduced motion: a person's affiliation line that
 * is too long for its row scrolls through itself as a ticker, which a
 * golden would catch part way.
 */
const STILL = { still: true }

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
 * Makes the two Joshes members of Lakes, so its division's list holds them,
 * among its spectators: nobody is on that list only for playing, and a
 * league's own list holds its admins and staff alone.
 */
async function joshesJoinLakes(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  for (const userId of [world.ids.joshSmith, world.ids.joshStaumont])
    await control(ctx).sql(
      'insert into league_members (id, user_id, league_id, joined_at) values ($1, $2, $3, now())',
      [makeId('leagueMember'), userId, world.ids.leagueA]
    )
}

export default defineHarness({
  id: 'platform/display-names/labels-and-tiles',
  title:
    'Each reader sees people named in full or short as their role allows, twins told apart by their lines, and every tile on its tint',
  kind: 'e2e',
  covers: [
    'src/server/users/readerNames.ts',
    'src/server/users/nameBook.ts',
    'src/common/names.ts',
    'src/app/components/teamTile.ts',
    'src/app/components/initials.ts',
    'src/app/components/FittedInitials.tsx',
    'src/app/screens/OrgsTab.tsx'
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
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openSettled(ctx, web, screens(world).leaguePeople, 'Cal Ripken')
      await scrollTo(web, 'Cal Ripken')
      await ctx.checkpoint('league-admins', {
        expect: [{ text: 'Cal Ripken' }],
        readBack: async () => {
          expect(await leavesReading(web, 'Cal R'), 'no Cal R').equals(0)
        },
        golden: await stableGolden(web, world.nonce)
      })
    },

    'picker-full-name': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openPicker(ctx, web, 'Ripken')
      await contains(web, 'Cal Ripken')
      await ctx.checkpoint('chat-picker', {
        expect: [{ text: 'Cal Ripken' }],
        readBack: async () => {
          expect(await leavesReading(web, 'Cal R'), 'no Cal R').equals(0)
        },
        golden: await stableGolden(web, world.nonce)
      })
    },

    'roster-guardian-line': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openSettled(ctx, web, screens(world).hawks, 'Josh Smith')
      await scrollTo(web, 'Josh Smith')
      await ctx.checkpoint('team-roster', {
        expect: [{ text: 'Josh Smith' }],
        readBack: async () => {
          // His guardian's line names her, and no team.
          const guardians = await leavesWith(web, 'Guardians:')
          expect(guardians).include('Guardians: Ken Griffey')
          for (const line of guardians)
            expect(line).not.include(named(world, 'Demo Hawks'))
        },
        golden: await stableGolden(web, world.nonce)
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
      await ctx.checkpoint('division-picture', {
        readBack: async () => {
          await eventually(async () => {
            const tile = await tileBeside(web, division, picture)
            expect(tile.pictures.length, 'the league’s picture').greaterThan(0)
            expect(tile.letters, 'no initials').deep.equals([])
          }, 15000)
        },
        golden: await stableGolden(web, world.nonce)
      })
      // And its chats, in the chat list.
      await openChat(ctx, web, '/chat', division)
      const chatRows = `[aria-label*="${division}"]`
      await ctx.checkpoint('division-chat', {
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
        golden: await stableGolden(web, world.nonce, [
          `[aria-label*="${world.nonce}"]`
        ])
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
      await ctx.checkpoint('tiles', {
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
        },
        golden: await stableGolden(web, world.nonce)
      })
    },

    'practice-coach-full': async ctx => {
      const { world, web } = await reader(ctx, 'leagueAdmin')
      await openSettled(ctx, web, screens(world).practice, 'Lou Piniella')
      await scrollTo(web, 'Lou Piniella')
      await ctx.checkpoint('event-attendance', {
        expect: [{ text: 'Lou Piniella' }],
        readBack: async () => {
          const lou = await leavesWith(web, 'Lou ')
          expect(lou).length.greaterThan(0)
          for (const name of lou) expect(name).equals('Lou Piniella')
          expect(await leavesWith(web, 'Coach')).length.greaterThan(0)
        },
        golden: await stableGolden(web, world.nonce)
      })
    },

    'member-reads-short-names': async ctx => {
      const { world, web } = await reader(ctx, 'member')
      await openSettled(ctx, web, screens(world).leaguePeople, 'Cal R')
      await scrollTo(web, 'Cal R')
      await ctx.checkpoint('member-admins', {
        expect: [{ text: 'Cal R' }],
        readBack: async () => {
          await absent(web, 'Cal Ripken')
          holds(
            tileTint(
              await tilesOf(web, 'CR'),
              personTint(world.accounts.secondAdmin.userId)!,
              'Cal Ripken, to the member'
            )
          )
        },
        golden: await stableGolden(web, world.nonce)
      })
    },

    'twin-names-with-lines': async ctx => {
      const world = await ctx.fixture('display-names')
      await joshesJoinLakes(ctx, world)
      const web = await signedInPage(ctx, 'member', DESKTOP, STILL)
      await openSettled(ctx, web, screens(world).divisionPeople, 'Josh S')
      await scrollTo(web, 'Josh S')
      await ctx.checkpoint('twin-names', {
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
        },
        golden: await stableGolden(web, world.nonce)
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
      await scrollTo(web, 'Rickey H')
      await ctx.checkpoint('held-player', {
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
        golden: await stableGolden(web, world.nonce)
      })
    }
  }
})
