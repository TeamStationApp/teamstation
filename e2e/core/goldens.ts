import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Golden images: PNGs pinned from the published repository by hash. The
 * end-to-end runner fetches them from the testing Space into a run's goldens
 * directory and accepts new ones (`npm run e2e -- goldens …`); a run here
 * compares against that directory (`compareGoldenInDir`).
 */
export interface GoldenEntry {
  sha256: string
  size: number
  masks: unknown[]
}

export interface GoldenManifest {
  goldens: Record<string, GoldenEntry>
}

export function goldenKey(
  scenario: string,
  checkpoint: string,
  surface: string,
  deviceClass: string
): string {
  return `${scenario}/${checkpoint}/${surface}@${deviceClass}`
}

/**
 * A class of device, never a device: nothing here can name a person's phone, because
 * the key is published.
 */
export function deviceClassOf(info: {
  platform: string
  isSimulator?: boolean
  osVersion?: string
  screenWidth?: number
  screenHeight?: number
}): string {
  const kind = info.isSimulator === true ? 'simulator' : 'device'
  const major = (info.osVersion ?? 'unknown').split('.')[0]
  const size = `${info.screenWidth ?? 0}x${info.screenHeight ?? 0}`
  return `${info.platform}-${kind}-${size}-${major}`
}

/**
 * Chromium's class is its window and its major version, as an OS's would be.
 * A browser the runner placed on the Mac renders with a GPU, so its class
 * carries `-mac` and its goldens stay apart from the droplets' at the same
 * major; a browser leased from the Mason mesh carries `-mesh`, its goldens
 * apart from both; a droplet's class, or one with no placement, has no
 * marker.
 */
export function browserClassOf(
  version: string,
  size: { width: number; height: number },
  placement?: 'mac' | 'droplet' | 'mesh'
): string {
  const major = /\/(\d+)\./.exec(version)?.[1] ?? 'unknown'
  const marker =
    placement === 'mac' ? '-mac' : placement === 'mesh' ? '-mesh' : ''
  return `chromium-${size.width}x${size.height}-${major}${marker}`
}

/**
 * A golden key of a Chromium class, as `browserClassOf` and a Mason browser's
 * `-mesh-gpu` write it: what comes before the major, the major, the marker.
 */
const CHROMIUM_KEY = /^(.*@chromium-\d+x\d+-)(\d+)(|-mac|-mesh|-mesh-gpu)$/

/** A golden recorded on an older Chrome than the one a screen was taken on. */
export interface OlderGolden {
  key: string
  major: number
}

/**
 * The golden in `goldensDir` of the nearest older Chrome major for the same
 * scenario, checkpoint, surface, window size and marker as `key`, or
 * undefined: when there is none, and for any class that is not Chromium's
 * with a major it could read.
 */
export function olderChromiumGolden(
  goldensDir: string,
  key: string
): OlderGolden | undefined {
  const wanted = CHROMIUM_KEY.exec(key)
  if (wanted == null) return undefined
  const folder = dirname(key)
  const dir = join(goldensDir, folder)
  if (!existsSync(dir)) return undefined
  let nearest: OlderGolden | undefined
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.png')) continue
    const candidate = `${folder}/${name.slice(0, -'.png'.length)}`
    const found = CHROMIUM_KEY.exec(candidate)
    if (found?.[1] !== wanted[1] || found[3] !== wanted[3]) continue
    const major = Number(found[2])
    if (major >= Number(wanted[2])) continue
    if (nearest == null || major > nearest.major)
      nearest = { key: candidate, major }
  }
  return nearest
}

export function manifestPath(root: string): string {
  return join(root, 'e2e', 'goldens', 'manifest.json')
}

export function readGoldenManifest(root: string): GoldenManifest {
  const path = manifestPath(root)
  if (!existsSync(path)) return { goldens: {} }
  return JSON.parse(readFileSync(path, 'utf8')) as GoldenManifest
}

export function writeGoldenManifest(
  root: string,
  manifest: GoldenManifest
): void {
  const path = manifestPath(root)
  mkdirSync(dirname(path), { recursive: true })
  const goldens = Object.fromEntries(
    Object.entries(manifest.goldens).sort(([a], [b]) => (a < b ? -1 : 1))
  )
  writeFileSync(path, JSON.stringify({ goldens }, null, 2) + '\n')
}

export function goldenPath(sha256: string): string {
  return `${sha256.slice(0, 2)}/${sha256}.png`
}

/**
 * The suite's declaration, `e2e/goldens.json`: the folder its pins and its
 * goldens on the testing Space sit under, and each stage's lookup chain.
 */
export interface GoldenSuite {
  directory: string
  parents: Record<string, string[]>
}

export function goldenSuitePath(root: string): string {
  return join(root, 'e2e', 'goldens.json')
}

/** Reads `e2e/goldens.json`, naming what is wrong with one that is malformed. */
export function readGoldenSuite(root: string): GoldenSuite {
  const path = goldenSuitePath(root)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`e2e/goldens.json is not JSON: ${String(error)}`)
  }
  const suite = parsed as Partial<GoldenSuite> | null
  if (
    typeof suite?.directory !== 'string' ||
    !/^[a-z0-9][a-z0-9-]*$/.test(suite.directory)
  ) {
    throw new Error('e2e/goldens.json: directory is a plain folder name')
  }
  const parents = suite.parents as unknown
  if (
    parents == null ||
    typeof parents !== 'object' ||
    Array.isArray(parents) ||
    !Object.values(parents).every(
      chain =>
        Array.isArray(chain) && chain.every(stage => typeof stage === 'string')
    )
  ) {
    throw new Error(
      'e2e/goldens.json: parents maps each stage to a list of stages'
    )
  }
  return {
    directory: suite.directory,
    parents: parents as Record<string, string[]>
  }
}

/** A golden's committed pin, holding its image's SHA-256. */
export function goldenPinPath(suiteDir: string, key: string): string {
  return join('e2e', 'goldens', suiteDir, `${key}.sha256`)
}
