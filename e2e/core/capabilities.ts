import { globToRegExp } from './glob'
import type { BrowserNeed, DeviceNeed, E2eSpec, SurfaceNeeds } from './spec'

/**
 * The words a spec declares its needs in. A device role names a class and
 * the features it must have; a browser names what its page does. The runner
 * matches them against each hub device's own capabilities, never a name.
 */
export const DEVICE_CLASSES = [
  'ios-phone',
  'ipad',
  'android-phone',
  'android-tablet',
  'apple-tv'
] as const
export type DeviceClass = (typeof DEVICE_CLASSES)[number]

/**
 * The maestro-d platform of a device class: a need's class (ios-phone, ipad,
 * apple-tv, android-…) or a goldens class (deviceClassOf's
 * `<platform>-<device|simulator>-<size>-<major>`, such as ios-device-393x852-27).
 */
export function platformOf(deviceClass: string): string | undefined {
  if (['ipad', 'apple-tv'].includes(deviceClass)) return 'ios'
  if (deviceClass.startsWith('ios-')) return 'ios'
  if (deviceClass.startsWith('android-')) return 'android'
  return undefined
}

/**
 * What a role may ask of a device. Each is set by hand in Mason's device
 * configuration, except the three Mason's listing gives. The table under
 * "Device capabilities" in e2e/runner/README.md says when a device gets each.
 */
export const FEATURES = [
  // Its camera can film for a test.
  'camera',
  // Its microphone can record for a test.
  'microphone',
  // It receives real push notifications.
  'push',
  // A real GPU draws its 3D screens.
  'gpu',
  // A hardware keyboard is connected.
  'keyboard-hardware',
  // Mason shapes the phone's own link (drop, stall, impair) and clears it:
  // from Mason's listing.
  'network-shaping',
  // Mason sets and restores the phone's OS appearance and accessibility
  // settings (dark mode, Reduce Motion, Reduce Transparency); a simulator
  // always can.
  'appearance',
  // In the bench webcam's view, with the crop that frames it, for a scenario
  // whose proof is the webcam's picture: the run is handed the stream.
  'bench-webcam',
  // Its screen is visible on the bench webcam, and nothing more: no crop, and
  // no stream is handed over.
  'webcam',
  // Its camera looks at the running stopwatch; a role asks for `camera` too.
  'stopwatch',
  // Signed in to an account that can play Apple Music. Only the sign-in is
  // known, not that the subscription is active.
  'apple-music',
  // Mason returns the picture the TV draws, video included: from Mason's
  // listing, in a field no Mason has, so no TV has it.
  'tv-picture',
  // Mason samples the memory of each of its processes: from Mason's listing.
  // Not in Mason yet (requested in mason#72), so no device has it.
  'memory-profiling'
] as const
export type Feature = (typeof FEATURES)[number]

export type Capability = DeviceClass | Feature

export const BROWSER_FEATURES = [
  'video',
  'gpu',
  // A mesh browser that lists the network log as a feature. None does: every
  // one on Mason 2.14.1 keeps the log (`observeNetwork`, mason#77), so a row
  // that only reads it does not ask for this.
  'network-log'
] as const
export type BrowserFeature = (typeof BROWSER_FEATURES)[number]

/** Needs a simulator or emulator cannot meet, so a role with one runs on a device. */
export const REAL_ONLY: readonly Feature[] = [
  'camera',
  'push',
  'gpu',
  // A simulator shares the Mac's link, so only a phone's can be shaped alone.
  'network-shaping',
  'bench-webcam',
  // A simulator is on no bench, and has no camera or Apple Music account.
  'webcam',
  'stopwatch',
  'apple-music',
  // A simulator's picture and memory are the Mac's, not a device's.
  'tv-picture',
  'memory-profiling'
]

/** The 3D screens, which only a GPU draws: a spec covering them declares `gpu`. */
export const GPU_SCREENS = [
  'src/app/scoring',
  'src/app/replay',
  'src/app/field'
] as const

/**
 * Files kept with the scoring screens that draw nothing in 3D: the drag
 * engine and the moving line of words, both shared with flat lists (a
 * draft's Team order, a search's results), and the roster's list. A spec that
 * names these files, and nothing else of the 3D screens, needs no GPU.
 */
export const FLAT_FILES: readonly string[] = [
  'src/app/scoring/RosterDrag.tsx',
  'src/app/scoring/RosterDragContext.tsx',
  'src/app/scoring/rosterGesture.ts',
  'src/app/scoring/edgeScroll.ts',
  'src/app/scoring/EditRosterList.tsx',
  'src/app/scoring/UndoTicker.tsx'
]

