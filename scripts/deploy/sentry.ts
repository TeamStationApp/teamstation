import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { asObject, asOptional, asString } from 'cleaners'

import {
  isMasterBranch,
  PRODUCTION_ORIGIN,
  serverLogDsn
} from '../../Masonfile'
import { privateJson, type Settings } from './config'
import type { Processes } from './process'

/**
 * Crash-report symbols for a build: the iOS and macOS dSYMs, the JavaScript
 * bundle with its Hermes source map, and an Android app's unstripped native
 * libraries, uploaded to Sentry for the release the build reports as, so a
 * stack names the function rather than an address or a minified line.
 *
 * An app opts in with a `sentry` block in the private deployment settings;
 * without one, nothing here runs and the build is exactly what it was.
 */

export type SentrySettings = NonNullable<Settings['apps'][string]['sentry']>

const asSentryToken = asObject({
  schemaVersion: (value: unknown): 1 => {
    if (value !== 1) throw new Error('Unsupported Sentry token file')
    return 1
  },
  origin: asString,
  token: asString,
  name: asOptional(asString)
})

/**
 * The release name a build's symbols are uploaded under. One formatter, shared
 * with the app and the server, so an event and its symbols always agree.
 */
export { sentryRelease } from '../../src/common/sentry/release'

/** The project number a DSN names (its path), 101 when it names none. */
export function dsnProject(dsn: string): number {
  const project = Number(new URL(dsn).pathname.slice(1))
  return Number.isInteger(project) && project > 0 ? project : 101
}

/**
 * What reaches the build: the DSN the bundle reports to, and nothing secret.
 * Master's build keeps the configured DSN. Every other branch's reports to
 * its app's own server (`serverLogDsn`, with the configured project), so a
 * branch build's logs never land among production's: a branch with no server
 * of its own, or whose settings still name production's, reports nothing.
 * The seat a build talks to is not part of a build context, so the branch
 * alone decides.
 */
export function sentryBuildEnvironment(
  sentry: SentrySettings | undefined,
  branch?: string,
  apiOrigin?: string
): NodeJS.ProcessEnv {
  if (sentry == null || !buildReports(branch, apiOrigin)) return {}
  if (isMasterBranch(branch)) return { TS_SENTRY_DSN: sentry.dsn }
  return {
    TS_SENTRY_DSN: serverLogDsn(apiOrigin ?? '', dsnProject(sentry.dsn))
  }
}

/**
 * The DSN an Android build sends its crashes to: the configured project, where
 * its R8 mapping is uploaded, on master and on any branch with a server of its
 * own (as Mason's builds do). A build `sentryBuildEnvironment` keeps silent
 * gets none, so a branch built against production's server never reports
 * crashes or JavaScript errors into production's project.
 */
export function sentryCrashDsn(
  sentry: SentrySettings | undefined,
  branch?: string,
  apiOrigin?: string
): string | undefined {
  return sentry != null && buildReports(branch, apiOrigin)
    ? sentry.dsn
    : undefined
}

/** Whether a build reports at all: master, or a branch with its own server. */
function buildReports(branch?: string, apiOrigin?: string): boolean {
  return (
    isMasterBranch(branch) ||
    (apiOrigin != null && new URL(apiOrigin).origin !== PRODUCTION_ORIGIN)
  )
}

/** sentry-cli's own variables, the token among them, so none is on a command line. */
export function sentryCliEnvironment(
  sentry: SentrySettings
): NodeJS.ProcessEnv {
  const credential = privateJson(sentry.tokenFile, asSentryToken)
  if (credential.origin !== sentry.origin)
    throw new Error('Sentry token file is for another server')
  return {
    SENTRY_URL: sentry.origin,
    SENTRY_ORG: sentry.org,
    SENTRY_PROJECT: sentry.project,
    SENTRY_AUTH_TOKEN: credential.token
  }
}

