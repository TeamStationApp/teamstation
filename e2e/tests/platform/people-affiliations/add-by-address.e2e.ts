import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  fillField,
  stackSql,
  tapNamed,
  waitForCss,
  waitForText
} from '../../../rigs/platform/nodeActivity'
import {
  peoplePath,
  sectionCount,
  signedInAt,
  switchesOf
} from '../../../rigs/platform/peopleSections'

/**
 * A season with no staff offers Add Staff beside its count of none, and Add
 * People adds a person nobody can find by name through their address, as a
 * spectator. Apart from `sections-and-affiliations` because the address it
 * adds is a test mailbox's, which mail capture keeps.
 */

const WORLD = 'people-affiliations'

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
  id: 'platform/people-affiliations/add-by-address',
  title:
    "A season's empty Staff offers its add, and Add People adds a person by address",
  kind: 'e2e',
  covers: [
    'src/app/components/PeopleList.tsx',
    'src/app/components/SectionHeader.tsx',
    'src/server/routes/teams.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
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
          // No role is checked. Spectator, which everybody added gets, is
          // the last row, on and locked, as on every Add People.
          const switches = await switchesOf(web)
          const spectator = switches.at(-1)
          expect(spectator, 'Spectator last, on and locked').deep.equals({
            label: 'Spectator',
            on: true,
            locked: true
          })
          expect(
            switches
              .slice(0, -1)
              .filter(row => row.on)
              .map(row => row.label),
            'no role checked'
          ).deep.equals([])
          expect(switches.length, 'the roles are listed').greaterThan(1)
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
    }
  }
})
