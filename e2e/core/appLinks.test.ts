import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  appIdOf,
  DEVELOP_APP,
  PRODUCTION_ORIGIN,
  seatEnvironment,
  STABLE_APP
} from '../../Masonfile'
import {
  type AppLinkRun,
  appLinksFor,
  appLinksOf,
  noMasonSecret
} from './appLinks'
import { BlockedError, HarnessError } from './result'

const DEVELOP = {
  appId: DEVELOP_APP,
  origin: 'https://develop.teamstation.app',
  scheme: 'teamstation-develop://',
  schemes: ['teamstation', 'teamstation-develop']
}
const STABLE = {
  appId: STABLE_APP,
  origin: PRODUCTION_ORIGIN,
  scheme: 'teamstation://',
  schemes: ['teamstation']
}

function run(overrides: Partial<AppLinkRun> = {}): AppLinkRun {
  return {
    specId: 'platform/ios-scene/links',
    surface: 'ios-app',
    kinds: ['teamstation-ios', 'teamstation-android'],
    apps: {
      'teamstation-ios': DEVELOP_APP,
      'teamstation-android': DEVELOP_APP
    },
    devices: {
      phone: { deviceClass: 'ios-phone' },
      tablet: { deviceClass: 'android-tablet' },
      tv: { deviceClass: 'apple-tv' },
      watch: { deviceClass: 'wearable' }
    },
    ...overrides
  }
}

function thrown(action: () => unknown): Error {
  try {
    action()
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing was thrown')
}

describe('ctx.appLinks', function () {
  it("reads each phone app id's links from the Mason build config", function () {
    expect(appLinksOf(DEVELOP_APP)).deep.equals(DEVELOP)
    expect(appLinksOf(STABLE_APP)).deep.equals(STABLE)
    expect(appLinksOf('app.teamstation.tv')).equals(undefined)
    expect(appLinksOf('app.example.ios')).equals(undefined)
  })

  it('refuses a Mason secret, naming it, since no phone build here reads one', function () {
    expect(() => noMasonSecret('TS_SEAT_TOKEN')).throws(
      'no Mason secret TS_SEAT_TOKEN outside a Mason stage'
    )
  })

  it('gives every build Mason makes the origin its archive was built with, whichever seat it talks to', function () {
    for (const branch of ['master', 'develop', 'paul/x']) {
      for (const seat of ['production', '3', 'e2e-03.teamstation.app']) {
        const ctx = {
          run: { branch, commit: 'c', params: { seat } },
          secret: (name: string): string => {
            throw new Error(`no secret ${name}`)
          }
        }
        const links = appLinksOf(appIdOf({ branch, seat }))
        expect(links?.origin, `${branch} ${seat}`).equals(
          seatEnvironment(ctx).TS_APP_ORIGIN
        )
      }
    }
  })

  it("answers the surface's build without a role", function () {
    expect(appLinksFor(run())).deep.equals(DEVELOP)
    expect(
      appLinksFor(
        run({
          surface: 'web-safari-ios',
          apps: {
            'teamstation-ios': STABLE_APP,
            'teamstation-android': DEVELOP_APP
          }
        })
      )
    ).deep.equals(STABLE)
    expect(
      appLinksFor(
        run({
          surface: 'android-app',
          apps: {
            'teamstation-ios': STABLE_APP,
            'teamstation-android': DEVELOP_APP
          }
        })
      )
    ).deep.equals(DEVELOP)
    // web-chromium has no phone of its own: what every phone kind agrees on.
    expect(appLinksFor(run({ surface: 'web-chromium' }))).deep.equals(DEVELOP)
    expect(
      appLinksFor(
        run({ surface: 'web-chromium', kinds: ['teamstation-android'] })
      )
    ).deep.equals(DEVELOP)
  })

  it("answers a role's build by its device's platform", function () {
    const mixed = run({
      surface: 'web-chromium',
      apps: {
        'teamstation-ios': STABLE_APP,
        'teamstation-android': DEVELOP_APP
      }
    })
    expect(appLinksFor(mixed, 'phone')).deep.equals(STABLE)
    expect(appLinksFor(mixed, 'tablet')).deep.equals(DEVELOP)
    const differ = thrown(() => appLinksFor(mixed))
    expect(differ).instanceOf(HarnessError)
    expect(differ.message).equals(
      `ctx.appLinks: the builds differ (${STABLE_APP}: ${PRODUCTION_ORIGIN}, teamstation://; ${DEVELOP_APP}: https://develop.teamstation.app, teamstation-develop://); name a role`
    )
  })

  it('says why when the run has no phone build to read', function () {
    const tv = thrown(() => appLinksFor(run(), 'tv'))
    expect(tv).instanceOf(BlockedError)
    expect(tv.message).equals(
      'ctx.appLinks: role "tv" is an Apple TV, whose app answers no app links'
    )
    const nobody = thrown(() => appLinksFor(run(), 'nobody'))
    expect(nobody).instanceOf(HarnessError)
    expect(nobody.message).equals(
      'ctx.appLinks: role "nobody" has no device on ios-app'
    )
    const watch = thrown(() => appLinksFor(run(), 'watch'))
    expect(watch).instanceOf(HarnessError)
    expect(watch.message).contains('for role "watch"')
    const none = thrown(() => appLinksFor(run({ kinds: [] })))
    expect(none).instanceOf(HarnessError)
    expect(none.message).equals(
      'platform/ios-scene/links declares no phone app kind for ios-app (apps: none), so the run installed no build whose app links ctx.appLinks could read'
    )
    const unpassed = thrown(() => appLinksFor(run({ apps: {} })))
    expect(unpassed).instanceOf(BlockedError)
    expect(unpassed.message).equals('no app id for teamstation-ios')
    const foreign = thrown(() =>
      appLinksFor(run({ apps: { 'teamstation-ios': 'app.example.ios' } }))
    )
    expect(foreign).instanceOf(BlockedError)
    expect(foreign.message).equals(
      'teamstation-ios is app.example.ios, which no TeamStation phone build in Masonfile.ts publishes, so its app links are unknown'
    )
  })
})