export function isCapability(value: string): value is Capability {
  return (
    (DEVICE_CLASSES as readonly string[]).includes(value) ||
    (FEATURES as readonly string[]).includes(value)
  )
}

/** What a role may run on: a role that does not say may not use a simulator. */
export function simulatorFor(need: DeviceNeed): 'allowed' | 'never' {
  if (need.needs.some(cap => (REAL_ONLY as readonly string[]).includes(cap))) {
    return 'never'
  }
  return need.simulator ?? 'never'
}

/**
 * A role's problems in the new vocabulary. A role written before it (no
 * `simulator`) is read through the mapping table until M4 converts it, so
 * its old words are not checked here.
 */
export function deviceNeedProblems(need: DeviceNeed): string[] {
  if (need.simulator == null) return []
  const problems: string[] = []
  if (need.simulator !== 'allowed' && need.simulator !== 'never') {
    problems.push(
      `role "${need.role}": simulator is allowed or never, not "${String(need.simulator)}"`
    )
  }
  for (const cap of need.needs) {
    if (!isCapability(cap)) {
      problems.push(`role "${need.role}": unknown capability "${cap}"`)
    }
  }
  if (
    !need.needs.some(cap => (DEVICE_CLASSES as readonly string[]).includes(cap))
  ) {
    problems.push(`role "${need.role}": names no device class`)
  }
  if (need.simulator === 'allowed') {
    for (const cap of need.needs) {
      if ((REAL_ONLY as readonly string[]).includes(cap)) {
        problems.push(
          `role "${need.role}": simulator: 'allowed' with ${cap}, which only a real device has`
        )
      }
    }
  }
  return problems
}

export function browserNeedProblems(need: BrowserNeed): string[] {
  const problems: string[] = []
  for (const feature of need.needs) {
    if (!(BROWSER_FEATURES as readonly string[]).includes(feature)) {
      problems.push(
        `browser "${need.role}": unknown browser feature "${feature}"`
      )
    }
  }
  if (need.codecs != null && !need.needs.includes('video')) {
    problems.push(`browser "${need.role}": codecs without video`)
  }
  return problems
}

/** Where a browser runs: video or a GPU on the Mac, anything else on a droplet. */
export function placement(need: BrowserNeed | undefined): 'mac' | 'droplet' {
  const needs = need?.needs ?? []
  return needs.includes('video') || needs.includes('gpu') ? 'mac' : 'droplet'
}

/** Every capability problem of a spec's surfaces. */
export function capabilityProblems(spec: Pick<E2eSpec, 'surfaces'>): string[] {
  const problems: string[] = []
  for (const [surface, needs] of Object.entries(spec.surfaces) as Array<
    [string, SurfaceNeeds | undefined]
  >) {
    for (const need of needs?.devices ?? []) {
      for (const problem of deviceNeedProblems(need)) {
        problems.push(`${surface}: ${problem}`)
      }
    }
    if (needs?.browser != null) {
      if (!surface.startsWith('web-')) {
        problems.push(`${surface}: a browser need is for a web surface`)
      }
      for (const problem of browserNeedProblems(needs.browser)) {
        problems.push(`${surface}: ${problem}`)
      }
    }
  }
  return problems
}

/** Whether a `covers` glob reaches into one of the 3D screens' folders. */
function reachesGpuScreen(glob: string): boolean {
  if (FLAT_FILES.includes(glob)) return false
  const pattern = globToRegExp(glob)
  return GPU_SCREENS.some(
    dir =>
      glob.startsWith(`${dir}/`) ||
      pattern.test(`${dir}/index.tsx`) ||
      pattern.test(`${dir}/index.ts`)
  )
}

/**
 * A spec that covers the scoring, replay or field screens and leaves `gpu`
 * off a role or its browser. `validate --strict` applies it from M4.
 */
export function gpuProblems(
  spec: Pick<E2eSpec, 'covers' | 'surfaces'>
): string[] {
  if (!spec.covers.some(reachesGpuScreen)) return []
  const problems: string[] = []
  for (const [surface, needs] of Object.entries(spec.surfaces) as Array<
    [string, SurfaceNeeds | undefined]
  >) {
    for (const need of needs?.devices ?? []) {
      if (!need.needs.includes('gpu')) {
        problems.push(
          `${surface}: role "${need.role}" covers a 3D screen without gpu`
        )
      }
    }
    // On web-safari-ios and web-chrome-android the browser is the phone's
    // own, so the role's gpu covers it.
    if (
      surface === 'web-chromium' &&
      !(needs?.browser?.needs ?? []).includes('gpu')
    ) {
      problems.push(`${surface}: the browser covers a 3D screen without gpu`)
    }
  }
  return problems
}
