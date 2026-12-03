import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT } from '../../core/manifest'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { fixturePageScript, type ScriptedPage } from './fixturePageScript'

/**
 * A fixture page on the stack's pages stand-in: a production component
 * mounted alone, bundled in memory by esbuild as the web build bundles the
 * app (`scripts/build-scoring-defense-fixture.mjs`,
 * `scripts/build-button-icons-fixture.mjs` build the same entries to disk),
 * beside the web build's own `index.html` and the app's fonts.
 */

/** The fixture entries, each a page that mounts production components. */
export const FIXTURE_ENTRIES = {
  /** The 3D field playing the interpreter's defensive plays (`/cases`). */
  'scoring-defense': 'src/test/scoringDefense.fixture.tsx',
  /** The button-icon controls, and `?screen=<name>` screen regions. */
  'button-icons': 'src/test/buttonIcons.web.tsx'
} as const

export type FixtureEntry = keyof typeof FIXTURE_ENTRIES

/**
 * A page-level object standing in for Node's, before the bundle runs: the
 * app reads its mode and its error reporter's address from it, and neither is
 * set for a fixture.
 */
const PAGE_PROCESS =
  'var process = { env: { NODE_ENV: "development", TS_SENTRY_DSN: "" } };'

/** Where the bundle would be written; nothing is, as the build stays in memory. */
const OUTDIR = join(ROOT, 'build', 'fixture-page')

/** Builds `entry` and returns the pages script that serves it. */
export async function fixturePageFiles(
  entry: FixtureEntry,
  json: Record<string, unknown> = {}
): Promise<Record<string, ScriptedPage>> {
  const { build } = await import('esbuild')
  // The web build's own settings, which are ESM beside the build scripts.
  const { webSettings } = require('../../../scripts/web-build-settings.mjs')
  const { ASSET_LOADER } = require('../../../src/esbuildLoaders.mjs')
  const result = await build({
    ...webSettings,
    absWorkingDir: ROOT,
    entryPoints: [FIXTURE_ENTRIES[entry]],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    outfile: join(OUTDIR, 'app.js'),
    write: false,
    logLevel: 'silent',
    banner: { js: PAGE_PROCESS },
    define: { __DEV__: 'true', global: 'globalThis' },
    loader: ASSET_LOADER
  })
  const fontDir = join(ROOT, 'src', 'app', 'assets', 'fonts')
  return fixturePageScript({
    html: readFileSync(join(ROOT, 'src', 'app', 'web', 'index.html'), 'utf8'),
    outputs: (result.outputFiles ?? []).map(file => ({
      path: file.path,
      contents: file.contents
    })),
    outdir: OUTDIR,
    fonts: readdirSync(fontDir)
      .sort()
      .map(name => ({
        name,
        contents: readFileSync(join(fontDir, name))
      })),
    json
  })
}

/**
 * Builds `entry`, scripts it onto the stack's pages stand-in, and returns the
 * page's address there.
 */
export async function serveFixturePage(
  ctx: HarnessContext,
  entry: FixtureEntry,
  json: Record<string, unknown> = {}
): Promise<string> {
  const control = ctx.stack.control
  const origin = ctx.stack.pagesOrigin
  if (control == null || origin == null)
    throw new BlockedError('this stack has no pages stand-in to serve from')
  await control.pages.script(await fixturePageFiles(entry, json))
  return `${origin.replace(/\/+$/, '')}/`
}
