import { defineHarness } from '../../../core/spec'
import {
  containing,
  STAND_IN_CITY
} from '../../../rigs/app-shell/creationLogic'
import {
  chooseStandInCity,
  DESKTOP,
  expectPublicLocality,
  fill,
  open,
  present,
  press,
  signedIn,
  waitText
} from '../../../rigs/app-shell/creationSteps'

/**
 * A league created with a city confirmed by name is public with that city
 * and nothing more: the listing anybody reads, signed out, carries no
 * coordinates, though the city came from a place that has them (the stack's
 * Places stand-in answers Springfield with a latitude and longitude). This
 * is the web half of the creation module's native N1 vector; the phone half
 * is `app-shell/creation/native-location-photo#location`.
 */
export default defineHarness({
  id: 'app-shell/creation/public-locality',
  title:
    'A league created with a confirmed city lists that city publicly, with no coordinates',
  kind: 'e2e',
  covers: [
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/LocationScreen.tsx',
    'src/server/groups/createGroup.ts',
    'src/server/location/places.ts',
    'src/common/publicGroups.ts'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'locality-without-coordinates': async ctx => {
      const world = await ctx.fixture('league-pair')
      const league = `Demo Public League ${world.nonce}`
      const web = await signedIn(ctx, DESKTOP, 'emptyHome')
      await press(web, 'Create League')
      await fill(web, 'League name', league)
      await press(web, 'Continue')
      await chooseStandInCity(web)
      await waitText(web, STAND_IN_CITY)
      await press(web, 'Continue')
      await press(web, 'Use initials')
      await press(web, 'Create League')
      await present(web, '[aria-label="League settings"]')
      // Reloaded from Home, the league is there with the city it was given.
      await open(ctx, web, '/')
      await waitText(web, league)
      await ctx.checkpoint('league-listed', {
        expect: [{ text: containing(league) }],
        readBack: async () => {
          await expectPublicLocality(ctx, 'league', {
            name: league,
            city: STAND_IN_CITY,
            hasImage: false
          })
        }
      })
    }
  }
})
