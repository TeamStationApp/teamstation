import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { pillBesideCount } from '../../../rigs/platform/geometry'
import {
  bodyText,
  byLabel,
  exactly,
  fillField,
  openPath,
  stackSql,
  tapNamed,
  waitForCss,
  waitForLocation,
  waitForText
} from '../../../rigs/platform/nodeActivity'
import {
  affiliationsBelowAddEmail,
  affiliationsText,
  hasLabel,
  leafCount,
  peoplePath,
  pillAndCount,
  playerRowLabel,
  scrollToLeaf,
  sectionCount,
  signedInAt,
  switchesOf
} from '../../../rigs/platform/peopleSections'

/**
 * The People sections of a league, a season and a team, with their Add
 * Staff, Add Spectator and Add Player actions, and the Affiliations section
 * of a person's account (`people-affiliations` world on the group tree).
 * Groups are named `<name> <nonce>`, so each scenario reads its own world.
 */

const WORLD = 'people-affiliations'
const ADDS = ['Add Admin', 'Add Staff', 'Add Spectator', 'Add Player']

/** The world, and its groups' names under its nonce. */
async function seed(ctx: HarnessContext): Promise<{
  world: FixtureManifest
  name: (base: string) => string
}> {
  const world = await ctx.fixture(WORLD)
  return { world, name: base => `${base} ${world.nonce}` }
}

/** A golden that leaves out the world's own names, which carry the nonce. */
const goldenOf = (
  world: FixtureManifest
): { mask: Array<{ text: string }> } => ({
  mask: [{ text: `.*${world.nonce}.*` }]
})

