import { randomBytes } from 'node:crypto'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  byLabel,
  element,
  holds,
  leaveWeek,
  pageApiOk,
  pageText,
  scrollTo,
  shown,
  signedIn,
  sqlOf,
  STEP_MS,
  tapLabel,
  tapLast,
  typeTime,
  until,
  visit,
  weekSaved,
  WORLD,
  worldNames
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A game put on a registry field through Game Settings takes the venue's
 * name and address. A game right after it in the other size collides with
 * the venue's size switch: both games warn under their address, and both
 * teams' staff are told. A field whose hours shrink warns an upcoming game
 * that it is not open for it, and a completed game of nothing.
 */

const SIZE_SWITCH = 'too close to this one to change the field’s size'
const NOT_OPEN = 'is not open for all of this game'

/** The second game: noon on G1's Saturday, Bears at Comets, at 46/60. */
const SECOND_START = '2027-04-10T16:00:00.000Z'
const SECOND_END = '2027-04-10T18:00:00.000Z'

export default defineHarness({
  id: 'schedule/auto-scheduler/field-warnings',
  title:
    'A game on a registry field takes its venue, and a size switch or a field’s hours warn the games and their staff',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/FieldPickerScene.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/venues/fieldWarnings.ts',
    'src/server/venues/occupancy.ts',
    'src/server/schedule/gameApprovals.ts',
    'src/server/events/eventInfo.ts'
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy E4.
    'size-switch': async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const { ids } = world
      const g1 = ids.fieldsG1
      const fieldId = ids.fieldsField
      const sql = sqlOf(ctx)
      const admin = await signedIn(ctx, 'fieldsAdmin')
      await pageApiOk(admin.m, 'PUT', `/venues/${ids.fieldsVenue}`, {
        sizeSwitchMinutes: 30
      })
      await visit(ctx, admin, `/games/${g1}/settings`)
      await shown(admin.page, 'Swap home and away')
      await tapLabel(admin.m, 'Field: none chosen')
      await shown(admin.page, 'Choose field')
      // Example Park has one live field, so its venue goes straight to sizes.
      await admin.m.tapOn({ text: named.park, timeout: STEP_MS })
      await tapLabel(admin.m, 'Use 50/70')
      await element(admin.page, byLabel(`Field: ${named.park}/Field 1, 50/70`))
      // Game Settings scrolled to its venue fields, once the form has loaded.
      await until(
        admin.page,
        `(() => { const venue = document.querySelector('input[aria-label="Venue name (optional)"]'); return venue !== null && venue.value !== '' })()`
      )
      await scrollTo(admin.m, {
        css: 'input[aria-label="Venue name (optional)"]'
      })
      await admin.m.takeScreenshot(
        ctx.artifact('game-settings-venue-after.png')
      )
      await tapLast(admin.m, 'Save')
      await until(
        admin.page,
        `location.pathname === ${scriptLiteral(`/games/${g1}`)}`
      )
      await ctx.checkpoint(
        'g1-on-field',
        {
          readBack: async () => {
            const { rows } = await sql(
              'select field_id, field_size, venue, address from games where id = $1',
              [g1]
            )
            expect(rows[0]).include({
              field_id: fieldId,
              field_size: '50/70',
              venue: named.park,
              address: '1 Example Way, Demo City'
            })
          }
        },
        admin.m
      )
      // The second game, booked through the API as the division.
      const sent = (await pageApiOk(admin.m, 'POST', '/game-requests', {
        sender: { kind: 'division', id: ids.fieldsDivision },
        game: {
          homeTeamId: ids.fieldsTeamComets,
          awayTeamId: ids.fieldsTeamBears,
          divisionId: ids.fieldsDivision,
          startAt: SECOND_START,
          endAt: SECOND_END,
          timezone: 'America/New_York',
          venue: null,
          outsideTournament: null,
          status: 'scheduled',
          fieldId,
          fieldSize: '46/60'
        },
        idempotencyKey: `seed-second-game-${world.nonce}`
      })) as { gameId: string }
      const second = sent.gameId
      await visit(ctx, admin, `/games/${g1}?tab=info`)
      await ctx.checkpoint(
        'g1-warns',
        {
          readBack: async () => {
            await shown(admin.page, SIZE_SWITCH)
            expect(
              await admin.page.evaluate(`(() => {
                const row = document.querySelector('[data-testid="event-directions"]')
                return row === null ? '' : String(row.getAttribute('aria-label'))
              })()`)
            ).equals('Open directions')
          }
        },
        admin.m
      )
      await scrollTo(admin.m, { css: '[data-testid="event-field-warnings"]' })
      await admin.m.takeScreenshot(ctx.artifact('game-info-venue-after.png'))
      await visit(ctx, admin, `/games/${second}?tab=info`)
      await ctx.checkpoint(
        'second-warns',
        {
          readBack: async () => {
            await shown(admin.page, SIZE_SWITCH)
          }
        },
        admin.m
      )
      const told = `Field warning: ${named.team('Hawks')} at ${named.team('Owls')}`
      await visit(ctx, admin, '/notifications')
      await admin.m.tapOn({ text: 'History', role: 'button', timeout: STEP_MS })
      await ctx.checkpoint(
        'staff-told',
        {
          readBack: async () => {
            // The two warnings are told at one moment, so either may be first,
            // and the list draws only the rows near the screen.
            await shown(admin.page, 'Field warning: ')
            await scrollTo(admin.m, { css: '[aria-label^="Field warning: "]' })
            await shown(admin.page, told)
            const inbox = (await pageApiOk(
              admin.m,
              'GET',
              '/me/notifications?history=1'
            )) as { items: Array<{ type: string; gameId?: string }> }
            expect(
              inbox.items
                .filter(item => item.type === 'fieldWarning')
                .map(item => item.gameId ?? '')
                .sort((a, b) => a.localeCompare(b))
            ).deep.equals([g1, second].sort((a, b) => a.localeCompare(b)))
          }
        },
        admin.m
      )
      await scrollTo(admin.m, { text: told })
      await admin.m.takeScreenshot(
        ctx.artifact('notifications-field-warning.png')
      )
    },

    // Legacy E5.
    'outside-hours': async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const { ids } = world
      const sql = sqlOf(ctx)
      // A completed game on the field, last October.
      const done = `gam_${randomBytes(12).toString('base64url')}`
      await sql(
        `insert into games (id, home_team_id, away_team_id, division_id, start_at,
           end_at, timezone, venue, address, latitude, longitude, field_id,
           field_size, status, created_at, updated_at)
         values ($1, $2, $3, $4, '2026-10-10T14:00:00Z', '2026-10-10T16:00:00Z',
           'America/New_York', $5, '1 Example Way, Demo City', 40.02, -75.22,
           $6, '50/70', 'final', now(), now())`,
        [
          done,
          ids.gamesTeamFoxes,
          ids.gamesTeamRockets,
          ids.gamesDivision,
          named.park,
          ids.gamesField
        ]
      )
      const admin = await signedIn(ctx, 'gamesAdmin')
      await visit(
        ctx,
        admin,
        `/venues/${ids.gamesVenue}/fields/${ids.gamesField}`
      )
      const week = 'Field hours from Existing hours'
      await typeTime(admin.m, admin.page, `${week}: Saturday ends`, '11am')
      await leaveWeek(admin.m)
      await ctx.checkpoint(
        'saturday-cut',
        {
          readBack: async () => {
            await element(
              admin.page,
              `[data-testid="week-block-sat"]${byLabel(`${week}: Saturday, 8:00 AM to 11:00 AM`)}`
            )
          }
        },
        admin.m
      )
      await weekSaved(admin.page)
      await visit(ctx, admin, `/games/${ids.gamesG1}?tab=info`)
      await ctx.checkpoint(
        'upcoming-warns',
        {
          readBack: async () => {
            await shown(admin.page, NOT_OPEN)
          }
        },
        admin.m
      )
      await scrollTo(admin.m, { css: '[data-testid="event-field-warnings"]' })
      await admin.m.takeScreenshot(
        ctx.artifact('game-info-availability-warning.png')
      )
      await visit(ctx, admin, `/games/${done}?tab=info`)
      await ctx.checkpoint(
        'completed-warns-nothing',
        {
          readBack: async () => {
            await shown(admin.page, named.park)
            expect(await holds(admin.page, NOT_OPEN)).equals(false)
          }
        },
        admin.m
      )
      await scrollTo(admin.m, { css: '[data-testid="event-location"]' })
      await admin.m.takeScreenshot(
        ctx.artifact('game-info-completed-no-warning.png')
      )
      expect(await pageText(admin.page)).not.includes(NOT_OPEN)
    }
  }
})
