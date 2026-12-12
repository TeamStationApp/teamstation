/**
 * Mason for the phone and iPad tests: one daemon per agent, one pinned
 * device, and screenshots saved where the run can find them.
 *
 * The JavaScript client is `@edge.app/mason-cli`, loaded from MASON_CLI_ROOT
 * (that package's directory); the binary it spawns the daemon from is
 * MASON_CLI_BIN. Both are required: the end-to-end runner sets them
 * (`npm run e2e -- run | exec`), and nothing falls back to `mason` on PATH.
 * The client's docs are in Mason's engine/docs/daemon/. MASON_TEAM_ID is the
 * team that signs WebDriverAgent on a physical iOS device attached to this
 * machine's own daemon.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

import { requireMasonBin, requireMasonRoot } from '../../e2e/core/settings'
import { masonChildEnv } from '../../e2e/core/masonHome'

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
    connect: (options: {
      name: string
      spawn?: boolean
      bin?: string
    }) => Promise<{
      attach: (options: Record<string, unknown>) => Promise<MaestroDevice>
    }>
  }
} {
  return createRequire(join(resolve(requireMasonRoot()), 'package.json'))(
    '@edge.app/mason-cli'
  )
}

/**
 * The team that signs WebDriverAgent on a physical iPhone or iPad attached
 * to this machine's own daemon (USB): MASON_TEAM_ID, else `appleTeamId` in
 * the app's gitignored `clientConfig` when one is named; undefined when
 * neither has one. A device on a Mason target is signed by its master, and
 * gets none.
 */
export function wdaTeamId(
  clientConfig?: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const given = env.MASON_TEAM_ID
  if (given != null && given !== '') return given
  if (clientConfig == null) return undefined
  try {
    const { appleTeamId } = JSON.parse(readFileSync(clientConfig, 'utf8')) as {
      appleTeamId?: string
    }
    return appleTeamId == null || appleTeamId === '' ? undefined : appleTeamId
  } catch {
    return undefined
  }
}

/** The attach options a local daemon's iOS device needs: its WDA team, when one is known (wdaTeamId). */
export function localSigning(
  device: string,
  clientConfig?: string,
  env: NodeJS.ProcessEnv = process.env
): { teamId?: string } {
  // A Mason target's own `<udid>@<node>` device: its master signs WebDriverAgent.
  if (device.includes('@')) return {}
  const teamId = wdaTeamId(clientConfig, env)
  return teamId == null ? {} : { teamId }
}

/** The `mason` binary: MASON_CLI_BIN, required. */
export function maestroBin(): string {
  return requireMasonBin()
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
  // The run's environment, its Mason homes checked: the daemons listed are
  // the run's, in its MASON_DAEMON_HOME.
  const ps = execFileSync(bin, ['daemon', 'ps'], {
    encoding: 'utf8',
    env: masonChildEnv()
  })
  console.log(`mason daemon ps:\n${ps.trim()}`)

  const { Mason } = maestroClient()
  const connection = await Mason.connect({ name: daemon, bin })
  // A physical iPad or iPhone is attached by its hardware UDID (00008132-…),
  // not the CoreDevice identifier `devicectl list devices` prints, and signs
  // WebDriverAgent with the team MASON_TEAM_ID names.
  const handle = await connection.attach({
    device,
    appId,
    ...localSigning(device)
  })

  const artifactDir =
    options.artifactDir ??
    process.env.E2E_ARTIFACT_DIR ??
    join(
      '/tmp',
      'maestroD',
      daemon,
      new Date().toISOString().replace(/[:.]/g, '-')
    )
  mkdirSync(artifactDir, { recursive: true })
  let serial = 0
  const shot = async (name: string): Promise<string> => {
    const path = join(
      artifactDir,
      `${String(++serial).padStart(2, '0')}-${name}.png`
    )
    writeFileSync(path, await handle.screenshot())
    console.log(`screenshot ${path}`)
    return path
  }
  return Object.assign(handle, { shot, artifactDir })
}
