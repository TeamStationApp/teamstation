import type { Emulation } from './browserCdp'
import type { PermissionBrowser } from './browserPermission'
import { browserClassOf } from './goldens'
import type { MaestroDevice } from './maestro'
import { masonCommand, masonGap } from './masonGap'
import { BlockedError } from './result'

/**
 * The runner's browsers for one row, leased from the Mason mesh
 * (`e2e/runner/meshBrowsers.mjs` browserPool): `lease()` answers the next
 * one, the first being the browser the runner leased before the scenario.
 */
export interface MasonBrowsers {
  features: string[]
  lease: () => Promise<LeasedBrowser>
}

/** One leased mesh browser: its qualified id, its Chrome version, and its lease's release. */
export interface LeasedBrowser {
  id: string
  version: string
  /** The features the leased browser itself carries, not only those its need asked for. */
  features?: string[]
  release: () => Promise<void>
}

/** Whether the runner's `live.browser` is the mesh's pool rather than a local daemon's client. */
export function isMasonBrowsers(value: unknown): value is MasonBrowsers {
  return (
    value != null &&
    typeof (value as Partial<MasonBrowsers>).lease === 'function' &&
    Array.isArray((value as Partial<MasonBrowsers>).features)
  )
}

/** The Blocked reason's prefix for a spec a Mason browser cannot serve yet (runner/meshBrowsers.mjs BROWSER_GAP). */
export const BROWSER_GAP = 'runner:needs-mason-browser'

/**
 * The Mason gap behind each emulation a Mason browser cannot yet apply,
 * by the key the spec passes: each was CDP's through puppeteer. `timeZone`
 * is not here: a mesh browser is set to it after the attach through
 * Mason's `setDeviceEmulation` (`emulateZone`), then checked (`zoneOf`,
 * `zoneGap`).
 */
const EMULATION_GAPS: Partial<Record<keyof Emulation, [string, string]>> = {
  clock: ['browser-init-script', 'mason#80: no script runs before a page'],
  beforeLoad: ['browser-init-script', 'mason#80: no script runs before a page'],
  reducedMotion: ['browser-emulation', 'mason#79: no reduced-motion emulation'],
  touch: ['browser-emulation', 'mason#79: no touch emulation'],
  observeNetwork: [
    'browser-network-log',
    "mason#77: no log of the page's requests and responses"
  ],
  widest: ['browser-resize', 'mason#68: a resize does not reach the page']
}

/** The Blocked reason for the first emulation a Mason browser cannot apply, or undefined when it can apply them all (`h264`: a mesh browser is Chrome, which plays it). */
export function emulationGap(emulation: Emulation): string | undefined {
  for (const [key, gap] of Object.entries(EMULATION_GAPS)) {
    const value = emulation[key as keyof Emulation]
    if (value == null || value === false || gap == null) continue
    return masonGap(gap[0], `${gap[1]} (ctx.browser ${key})`)
  }
  return undefined
}

/** The Blocked reason for a spec that reads the puppeteer page of a Mason browser. */
export function pageGap(specId: string): string {
  return `${BROWSER_GAP}: ${specId} reads the puppeteer page, and a Mason browser has none: the spec waits for its port onto Mason steps`
}

/** The page's drawn size, read in the browser; undefined from a device that runs no script. */
export async function viewportOf(
  m: any
): Promise<{ width: number; height: number } | undefined> {
  if (typeof m?.evalBrowserScript !== 'function') return undefined
  const result = (await m.evalBrowserScript({
    script: 'return JSON.stringify([innerWidth, innerHeight])'
  })) as { data?: unknown }
  if (typeof result?.data !== 'string') return undefined
  const [width, height] = JSON.parse(result.data) as [number, number]
  return { width, height }
}

/** The page's own time zone, read in the browser; undefined from a device that runs no script or answers no zone. */
export async function zoneOf(m: any): Promise<string | undefined> {
  if (typeof m?.evalBrowserScript !== 'function') return undefined
  const result = (await m.evalBrowserScript({
    script: 'return Intl.DateTimeFormat().resolvedOptions().timeZone'
  })) as { data?: unknown }
  return typeof result?.data === 'string' && result.data !== ''
    ? result.data
    : undefined
}

