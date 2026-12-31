import {
  appIdOf,
  DEVELOP_APP,
  PHONE_DEVELOP_SCHEME,
  seatEnvironment
} from '../../Masonfile'
import { platformOf } from './capabilities'
import { BlockedError, HarnessError } from './result'
import type { AppLinks, Surface } from './spec'

/**
 * The scheme every TeamStation phone build claims: `CFBundleURLSchemes` in
 * `ios/TeamStation/Info.plist`, the VIEW filter in `AndroidManifest.xml`.
 */
export const PHONE_SCHEME = 'teamstation'

/**
 * A run Mason makes each phone app id from (`appIdOf`): master's
 * production build is the stable app; every other branch, and any build
 * aimed at a seat, is the develop app.
 */
const BUILDS = [
  { branch: 'master', seat: 'production' },
  { branch: 'develop', seat: 'production' }
]

/**
 * The secret reader `appLinksOf` hands `seatEnvironment`: the builds here
 * name production, a numbered seat or a site host, none of which reads a
 * Mason secret, so asking for one is a bug and throws with its name.
 */
export function noMasonSecret(name: string): never {
  throw new Error(`no Mason secret ${name} outside a Mason stage`)
}

/**
 * The links the phone build Mason publishes as `appId` answers, read from
 * the build's own config (`Masonfile.ts`): the https origin is the
 * `TS_APP_ORIGIN` its archive is built with (the iOS associated domain
 * `applinks:<host>` and the Android App Links host), which every develop
 * build with the default `linkHost` shares whichever seat it talks to; the
 * schemes are the stable scheme, and for the develop app the test-control
 * scheme `applyDevelopIdentity` adds. Undefined for an app id no phone build
 * has. A `linkHost=seat` build is not supported: it has the develop app's id
 * but claims its seat's host, so the origin given here opens in the browser.
 */
export function appLinksOf(appId: string): AppLinks | undefined {
  const build = BUILDS.find(run => appIdOf(run) === appId)
  if (build == null) return undefined
  const { TS_APP_ORIGIN } = seatEnvironment({
    run: { branch: build.branch, commit: '', params: { seat: build.seat } },
    secret: noMasonSecret
  })
  const schemes =
    appId === DEVELOP_APP
      ? [PHONE_SCHEME, PHONE_DEVELOP_SCHEME]
      : [PHONE_SCHEME]
  return {
    appId,
    origin: new URL(TS_APP_ORIGIN).origin,
    scheme: `${schemes[schemes.length - 1]}://`,
    schemes
  }
}

/** The phone platform a surface's app runs on, if it has one (`harness.ts` appsFor's too). */
export function platformOfSurface(surface: Surface): string | undefined {
  if (surface === 'ios-app' || surface === 'web-safari-ios') return 'ios'
  if (surface === 'android-app' || surface === 'web-chrome-android')
    return 'android'
  return undefined
}

/** What `ctx.appLinks` reads of the run. */
export interface AppLinkRun {
  specId: string
  surface: Surface
  /** The app kinds the spec declares. */
  kinds: string[]
  /** App kind → the app id the caller passed. */
  apps: Record<string, string>
  /** Role → the device class the runner leased. */
  devices: Record<string, { deviceClass: string }>
}

/**
 * `ctx.appLinks(role?)`: the links of the phone build the run installed.
 * With `role`, that role's device's build (its platform's app kind);
 * without, the surface's (`ios-app` and `web-safari-ios` the iOS kind,
 * `android-app` and `web-chrome-android` the Android one), or on
 * `web-chromium` the one answer every phone kind the spec declares gives.
 */
export function appLinksFor(run: AppLinkRun, role?: string): AppLinks {
  const phoneKinds = (platform: string): string[] =>
    run.kinds.filter(kind => kind.endsWith(`-${platform}`))
  let kinds: string[]
  if (role != null) {
    const device = run.devices[role]
    if (device == null) {
      throw new HarnessError(
        `ctx.appLinks: role "${role}" has no device on ${run.surface}`
      )
    }
    if (device.deviceClass === 'apple-tv') {
      throw new BlockedError(
        `ctx.appLinks: role "${role}" is an Apple TV, whose app answers no app links`
      )
    }
    const platform = platformOf(device.deviceClass)
    kinds = platform == null ? [] : phoneKinds(platform)
  } else {
    const platform = platformOfSurface(run.surface)
    kinds =
      platform == null
        ? [...phoneKinds('ios'), ...phoneKinds('android')]
        : phoneKinds(platform)
  }
  if (kinds.length === 0) {
    throw new HarnessError(
      `${run.specId} declares no phone app kind ${role == null ? `for ${run.surface}` : `for role "${role}"`} (apps: ${run.kinds.length === 0 ? 'none' : run.kinds.join(', ')}), so the run installed no build whose app links ctx.appLinks could read`
    )
  }
  const answers = kinds.map(kind => {
    const appId = run.apps[kind]
    if (appId == null) throw new BlockedError(`no app id for ${kind}`)
    const links = appLinksOf(appId)
    if (links == null) {
      throw new BlockedError(
        `${kind} is ${appId}, which no TeamStation phone build in Masonfile.ts publishes, so its app links are unknown`
      )
    }
    return links
  })
  const [first] = answers
  const differ = answers.some(
    links => links.origin !== first.origin || links.scheme !== first.scheme
  )
  if (differ) {
    throw new HarnessError(
      `ctx.appLinks: the builds differ (${answers.map(links => `${links.appId}: ${links.origin}, ${links.scheme}`).join('; ')}); name a role`
    )
  }
  return first
}