export interface SentryUploader {
  /** iOS or macOS debug symbols, from an archive's `dSYMs` or a build's products. */
  dsyms: (directory: string) => Promise<void>
  /**
   * A JavaScript bundle and its source map, under the name the app reports
   * frames by; the map's sources are named from `root`, the app's checkout.
   */
  bundle: (
    bundle: string,
    map: string,
    name: string,
    release: { release: string; dist?: string },
    root: string
  ) => Promise<void>
  /** An Android build's native libraries with their symbols. */
  nativeLibraries: (directory: string) => Promise<void>
  /** An Android release build's R8 mapping, under the ProGuard UUID it packed. */
  proguard: (uuid: string, mapping: string) => Promise<void>
}

export function sentryUploader(
  sentryCli: string,
  env: NodeJS.ProcessEnv,
  processes: Processes,
  cwd: string
): SentryUploader {
  async function run(step: string, args: string[], at = cwd): Promise<void> {
    try {
      await processes.run({
        file: sentryCli,
        args,
        cwd: at,
        env,
        capture: false
      })
    } catch {
      throw new Error(`Sentry upload failed: ${step}`)
    }
  }
  return {
    dsyms: async directory => {
      if (!existsSync(directory))
        throw new Error('Sentry upload failed: no dSYMs')
      await run('dSYMs', [
        'debug-files',
        'upload',
        '--include-sources',
        directory
      ])
    },
    bundle: async (bundle, map, name, release, root) => {
      if (!existsSync(bundle) || !existsSync(map))
        throw new Error('Sentry upload failed: no bundle or source map')
      // The app reports frames as `app:///<name>`; the files are uploaded under
      // that name from a directory of their own, whatever the build called them.
      const staging = mkdtempSync(path.join(os.tmpdir(), 'sentry-bundle-'))
      try {
        copyFileSync(bundle, path.join(staging, name))
        writeFileSync(
          path.join(staging, `${name}.map`),
          relativeSources(readFileSync(map, 'utf8'), root)
        )
        await run(
          'source map',
          [
            'sourcemaps',
            'upload',
            '--release',
            release.release,
            ...(release.dist == null ? [] : ['--dist', release.dist]),
            '--url-prefix',
            'app:///',
            '.'
          ],
          staging
        )
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
    },
    nativeLibraries: async directory => {
      if (!existsSync(directory))
        throw new Error('Sentry upload failed: no native libraries')
      await run('native libraries', ['debug-files', 'upload', directory])
    },
    // The same upload as Mason's `androidMapping` (Masonfile.ts), which only
    // warns when it fails; a hand-run deploy throws so its operator retries.
    proguard: async (uuid, mapping) => {
      if (!existsSync(mapping) || statSync(mapping).size === 0)
        throw new Error('Sentry upload failed: no R8 mapping')
      await run('R8 mapping', ['upload-proguard', '--uuid', uuid, mapping])
    }
  }
}

/**
 * A source map whose sources are named from the checkout, not from where it sat
 * on the machine that built it: under `root` becomes relative, and anything
 * else absolute keeps only its last `node_modules/` part.
 */
export function relativeSources(map: string, root: string): string {
  const parsed = JSON.parse(map) as { sources?: Array<string | null> }
  // A map names its sources absolutely, so a relative root is resolved first.
  const prefix = `${path.resolve(root)}/`
  parsed.sources = parsed.sources?.map(source => {
    // Source-map entries may be null when the source name is unknown. Keep
    // their indices and source-content alignment intact.
    if (source === null) return null
    if (source.startsWith(prefix)) return source.slice(prefix.length)
    const at = source.lastIndexOf('/node_modules/')
    if (source.startsWith('/') && at >= 0) return source.slice(at + 1)
    return source
  })
  return JSON.stringify(parsed)
}

/** The one `.app` an archive or a build produced. */
export function builtApp(directory: string): string {
  const apps = readdirSync(directory).filter(name => name.endsWith('.app'))
  if (apps.length !== 1) throw new Error('Expected one built app')
  return path.join(directory, apps[0])
}
