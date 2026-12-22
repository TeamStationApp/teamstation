import type { Emulation } from './browserCdp'
import type { PermissionBrowser } from './browserPermission'
import { browserClassOf } from './goldens'
import type { MaestroDevice } from './maestro'
import { masonGap } from './masonGap'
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
 * by the key the spec passes: each was CDP's through puppeteer.
 */
const EMULATION_GAPS: Partial<Record<keyof Emulation, [string, string]>> = {
  clock: ['browser-init-script', 'mason#80: no script runs before a page'],
  beforeLoad: ['browser-init-script', 'mason#80: no script runs before a page'],
  timeZone: ['browser-emulation', 'mason#79: no time zone emulation'],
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
