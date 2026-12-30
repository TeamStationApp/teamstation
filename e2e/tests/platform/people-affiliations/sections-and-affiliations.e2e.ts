import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import { atRowTop, pillBesideCount } from '../../../rigs/platform/geometry'
import {
  bodyText,
  byLabel,
  exactly,
  openPath,
  signedInBrowser,
  stackSql,
  tapNamed,
  waitForLocation,
  waitForText,
  worldGolden
} from '../../../rigs/platform/nodeActivity'
import {
  affiliationsBelowAddEmail,
  affiliationsInView,
  affiliationsText,
  type BadgeRow,
  badgeRows,
  centreAffiliations,
  hasLabel,
  leafCount,
  peoplePath,
  pillAndCount,
  playerRowLabel,
  scrollToLeaf,
  signedInAt,
  switchesOf
} from '../../../rigs/platform/peopleSections'

/**
 * The People sections of a league, a division and a team, with their Add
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

/** Scrolls the leaf reading exactly `text` to just below the page's top bar. */
async function scrollBelowBar(web: WebSession, text: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const node = [...document.querySelectorAll('*')].find(candidate =>
        candidate.childElementCount === 0 &&
        candidate.textContent === ${scriptLiteral(text)})
      if (node !== undefined) {
        node.style.scrollMarginTop = '80px'
        node.scrollIntoView({ block: 'start' })
      }
      return true`
  })
}

/** A row's inset, the app's `cardContentInsetRem`: where its content starts. */
const ROW_INSET = 16

/** Gives a person of the world another name, as the lists read it. */
async function rename(
  ctx: HarnessContext,
  userId: string,
  first: string,
  last: string
): Promise<void> {
  await stackSql(
    ctx,
    'update users set first_name = $2, last_name = $3, display_name = $4 where id = $1',
    [userId, first, last, `${first} ${last}`]
  )
}

/** The row of `title` among the rows with a badge reading `label`. */
async function badgeRowOf(
  web: WebSession,
  label: string,
  title: string
): Promise<BadgeRow> {
  const rows = await badgeRows(web, label)
  const row = rows.find(each => each.title === title)
  expect(row, `${title}'s row, with a ${label} badge`).not.equals(undefined)
  return row!
}

/** The badge is under the name, from the name's left edge, and whole. */
function expectBadgeUnder({ title, name, badge, badgeCut }: BadgeRow): void {
  expect(badge.top, `${title}'s badge, below the name`).gte(
    name.top + name.height
  )
  expect(badge.left, `${title}'s badge, from the name's left edge`).closeTo(
    name.left,
    1
  )
  expect(badgeCut, `${title}'s badge is cut`).equals(false)
}

/** The badge is at the row's upper right, right of the name, and whole. */
function expectBadgeBeside(found: BadgeRow): void {
  const { title, row, name, badge, badgeCut } = found
  expect(
    atRowTop(row, badge, { inset: ROW_INSET, label: `${title}'s badge` })
  ).equals(undefined)
  expect(badge.left, `${title}'s badge, right of the name`).gte(
    name.left + name.width
  )
  expect(badgeCut, `${title}'s badge is cut`).equals(false)
}

