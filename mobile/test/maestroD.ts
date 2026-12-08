/**
 * Mason for the phone and iPad tests: one daemon per agent, one pinned
 * device, and screenshots saved where the run can find them.
 *
 * The JavaScript client is `@edge.app/mason-cli`, loaded from MASON_CLI_ROOT
 * (that package's directory); the binary it spawns the daemon from is
 * MASON_CLI_BIN. Both are required: the devops runner sets them
 * (`npm run e2e -- run | exec`), and nothing falls back to `mason` on PATH.
 * The client's docs are in Mason's engine/docs/daemon/.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

/** The part of Mason's device handle these tests use. */
export interface MaestroDevice {
  launchApp: (value?: unknown) => Promise<unknown>
  stopApp: (value?: unknown) => Promise<unknown>
  openLink: (value: unknown) => Promise<unknown>
  tapOn: (value: unknown) => Promise<unknown>
  inputText: (value: unknown) => Promise<unknown>
  eraseText: (value?: unknown) => Promise<unknown>
  hideKeyboard: () => Promise<unknown>
  back: () => Promise<unknown>
  assertVisible: (value: unknown) => Promise<unknown>
  assertNotVisible: (value: unknown) => Promise<unknown>
  extendedWaitUntil: (value: unknown) => Promise<unknown>
  scrollUntilVisible: (value: unknown) => Promise<unknown>
  scroll: (value?: unknown) => Promise<unknown>
  dismissAlert: () => Promise<unknown>
  swipe: (value: unknown) => Promise<unknown>
  pressKey: (value: unknown) => Promise<unknown>
  setOrientation: (value: unknown) => Promise<unknown>
  copyTextFrom: (value: unknown) => Promise<{ data?: unknown }>
  screenshot: () => Promise<Buffer>
  hierarchy: () => Promise<HierarchyNode>
  detach: () => Promise<unknown>
}

export interface HierarchyNode {
  type?: string
  id?: string
  text?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: HierarchyNode[]
}

export interface AttachedDevice extends MaestroDevice {
  /** Saves a PNG of the screen as `<artifactDir>/<nn>-<name>.png`. */
  shot: (name: string) => Promise<string>
  artifactDir: string
}

/** The Mason client package, `@edge.app/mason-cli`, from MASON_CLI_ROOT. */
export function maestroClient(): {
  Mason: {
    connect: (options: { name: string; spawn?: boolean; bin?: string }) => Promise<{
      attach: (options: Record<string, unknown>) => Promise<MaestroDevice>
    }>
  }
} {
  const root = process.env.MASON_CLI_ROOT
  if (root == null || root === '') throw new Error('MASON_CLI_ROOT is not set: run under the devops runner (npm run e2e -- run | exec)')
  return createRequire(join(resolve(root), 'package.json'))('@edge.app/mason-cli')
}

/** The `mason` binary: MASON_CLI_BIN, required. */
export function maestroBin(): string {
  const bin = process.env.MASON_CLI_BIN
  if (bin == null || bin === '') throw new Error('MASON_CLI_BIN is not set: run under the devops runner (npm run e2e -- run | exec)')
  return bin
}

/** Every node of a hierarchy, depth first. */
export function flatten(node: HierarchyNode): HierarchyNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/**
 * Attaches `device` to the daemon `daemon`, after listing every daemon so a
 * device another agent holds is visible in the log before the attach fails.
 */
export async function attach(options: {
  daemon: string
  device: string | undefined
  appId: string
  artifactDir?: string
}): Promise<AttachedDevice> {
  const { daemon, device, appId } = options
  if (device == null || device === '') {
    throw new Error(
      'No device: pin one (ANDROID_SERIAL or DIRECTOR_DEVICE_UDID). ' +
        'These tests never pick a device for themselves.'
    )
  }
  const bin = maestroBin()
  const ps = execFileSync(bin, ['daemon', 'ps'], { encoding: 'utf8' })
  console.log(`mason daemon ps:\n${ps.trim()}`)

  const { Mason } = maestroClient()
  const connection = await Mason.connect({ name: daemon, bin })
  // A physical iPad or iPhone is attached by its hardware UDID (00008132-…),
  // not the CoreDevice identifier `devicectl list devices` prints.
  const handle = await connection.attach({ device, appId })

  const artifactDir =
    options.artifactDir ??
    process.env.E2E_ARTIFACT_DIR ??
    join('/tmp', 'maestroD', daemon, new Date().toISOString().replace(/[:.]/g, '-'))
  mkdirSync(artifactDir, { recursive: true })
  let serial = 0
  const shot = async (name: string): Promise<string> => {
    const path = join(artifactDir, `${String(++serial).padStart(2, '0')}-${name}.png`)
    writeFileSync(path, await handle.screenshot())
    console.log(`screenshot ${path}`)
    return path
  }
  return Object.assign(handle, { shot, artifactDir })
}
