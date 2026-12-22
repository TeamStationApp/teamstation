import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { fieldsRowCss } from '../../../rigs/schedule/divisionStages'
import {
  at,
  byLabel,
  element,
  fill,
  gone,
  holds,
  lastSegment,
  pageApiOk,
  shown,
  signedIn,
  sqlOf,
  STEP_MS,
  tapLabel,
  tapLast,
  tapUncovered,
  visit,
  WORLD,
  worldNames
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A league claims a venue: found at Google from the Auto-Scheduler's Field
 * Manager, claimed, told to the site administrator, and approved once seven
 * days pass, with another league's claimed venue found by a search. Another
 * league asks to co-own it, is declined, asks again and is approved by the
 * site administrator; both leave or are removed, and the venue is unclaimed
 * with its fields until the first league claims it again.
 *
 * The stack's Google stand-in (`e2e/core/placesStub.ts`) knows one place,
 * "Neutral Field", which is what a search finds and the league claims. The
 * server's clock is real, so the week a claim waits is the claim's own
 * times moved a week back in the stack's database.
 */

/** Where the admin's browser says it is: near the world's parks. */
const NEAR = { latitude: '40.0', longitude: '-75.2' }

/** The only place the stack's Google stand-in answers. */
const STUB_PLACE = { id: 'e2e-venue', name: 'Neutral Field' }

/** A week and a minute: a pending claim's whole wait, passed. */
const WEEK_AGO = `interval '7 days 1 minute'`

async function claimsPassAWeek(
  ctx: HarnessContext,
  venueId: string
): Promise<void> {
  await sqlOf(ctx)(
    `update venue_claims
       set requested_at = requested_at - ${WEEK_AGO},
           approves_at = approves_at - ${WEEK_AGO}
     where venue_id = $1 and status = 'pending'`,
    [venueId]
  )
}

interface Inbox {
  hasPending: boolean
  items: Array<{ type: string; title: string; venueId?: string }>
  nextCursor: string | null
}

/**
 * Every item of a person's Pending (or History), page by page. A site
 * administrator's inbox (and its `hasPending`) spans the whole stack, which
 * other scenarios share, and a page holds the oldest items first
 * (`compareKeys` in `src/server/notifications/inboxPage.ts`), so a scenario
 * reads all of it and picks its own items there.
 */
async function inboxItems(
  m: Parameters<typeof pageApiOk>[0],
  history = false
): Promise<Inbox['items']> {
  const items: Inbox['items'] = []
  let cursor: string | null = null
  do {
    const page = (await pageApiOk(
      m,
      'GET',
      `/me/notifications?limit=100${history ? '&history=1' : ''}${cursor == null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`
    )) as Inbox
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor != null)
  return items
}

export default defineHarness({
  id: 'schedule/auto-scheduler/venue-claims',
  title:
    'A league claims a venue found at Google, approved after seven days, and another league co-owns it, leaves it and it is claimed again',
  kind: 'e2e',
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/FieldManagerScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/common/venues.ts',
    'src/server/routes/venues.ts',
    'src/server/venues/**'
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy E1.
    'claim-at-google': async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const sql = sqlOf(ctx)
      const league = world.ids.baseLeague
      const leagueName = named.league('base')
      // The stand-in's one place is unclaimed for this scenario: a venue an
      // earlier scenario on this stack made of it gives the place back.
      await sql(
        `update venues set google_place_id = google_place_id || ':' || id
         where google_place_id = $1`,
        [STUB_PLACE.id]
      )
      // The Neighbour League already owns Harbor Field, so the list has a
      // claimed venue nearby: claimed, and approved by the site administrator.
      const neighbour = await signedIn(ctx, 'neighbourAdmin')
      const harbor = (await pageApiOk(
        neighbour.m,
        'GET',
        `/venues/${world.ids.harborVenue}`
      )) as { placeId: string }
      const claimed = (await pageApiOk(neighbour.m, 'POST', '/venues', {
        placeId: harbor.placeId,
        leagueId: world.ids.neighbourLeague
      })) as { id: string; claims: Array<{ id: string }> }
      const site = await signedIn(ctx, 'siteAdmin')
      await pageApiOk(
        site.m,
        'POST',
        `/venues/${claimed.id}/claims/${claimed.claims[0].id}/decisions`,
        { decision: 'approve' }
      )
      const admin = await signedIn(ctx, 'baseAdmin')
      await admin.m.grantPermissions({ permissions: ['geolocation'] })
      await admin.m.setLocation(NEAR)
      // The Auto-Scheduler is on the page of the league's season.
      await visit(ctx, admin, `/seasons/${world.ids.baseSeason}`)
      await admin.m.tapOn({ text: 'Auto-Scheduler', timeout: STEP_MS })
      await at(admin.page, /\/scheduler$/)
      await tapUncovered(admin.m, fieldsRowCss(league))
      await at(admin.page, /\/scheduler\/fields$/)
      // Another league's claimed venue is listed only for a search.
      await shown(admin.page, 'No claimed venues yet.')
      expect(await holds(admin.page, named.harbor)).equals(false)
      await fill(admin.m, admin.page, 'Search venues', named.harbor)
      await ctx.checkpoint(
        'claimed-by-search',
        {
          readBack: async () => {
            await shown(admin.page, 'CLAIMED VENUES')
            await shown(admin.page, named.harbor)
          }
        },
        admin.m
      )
      // The last search's cards go before the next one's come.
      await fill(admin.m, admin.page, 'Search venues', '')
      await gone(admin.page, named.harbor)
      await fill(admin.m, admin.page, 'Search venues', STUB_PLACE.name)
      await shown(admin.page, 'UNCLAIMED VENUES')
      await admin.m.takeScreenshot(ctx.artifact('field-manager-search.png'))
      await tapLabel(admin.m, `Open ${STUB_PLACE.name}`)
      await at(admin.page, new RegExp(`^/venues/place/${STUB_PLACE.id}$`))
      await shown(admin.page, 'Claim this venue')
      await admin.m.tapOn({ text: 'Claim', role: 'button', timeout: STEP_MS })
      const venueId = lastSegment(await at(admin.page, /^\/venues\/ven_/))
      await ctx.checkpoint(
        'claim-pending',
        {
          readBack: async () => {
            await shown(admin.page, 'Claim pending')
            await shown(admin.page, 'approved automatically on')
            // A claim is History from the start: it lights no bell on its
            // own, so it is nowhere in the site administrator's Pending.
            expect(
              (await inboxItems(site.m)).filter(
                item => item.venueId === venueId
              )
            ).deep.equals([])
            const history = await inboxItems(site.m, true)
            expect(
              history.some(
                item => item.type === 'venueClaim' && item.venueId === venueId
              ),
              `a venueClaim for ${venueId} among the site administrator's ${history.length} History items`
            ).equals(true)
          }
        },
        admin.m
      )
      await admin.m.takeScreenshot(ctx.artifact('venue-claim-pending.png'))
      await claimsPassAWeek(ctx, venueId)
      await visit(ctx, admin, `/venues/${venueId}`)
      await ctx.checkpoint(
        'claim-approved',
        {
          readBack: async () => {
            await shown(admin.page, leagueName)
            expect(await holds(admin.page, 'Claim pending')).equals(false)
          }
        },
        admin.m
      )
      await visit(ctx, admin, `/groups/league/${league}/scheduler/fields`)
      await ctx.checkpoint(
        'own-and-nearby',
        {
          readBack: async () => {
            await shown(admin.page, `${leagueName} venues`.toUpperCase())
            expect(await holds(admin.page, 'CLAIMED VENUES')).equals(false)
          }
        },
        admin.m
      )
      await admin.m.takeScreenshot(ctx.artifact('field-manager-list.png'))
    },

    // Legacy E3.
    'co-owners': async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const venueId = world.ids.fieldsVenue
      const leagueName = named.league('fields')
      const neighbour = await signedIn(ctx, 'neighbourAdmin')
      const requestToCoOwn = async (): Promise<void> => {
        await visit(ctx, neighbour, `/venues/${venueId}`)
        await neighbour.m.tapOn({
          text: 'Request to co-own',
          role: 'button',
          timeout: STEP_MS
        })
        await shown(
          neighbour.page,
          'Your request to co-own this venue was sent.'
        )
      }
      await requestToCoOwn()
      const admin = await signedIn(ctx, 'fieldsAdmin')
      await visit(ctx, admin, `/venues/${venueId}`)
      await shown(admin.page, 'Request to co-own ·')
      await admin.m.takeScreenshot(ctx.artifact('venue-requests.png'))
      await tapLabel(admin.m, `Decline ${named.neighbour}`)
      // The notice shows in the toast over the page while it lasts: it is
      // read as it comes, not after the checkpoint's own reads.
      await shown(admin.page, `${named.neighbour}: declined.`)
      await ctx.checkpoint(
        'declined',
        {
          readBack: async () => {
            const told = await inboxItems(neighbour.m, true)
            expect(told.map(item => item.title)).includes(
              `${named.park}: request declined`
            )
          }
        },
        admin.m
      )
      await requestToCoOwn()
      const site = await signedIn(ctx, 'siteAdmin')
      await visit(ctx, site, `/venues/${venueId}`)
      await tapLabel(site.m, `Approve ${named.neighbour}`)
      await shown(site.page, `${named.neighbour}: approved.`)
      await ctx.checkpoint(
        'approved',
        {
          readBack: async () => {
            await element(
              site.page,
              byLabel(`Approve ${named.neighbour}`),
              true
            )
          }
        },
        site.m
      )
      await visit(ctx, admin, `/venues/${venueId}`)
      await tapLabel(admin.m, `Leave ${leagueName}`)
      await tapLast(admin.m, 'Leave')
      await element(admin.page, byLabel(`Leave ${leagueName}`), true)
      await visit(ctx, site, `/venues/${venueId}`)
      await tapLabel(site.m, `Remove ${named.neighbour}`)
      await tapLast(site.m, 'Remove')
      await ctx.checkpoint(
        'unclaimed-with-fields',
        {
          readBack: async () => {
            await shown(site.page, 'Unclaimed')
            await shown(site.page, 'Field 1')
          }
        },
        site.m
      )
      // The league claims it again, and owns it a week later with the same fields.
      await visit(ctx, admin, `/venues/${venueId}`)
      await admin.m.tapOn({ text: 'Claim', role: 'button', timeout: STEP_MS })
      await shown(admin.page, 'Claim pending')
      await claimsPassAWeek(ctx, venueId)
      await visit(ctx, admin, `/venues/${venueId}`)
      await ctx.checkpoint(
        'reclaimed',
        {
          readBack: async () => {
            await shown(admin.page, leagueName)
            await shown(admin.page, 'Field 1')
            expect(await holds(admin.page, 'Claim pending')).equals(false)
          }
        },
        admin.m
      )
    }
  }
})