export default defineHarness({
  id: 'platform/people-affiliations/sections-and-affiliations',
  title:
    'People sections list the right people with their adds beside the counts, and Affiliations list only direct places',
  kind: 'e2e',
  covers: [
    'src/app/components/PeopleList.tsx',
    'src/app/components/ListRow.tsx',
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
  services: [],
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
      // A league's People lists its Admins and Staff only: its spectators,
      // families and followers are its divisions' and teams'.
      await waitForText(web, 'STAFF')
      await ctx.checkpoint('league-people', {
        expect: [
          { text: 'ADMINS' },
          { text: 'STAFF' },
          { text: 'SPECTATORS', absent: true },
          { text: 'FAMILY MEMBERS', absent: true },
          { text: 'FOLLOWERS', absent: true },
          { text: 'PLAYERS', absent: true }
        ],
        readBack: async () => {
          const text = await bodyText(web)
          for (const section of [
            'PLAYERS',
            'SPECTATORS',
            'FAMILY MEMBERS',
            'FOLLOWERS'
          ])
            expect(text, section).not.includes(section)
          expect(
            await leafCount(web, 'Mookie Betts'),
            'no row for Mookie'
          ).equals(0)
          expect(text).not.includes('Guardian of Mookie Betts')
        },
        golden: await worldGolden(web, world)
      })
    },

    'division-people-staff': async ctx => {
      const { world, name } = await seed(ctx)
      const web = await signedInAt(
        ctx,
        'leagueAdmin',
        peoplePath('division', world.ids.divisionA),
        'ADMINS'
      )
      await waitForText(web, 'Tim Raines')
      await ctx.checkpoint('division-people', {
        expect: [{ text: 'Tim Raines' }, { text: 'PLAYERS', absent: true }],
        readBack: async () => {
          expect(await leafCount(web, 'Mookie Betts')).equals(0)
          expect(
            await hasLabel(web, `Add Staff to ${name('Demo Regular')}`)
          ).equals(true)
          // The league's administrator is one here too, and says so in a
          // badge at the row's upper right.
          const rows = await badgeRows(web, 'League admin')
          expect(rows, 'rows with a League admin badge').not.deep.equals([])
          for (const row of rows) expectBadgeBeside(row)
        },
        golden: await worldGolden(web, world)
      })
    },

    /**
     * At 320 px a League admin badge goes under a name it does not fit
     * beside, and a name too long even for its own line is cut above its
     * whole badge. A row with a role line keeps its badge at the upper right
     * and cuts the name. At 402 px a badge that fits is beside its name.
     */
    'badge-under-name': async ctx => {
      const { world } = await seed(ctx)
      const { bystander, member } = world.accounts
      // Two longer names, given before anybody signs in and reads a list.
      await rename(ctx, bystander.userId, 'Vladimir', 'Guerrero')
      await rename(ctx, member.userId, 'Christian', 'Encarnacion-Strand')
      const divisionPeople = peoplePath('division', world.ids.divisionA)
      const web = await signedInBrowser(ctx, 'leagueAdmin', {
        width: 320,
        height: 874
      })
      await openPath(ctx, web, divisionPeople)
      await waitForText(web, 'Christian Encarnacion-Strand')
      // The picture holds the Admins and the Spectators.
      await scrollBelowBar(web, 'ADMINS')
      await web.m.waitForAnimationToEnd()
      await web.m.takeScreenshot({
        path: ctx.artifact('division-people-320.png')
      })
      await ctx.checkpoint('badges-under-names', {
        expect: [{ text: 'Babe Ruth' }, { text: 'Vladimir Guerrero' }],
        readBack: async () => {
          for (const title of ['Babe Ruth', 'Vladimir Guerrero']) {
            const found = await badgeRowOf(web, 'League admin', title)
            expectBadgeUnder(found)
            expect(found.nameCut, `${title} is cut`).equals(false)
            // A row of one line is 72 px tall.
            expect(found.row.height - 72, `${title}'s row, taller by`).within(
              8,
              14
            )
          }
          const longest = await badgeRowOf(
            web,
            'League spectator',
            'Christian Encarnacion-Strand'
          )
          expectBadgeUnder(longest)
          expect(longest.nameCut, 'the longest name is cut').equals(true)
        }
      })

      await openPath(ctx, web, peoplePath('team', world.ids.teamA))
      await waitForText(web, 'Tim Raines')
      await scrollBelowBar(web, 'STAFF')
      await web.m.waitForAnimationToEnd()
      await web.m.takeScreenshot({ path: ctx.artifact('team-people-320.png') })
      await ctx.checkpoint('badge-beside-role', {
        expect: [{ text: 'Coach · Scorekeeper' }],
        readBack: async () => {
          const found = await badgeRowOf(web, 'Division coach', 'Tim Raines')
          expectBadgeBeside(found)
          expect(found.nameCut, 'Tim Raines is cut').equals(true)
        }
      })

      const wider = await signedInBrowser(ctx, 'leagueAdmin', {
        width: 402,
        height: 874
      })
      await openPath(ctx, wider, divisionPeople)
      await waitForText(wider, 'Babe Ruth')
      await wider.m.waitForAnimationToEnd()
      await ctx.checkpoint(
        'badge-beside-name',
        {
          expect: [{ text: 'Babe Ruth' }],
          readBack: async () => {
            const found = await badgeRowOf(wider, 'League admin', 'Babe Ruth')
            expectBadgeBeside(found)
            expect(found.nameCut, 'Babe Ruth is cut').equals(false)
          }
        },
        wider.m
      )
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
        golden: await worldGolden(web, world)
      })

      // Add Player asks whether to add an existing player or create one.
      await tapNamed(web, `Add Player to ${hawks}`)
      await waitForText(web, 'Create new player')
      await ctx.checkpoint('team-add-player-sheet', {
        expect: [
          { text: 'Add existing player' },
          { text: 'Create new player' }
        ],
        golden: await worldGolden(web, world)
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
        golden: await worldGolden(web, world)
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
      // Affiliations is below the fold: the list goes to the middle of the
      // window, so its heading and its row are on screen for the golden.
      await affiliationsText(web)
      await centreAffiliations(web)
      await web.m.waitForAnimationToEnd()
      await ctx.checkpoint('league-admin-affiliations', {
        expect: [{ text: 'AFFILIATIONS' }],
        readBack: async () => {
          expect(
            await affiliationsInView(web),
            'the heading and the whole list are on screen'
          ).equals(true)
          const text = await affiliationsText(web)
          expect(text).includes(name('Demo League A'))
          expect(text).includes('Admin')
          expect(text).not.includes(name('Demo Regular'))
          expect(text).not.includes(name('Demo Hawks'))
        },
        golden: await worldGolden(web, world)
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
        golden: await worldGolden(web, world)
      })
      await tapNamed(web, `Following ${eagles}`)
      await waitForText(web, `Stop following ${eagles}?`)
      await ctx.checkpoint('unfollow-confirm', {
        expect: [{ text: exactly(`Stop following ${eagles}?`) }],
        golden: await worldGolden(web, world)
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
        at => at.pathname.includes(world.ids.divisionA),
        'the row opens its division'
      )
      await ctx.checkpoint('division-opened', { expect: [{ text: regular }] })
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
      // Affiliations is below the fold: the row comes to the middle first.
      await web.m.evalBrowserScript({
        script: `const row = document.querySelector(${scriptLiteral(byLabel(row!))})
          if (row !== null) row.scrollIntoView({ block: 'center' })
          return true`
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