/** The zone's canonical IANA name as Node's ICU knows it (US/Pacific is America/Los_Angeles); a name it does not know is left as it is. */
function canonicalZone(zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone
    }).resolvedOptions().timeZone
  } catch {
    return zone
  }
}

/** Whether a browser that runs in `runs` serves the zone asked, by any of its IANA names (Chromium answers Asia/Calcutta for Asia/Kolkata). */
export function servesZone(asked: string, runs: string | undefined): boolean {
  return runs != null && canonicalZone(asked) === canonicalZone(runs)
}

/** The Blocked reason for a Mason browser that still runs in another zone than the spec asked after Mason's `setDeviceEmulation` set it. */
export function zoneGap(asked: string, runs: string | undefined): string {
  return masonGap(
    'browser-emulation',
    `setDeviceEmulation did not set the time zone (ctx.browser timeZone: asked ${asked}, the browser runs in ${runs ?? 'an unread zone'})`
  )
}

/** Mason's step that emulates a time zone, among other settings. */
const EMULATION_COMMAND = 'setDeviceEmulation'

/**
 * Sets the page's time zone through Mason's `setDeviceEmulation` (Mason
 * 2.13, mason#79), held for the rest of the session. A client older than
 * the command has no method for it but passes it on by name (`command`),
 * and the daemon judges it: a daemon or device without it is a
 * `browser-emulation` Blocked, any other error passes through.
 */
export async function emulateZone(
  m: MaestroDevice,
  zone: string
): Promise<void> {
  await masonCommand(
    'browser-emulation',
    { commands: [EMULATION_COMMAND] },
    async () =>
      typeof m[EMULATION_COMMAND] === 'function'
        ? await m[EMULATION_COMMAND]({ timezone: zone })
        : await m.command(EMULATION_COMMAND, { timezone: zone })
  )
}

/** The Blocked reason for a resize of a Mason browser's page. */
export const RESIZE_GAP = masonGap(
  'browser-resize',
  'mason#68: a resize does not reach the page of a Mason browser'
)

/**
 * Sets a permission through Mason's steps, as `ctx.browserPermission` asks:
 * `granted` grants it to the origin; `prompt` resets the browser's
 * permissions, Mason's only reset, which clears them all, and grants back
 * every other permission this browser was granted. Mason has no step that
 * denies one.
 */
export function masonPermissionBrowser(m: MaestroDevice): PermissionBrowser {
  // What this browser was granted, origin by origin: a reset clears it all.
  const granted = new Map<string, Set<string>>()
  return {
    setPermission: async (origin, ...permissions) => {
      for (const { permission, state } of permissions) {
        const name = permission.name
        if (state === 'granted') {
          await m.grantPermissions({ permissions: [name], origin })
          granted.set(origin, (granted.get(origin) ?? new Set()).add(name))
          continue
        }
        if (state !== 'prompt') throw denyGap(name)
        granted.get(origin)?.delete(name)
        // resetPermissions takes no value: the client refuses one.
        await m.resetPermissions()
        for (const [grantedOrigin, names] of granted)
          if (names.size > 0)
            await m.grantPermissions({
              permissions: [...names],
              origin: grantedOrigin
            })
      }
    }
  }
}

function denyGap(name: string): BlockedError {
  return new BlockedError(
    masonGap(
      'browser-permission-deny',
      `Mason grants and resets a browser permission, and has no step that denies ${name}`
    )
  )
}

/** A Mason browser's golden class: its window and Chrome's major, marked as the mesh's, and `-gpu` for a browser that renders with a GPU. */
export function meshBrowserClass(
  version: string,
  size: { width: number; height: number },
  features: readonly string[] = []
): string {
  // A GPU browser renders apart from a software one: its goldens are its own, whichever need leased it.
  const base = browserClassOf(version, size, 'mesh')
  return features.includes('gpu') ? `${base}-gpu` : base
}
