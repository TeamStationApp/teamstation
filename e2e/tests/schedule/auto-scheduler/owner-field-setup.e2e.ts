import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  at,
  byLabel,
  calendarOpen,
  calendarTo,
  element,
  FIELD_ONE_HOURS,
  fill,
  gone,
  leaveWeek,
  monthsToOctober2026,
  pageApiOk,
  PHOTO_INPUT,
  scrollTo,
  shown,
  signedIn,
  solidPng,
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
 * The owner of a claimed venue sets it up: two fields, each in its sizes, a
 * venue photo, Field 2 deleted only after confirming, and Field 1 with its
 * photo, its own hours (typed into its week), its year's dates and a
 * day's blackout, kept after a reload. Field 1's pin, which needs Google's
 * map, is `field-pin`.
 */

const BLACKOUT = 'Remove blackout Saturday, April 17, 2027'

export default defineHarness({
  id: 'schedule/auto-scheduler/owner-field-setup',
  title:
    'A venue owner adds fields with sizes, photos, hours, dates and a blackout, and deletes one only after confirming',
  kind: 'e2e',
  covers: [
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/platform/pickAccountPhoto.ts',
    'src/common/venues.ts',
    'src/common/weeklyHours.ts',
    'src/server/routes/venues.ts',
    'src/server/venues/venues.ts'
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy E2, but for Field 1's pin (field-pin).
    'fields-hours-and-photos': async ctx => {
      const world = await ctx.fixture(WORLD)
      const park = worldNames(world.nonce).park
      const venueId = world.ids.parkVenue
      const sql = sqlOf(ctx)
      // A 16:9 photo of a field's green, to upload.
      const photo = ctx.artifact('field-photo.png')
      writeFileSync(photo, solidPng(1280, 720, [0x3f, 0x7f, 0x2f]))
      const admin = await signedIn(ctx, 'parkAdmin')
      // The park is made with no date windows, which is open all day. Field 1
      // takes its own hours from the venue's one undated window, so that
      // window is given, every day off, as a venue saved with no hours held
      // one.
      await pageApiOk(admin.m, 'PUT', `/venues/${venueId}`, {
        defaultWindows: [{ from: '0001-01-01', hours: [] }]
      })
      // The notice is the toast over the page, which fades: the venue's
      // `Photo saved.` is waited out before the field's photo, so the one
      // read is the field's own.
      const uploadPhoto = async (place: string): Promise<void> => {
        await gone(admin.page, 'Photo saved.')
        await tapLabel(admin.m, `Add ${place} photo`)
        await admin.m.uploadFile({
          css: PHOTO_INPUT,
          path: photo,
          timeout: STEP_MS
        })
        await shown(admin.page, 'Photo saved.')
      }
      await visit(ctx, admin, `/venues/${venueId}`)
      // The venue's Add field is a whole row under its Main field, with no
      // header Add.
      await until(
        admin.page,
        `[...document.querySelectorAll('[aria-label="Add field"]')].map(node => node.textContent).join('|') === 'addAdd fieldchevron_right'`
      )
      for (const [name, sizes] of [
        // T-ball and 46/60 are two sizes; Field 1 is 46/60, not T-ball.
        ['Field 1', ['46/60', '50/70']],
        ['Field 2', ['50/70', '55/80']]
      ] as const) {
        await tapLabel(admin.m, 'Add field')
        await fill(admin.m, admin.page, 'Field name', name)
        await element(admin.page, byLabel('T-ball'))
        for (const size of sizes) await tapLabel(admin.m, size)
        await tapLast(admin.m, 'Add field')
        await shown(admin.page, `${name} added.`)
      }
      await uploadPhoto(park)
      await admin.m.takeScreenshot(ctx.artifact('venue-screen-owner.png'))
      await tapLabel(admin.m, 'Delete Field 2')
      await admin.m.tapOn({ text: 'Cancel', timeout: STEP_MS })
      await ctx.checkpoint(
        'cancel-keeps-field',
        {
          readBack: async () => {
            await shown(admin.page, 'Field 2')
          }
        },
        admin.m
      )
      await tapLabel(admin.m, 'Delete Field 2')
      await tapLast(admin.m, 'Delete')
      await element(admin.page, byLabel('Open Field 2'), true)
      await tapLabel(admin.m, 'Open Field 1')
      const fieldId = (await at(admin.page, /\/fields\/fld_/)).split('/')[4]
      await uploadPhoto('Field 1')
      await admin.m.evalBrowserScript({
        script: 'window.scrollTo(0, 0); return true'
      })
      await admin.m.takeScreenshot(ctx.artifact('field-screen-photo.png'))
      // Its own hours: Saturday turned on, then 8:00 AM to 6:00 PM typed.
      await admin.m.tapOn({ text: 'Its own hours', timeout: STEP_MS })
      await shown(admin.page, 'This field now keeps its own hours.')
      const week = 'Field hours from Existing hours'
      await tapLabel(admin.m, `${week}: Saturday`)
      await typeTime(admin.m, admin.page, `${week}: Saturday starts`, '8am')
      await typeTime(
        admin.m,
        admin.page,
        `${week}: Saturday ends`,
        '6pm',
        'tab'
      )
      await leaveWeek(admin.m)
      await ctx.checkpoint(
        'saturday-hours',
        {
          readBack: async () => {
            await element(
              admin.page,
              `[data-testid="week-block-sat"]${byLabel(`${week}: Saturday, 8:00 AM to 6:00 PM`)}`
            )
          }
        },
        admin.m
      )
      await weekSaved(admin.page)
      // The weekday evenings are set the same way; the API saves the time.
      await pageApiOk(admin.m, 'PUT', `/venues/${venueId}/fields/${fieldId}`, {
        hours: FIELD_ONE_HOURS
      })
      await visit(ctx, admin, `/venues/${venueId}/fields/${fieldId}`)
      await element(
        admin.page,
        `[data-testid="week-block-mon"]${byLabel(`${week}: Monday, 5:00 PM to 9:00 PM`)}`
      )
      // The year's dates, October to September. The calendar opens on this
      // month, which can be after October 2026.
      await tapLabel(admin.m, 'Dates: Open all year')
      const toOctober = monthsToOctober2026(new Date())
      await calendarTo(
        admin.m,
        admin.page,
        '2026-10-01',
        toOctober < 0,
        Math.abs(toOctober) + 1
      )
      await tapLabel(admin.m, '2026-10-01')
      await calendarTo(admin.m, admin.page, '2027-09-30', false, 13)
      await tapLabel(admin.m, '2027-09-30')
      await admin.m.tapOn({ text: 'Use this range', timeout: STEP_MS })
      await shown(admin.page, 'Oct 1, 2026 – Sep 30, 2027')
      // A blackout of one day: the same day twice in the range calendar.
      await admin.m.tapOn({ text: 'Add blackout dates', timeout: STEP_MS })
      await calendarOpen(admin.page)
      await calendarTo(admin.m, admin.page, '2027-04-17', false, 25)
      await tapLabel(admin.m, '2027-04-17')
      await tapLabel(admin.m, '2027-04-17')
      await admin.m.tapOn({ text: 'Use this range', timeout: STEP_MS })
      // Read as the toast shows it, not after the checkpoint's own reads.
      await shown(admin.page, 'Blackout days saved.')
      await ctx.checkpoint(
        'availability-saved',
        {
          readBack: async () => {
            await element(admin.page, byLabel(BLACKOUT))
            const { rows } = await sql(
              'select photo_path from venue_fields where id = $1',
              [fieldId]
            )
            expect(rows[0].photo_path).not.equals(null)
          }
        },
        admin.m
      )
      await admin.m.takeScreenshot(
        ctx.artifact('field-screen-availability.png')
      )
      // Kept after a reload.
      await visit(ctx, admin, `/venues/${venueId}/fields/${fieldId}`)
      await element(admin.page, byLabel(BLACKOUT))
      await scrollTo(admin.m, { text: 'Step 2: Field sizes' })
      await admin.m.takeScreenshot(ctx.artifact('field-screen-sizes.png'))
      await ctx.checkpoint(
        'field-two-deleted',
        {
          readBack: async () => {
            const { rows } = await sql(
              `select deleted_at from venue_fields
               where venue_id = $1 and name = 'Field 2'`,
              [venueId]
            )
            expect(rows).lengthOf(1)
            expect(rows[0].deleted_at).not.equals(null)
          }
        },
        admin.m
      )
    }
  }
})
