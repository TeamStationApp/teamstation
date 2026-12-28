import { ROOT } from '../../core/manifest'
import { runEnv } from '../../core/runScope'
import {
  type BrowserNeed,
  defineHarness,
  type DeviceNeed,
  type Disabled,
  type HarnessSpec
} from '../../core/spec'
import { runTargeted, type TargetedOutcome, type WatcherRole } from './targeted'
import type { TargetedScenario } from './targetedScenarios'

type DeviceWatcher = Exclude<WatcherRole, 'chrome'>

/** What each watcher role needs of its device, as the suite's device catalogue names it. */
const NEEDS: Record<DeviceWatcher, string[]> = {
  iphone: ['ios-phone'],
  safari: ['ios-phone'],
  android: ['android-phone'],
  ipad: ['ipad'],
  // Every look at the TV reads its picture beside its hierarchy (`surfaces/tv.ts` `probe`).
  tv: ['apple-tv', 'tv-picture']
}

/** The watchers whose app's memory Mason samples, when a scenario samples memory. */
const SAMPLED: DeviceWatcher[] = ['iphone', 'android', 'ipad', 'tv']

/** The app kind each watcher's device runs; Safari and Chrome need none. */
const APPS: Partial<Record<DeviceWatcher, string>> = {
  iphone: 'teamstation-ios',
  ipad: 'teamstation-ios',
  android: 'teamstation-android',
  tv: 'teamstation-tvos'
}

/** The kinds in the order every streaming spec lists them. */
const APP_ORDER = ['teamstation-ios', 'teamstation-android', 'teamstation-tvos']

/**
 * The browser every streaming row opens: Chrome plays the game's live
 * cameras (the owner in owner-panel included). `video` leases one that
 * decodes them.
 */
export const STREAMING_BROWSER: BrowserNeed = {
  role: 'browser',
  needs: ['video']
}

/** The browser of a row that samples Chrome's memory, read over a DevTools forward to it. */
export const MEMORY_BROWSER: BrowserNeed = {
  ...STREAMING_BROWSER,
  needs: [...STREAMING_BROWSER.needs, 'devtools']
}

/** Every watcher a targeted scenario can have. */
const ROLES: WatcherRole[] = [
  'iphone',
  'android',
  'ipad',
  'chrome',
  'tv',
  'safari'
]

/**
 * `TARGETED_WATCHERS` in the environment: a comma list of the watchers a
 * targeted run keeps, of the scenario's own, for a bench missing one (no
 * spare iPad), or none to keep them all. It applies to every scenario, so a
 * watcher a scenario does not have is left out of it, not refused.
 */
export function targetedWatchers(
  watchers: WatcherRole[],
  env: Record<string, string | undefined> = runEnv()
): WatcherRole[] {
  const asked = env.TARGETED_WATCHERS?.split(',')
    .map(role => role.trim())
    .filter(role => role !== '')
  if (asked == null || asked.length === 0) return watchers
  for (const role of asked) {
    if (!ROLES.includes(role as WatcherRole)) {
      throw new Error(
        `TARGETED_WATCHERS: no watcher "${role}" (there are ${ROLES.join(', ')})`
      )
    }
  }
  return watchers.filter(role => asked.includes(role))
}

/**
 * The device roles for a scenario's watchers: one per watcher but Chrome,
 * never a simulator, with `memory-profiling` on each sampled app when the
 * scenario samples memory.
 */
export function watcherRoles(
  watchers: WatcherRole[],
  options: { memory?: boolean } = {}
): DeviceNeed[] {
  return watchers
    .filter((role): role is DeviceWatcher => role !== 'chrome')
    .map(role => ({
      role,
      needs: [
        ...NEEDS[role],
        ...(options.memory === true && SAMPLED.includes(role)
          ? ['memory-profiling']
          : [])
      ],
      simulator: 'never' as const
    }))
}

/** The app kinds the watchers' devices run, each once. */
export function watcherApps(watchers: WatcherRole[]): string[] {
  const kinds = new Set(watchers.map(role => APPS[role as DeviceWatcher]))
  return APP_ORDER.filter(kind => kinds.has(kind))
}

/**
 * A targeted streaming scenario as the suite runs it: one `web-chromium`
 * surface (Chrome is the browser it opens, on the Mac), with a device role
 * for each other watcher, on a pool stack with the publisher and its
 * synthetic cameras.
 */
export function defineTargeted(options: {
  /** The id's middle part: `targeted`, or `basic` for the basic soak. */
  group?: string
  behaviour: string
  scenario: string
  title: string
  minutes: number
  covers: string[]
  steps: TargetedScenario
  /** Features every device role needs for this scenario (`E2eSpec.scenarioNeeds`). */
  scenarioNeeds?: string[]
  /** The known app bug this scenario is switched off for (`E2eSpec.disabled`); delete it to run the scenario again. */
  disabled?: Disabled
  /** The scenario's pass criterion, stated in its own file. */
  judge: (outcome: TargetedOutcome) => void
}): HarnessSpec {
  const setup = {
    ...options.steps.setup,
    watchers: targetedWatchers(options.steps.setup.watchers)
  }
  return defineHarness({
    id: `streaming/${options.group ?? 'targeted'}/${options.behaviour}`,
    title: options.title,
    kind: 'e2e',
    covers: options.covers,
    stack: 'isolated',
    fixtures: [],
    exclusive: true,
    surfaces: {
      'web-chromium': {
        devices: watcherRoles(setup.watchers, { memory: setup.memory }),
        browser:
          setup.memory === true && setup.watchers.includes('chrome')
            ? MEMORY_BROWSER
            : STREAMING_BROWSER
      }
    },
    services: ['stream-publisher'],
    apps: watcherApps(setup.watchers),
    secrets: [],
    costUsd: 0,
    minutes: options.minutes,
    guards: [],
    faults: [],
    manual: false,
    ...(options.scenarioNeeds == null
      ? {}
      : { scenarioNeeds: { [options.scenario]: options.scenarioNeeds } }),
    ...(options.disabled == null
      ? {}
      : { disabled: { [options.scenario]: options.disabled } }),
    scenarios: {
      [options.scenario]: async ctx => {
        options.judge(await runTargeted(ctx, ROOT, setup, options.steps.run))
      }
    }
  })
}