export default defineHarness({
  id: 'platform/people-affiliations/sections-and-affiliations',
  title:
    'People sections list the right people with their adds beside the counts, and Affiliations list only direct places',
  kind: 'e2e',
  covers: [
    'src/app/components/PeopleList.tsx',
    'src/app/components/AffiliationList.tsx',
    'src/app/components/SectionHeader.tsx',
    'src/app/components/PersonAffiliationLine.tsx',
    'src/app/screens/AccountScreen.tsx',
    'src/server/routes/me.ts',
    'src/server/routes/teams.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  // The address Add People adds is a test mailbox's.
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'league-people-no-players': async ctx => {
      const { world } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'leagueAdmin',
        peoplePath('league', world.ids.leagueA),
        'ADMINS'
      )
      await waitForText(web, 'Guardian of Mookie Betts')
      await ctx.checkpoint('league-people', {
        expect: [
          { text: 'STAFF' },
          { text: 'SPECTATORS' },
          { text: 'FAMILY MEMBERS' },
          { text: 'FOLLOWERS' },
          { text: 'Freddie Freeman' },
          { text: 'Aaron Judge' },
          { text: 'PLAYERS', absent: true }
        ],
        readBack: async () => {
          expect(await bodyText(web)).not.includes('PLAYERS')
          expect(
            await leafCount(web, 'Mookie Betts'),
            'no row for Mookie'
          ).equals(0)
          expect(await bodyText(web)).includes('Guardian of Mookie Betts')
        },
        golden: goldenOf(world)
      })
    },

    'season-people-staff': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'leagueAdmin',
        peoplePath('season', world.ids.seasonA),
        'ADMINS'
      )
      await waitForText(web, 'Tim Raines')
      await ctx.checkpoint('season-people', {
        expect: [{ text: 'Tim Raines' }, { text: 'PLAYERS', absent: true }],
        readBack: async () => {
          expect(await leafCount(web, 'Mookie Betts')).equals(0)
          expect(
            await hasLabel(web, `Add Staff to ${name('Demo Regular')}`)
          ).equals(true)
        },
        golden: goldenOf(world)
      })
    },

    'empty-staff-add-by-address': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'leagueAdmin',
        peoplePath('season', world.ids.playoffs),
        'STAFF'
      )
      const pill = '[data-testid="people-add-staff"]'
      await waitForCss(web, pill)
      await ctx.checkpoint('season-empty-staff', {
        expect: [{ text: 'STAFF' }],
        readBack: async () => {
          expect(await sectionCount(web, pill), 'Staff counts none').equals('0')
        },
        golden: goldenOf(world)
      })
      await tapNamed(web, `Add Staff to ${name('Demo Playoffs')}`)
      await waitForText(web, 'Add People')
      await ctx.checkpoint('add-people-unchecked', {
        expect: [{ text: 'Add People' }],
        readBack: async () => {
          expect(
            (await switchesOf(web)).some(row => row.on),
            'nothing checked'
          ).equals(false)
        }
      })
      // Mike holds nothing anybody here can find him by: added by address.
      const newcomer = world.accounts.newcomer
      await fillField(web, 'E-mail addresses', newcomer.email)
      await tapNamed(web, 'Add people')
      await waitForText(web, 'Mike Piazza')
      await ctx.checkpoint('added-as-spectator', {
        expect: [{ text: 'SPECTATORS' }, { text: 'Mike Piazza' }],
        readBack: async () => {
          const rows = await stackSql(
            ctx,
            'select user_id from season_members where season_id = $1 and user_id = $2',
            [world.ids.playoffs, newcomer.userId]
          )
          expect(rows).to.have.length(1)
        }
      })
    },

    'team-adds-beside-counts': async ctx => {
      const { world, name } = await seed(ctx)
      const hawks = name('Demo Hawks')
      const teamPeople = peoplePath('team', world.ids.teamA)
      const web = await signedInAt(ctx, 'leagueAdmin', teamPeople, 'PLAYERS')
      await scrollToLeaf(web, 'STAFF')
      await ctx.checkpoint('team-people', {
        expect: [{ text: 'PLAYERS' }, { text: 'STAFF' }],
        readBack: async () => {
          for (const add of ADDS) {
            const label = `${add} to ${hawks}`
            const boxes = await pillAndCount(web, label)
            expect(boxes, `${label} and its count`).not.equals(null)
            expect(pillBesideCount(boxes!.pill, boxes!.count, label)).equals(
              undefined
            )
          }
        },
        golden: goldenOf(world)
      })

      // Add Player asks whether to add an existing player or create one.
      await tapNamed(web, `Add Player to ${hawks}`)
      await waitForText(web, 'Create new player')
      await ctx.checkpoint('team-add-player-sheet', {
        expect: [
          { text: 'Add existing player' },
          { text: 'Create new player' }
        ],
        golden: goldenOf(world)
      })
      await tapNamed(web, 'Create new player')
      await waitForLocation(
        web,
        at => at.pathname.endsWith('/settings/create-player'),
        'Create Player opens'
      )
      await openPath(ctx, web, teamPeople)
      await waitForText(web, 'PLAYERS')
      await tapNamed(web, `Add Player to ${hawks}`)
      await tapNamed(web, 'Add existing player')
      await waitForLocation(
        web,
        at => at.pathname.endsWith('/settings/add-player'),
        'the Add Player search opens'
      )

      // Add Admin opens Add People with Admin checked; Spectator is last,
      // on and locked, and nothing says "Adds them as".
      await openPath(ctx, web, teamPeople)
      await waitForText(web, 'PLAYERS')
      await tapNamed(web, `Add Admin to ${hawks}`)
      await waitForLocation(
        web,
        at =>
          at.pathname.endsWith('/settings/people') &&
          at.search.includes('role=admin'),
        'Add People opens for an admin'
      )
      await waitForText(web, 'Add People')
      await scrollToLeaf(web, 'Spectator')
      await ctx.checkpoint('add-people-spectator', {
        expect: [
          { text: 'Add People' },
          {
            text: exactly('View all team members, see stats, and watch videos.')
          },
          { text: '.*Adds them as.*', absent: true }
        ],
        readBack: async () => {
          const switches = await switchesOf(web)
          expect(switches[0]?.on, 'Admin is checked').equals(true)
          const spectator = switches.find(row => row.label === 'Spectator')
          expect(spectator, 'Spectator locked on').deep.include({
            on: true,
            locked: true
          })
          expect(switches.at(-1)?.label).equals('Spectator')
          expect(await bodyText(web)).not.includes('Adds them as')
        },
        golden: goldenOf(world)
      })
    },

    'follower-sees-no-adds': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'follower',
        peoplePath('team', world.ids.teamA),
        'ADMINS'
      )
      await ctx.checkpoint('team-people-follower', {
        expect: [
          { text: 'ADMINS' },
          ...ADDS.map(add => ({
            text: exactly(`${add} to ${name('Demo Hawks')}`),
            absent: true
          }))
        ],
        readBack: async () => {
          for (const add of ADDS) {
            const label = `${add} to ${name('Demo Hawks')}`
            expect(await hasLabel(web, label), label).equals(false)
          }
        }
      })
    },

    'affiliations-direct-only': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(ctx, 'bystander', '/account', 'AFFILIATIONS')
      await ctx.checkpoint('league-admin-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          const text = await affiliationsText(web)
          expect(text).includes(name('Demo League A'))
          expect(text).includes('Admin')
          expect(text).not.includes(name('Demo Regular'))
          expect(text).not.includes(name('Demo Hawks'))
        },
        golden: goldenOf(world)
      })
    },

    'affiliations-pills-and-unfollow': async ctx => {
      const { world, name } = await seed(ctx)
      const eagles = name('Demo Eagles')
      const regular = name('Demo Regular')
      const web = await signedInAt(ctx, 'outsider', '/account', 'AFFILIATIONS')
      await scrollToLeaf(web, 'EMAIL ADDRESSES')
      await ctx.checkpoint('account-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          expect(
            await affiliationsBelowAddEmail(web),
            'Affiliations sits below Add email address'
          ).equals(true)
          const text = await affiliationsText(web)
          for (const shown of [regular, 'Coach', 'Scorekeeper', eagles])
            expect(text).includes(shown)
        },
        golden: goldenOf(world)
      })
      await tapNamed(web, `Following ${eagles}`)
      await waitForText(web, `Stop following ${eagles}?`)
      await ctx.checkpoint('unfollow-confirm', {
        expect: [{ text: exactly(`Stop following ${eagles}?`) }],
        golden: goldenOf(world)
      })
      await tapNamed(web, 'Stop Following')
      await ctx.checkpoint('unfollowed', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          expect(await affiliationsText(web)).not.includes(eagles)
          const rows = await stackSql(
            ctx,
            'select user_id from follows where user_id = $1 and group_id = $2',
            [world.accounts.outsider.userId, world.ids.teamB]
          )
          expect(rows).deep.equals([])
        }
      })
      await tapNamed(web, `Open ${regular}`)
      await waitForLocation(
        web,
        at => at.pathname.includes(world.ids.seasonA),
        'the row opens its season'
      )
      await ctx.checkpoint('season-opened', { expect: [{ text: regular }] })
    },

    'guardian-affiliation-opens-player': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(ctx, 'guardian', '/account', 'AFFILIATIONS')
      let row: string | null = null
      await ctx.checkpoint('guardian-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          const text = await affiliationsText(web)
          expect(text).includes('Mookie')
          expect(text).includes('Guardian')
          expect(text).includes(name('Demo Hawks'))
          // Named as the roster names him to his guardian.
          row = await playerRowLabel(web, 'Mookie')
          expect(row, 'a row that opens Mookie').not.equals(null)
        }
      })
      await web.m.tapOn({ css: byLabel(row!), timeout: 15_000 })
      await waitForLocation(
        web,
        at => at.pathname.includes(world.accounts.player.userId),
        'the row opens the player'
      )
      await ctx.checkpoint('player-opened', {
        expect: [{ text: '.*Mookie.*' }]
      })
    }
  }
})
