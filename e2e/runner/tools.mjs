// The tools the runner hands the harness, by path: ffmpeg (`ffmpeg-static`),
// ffprobe and tesseract (tools/tesseract.mjs, `tesseract.js` with the
// English data of `@tesseract.js-data/eng`, offline). ffprobe is
// `ffprobe-static`'s when that binary starts on this machine (its
// darwin/arm64 build is an x86_64 one, which a Mac without Rosetta cannot
// run), else an `ffprobe` already on PATH, taken by its absolute path; with
// neither it is a HarnessFault. Nothing is downloaded. They go to the
// harness and every process it starts as TS_E2E_FFMPEG, TS_E2E_FFPROBE and
// TS_E2E_TESSERACT (handover.mjs), never as TS_FFMPEG, which names
// TeamStation's pinned FFmpeg build.
//
// checkTools() proves them before anything relies on them: ffmpeg's
// `drawtext` filter, its `h264_videotoolbox` encoder on macOS, ffprobe
// answering `-version` (and where it came from), and the tesseract shim
// reading `42` from test/fixtures/digits-42.png. A failure is a
// HarnessFault naming the tool and the capability.
import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { HarnessFault } from './secrets.mjs'

const required = createRequire(import.meta.url)

/** The tesseract shim: an executable that answers tesseract's command-line form. */
export const TESSERACT_SHIM = fileURLToPath(
  new URL('./tools/tesseract.mjs', import.meta.url)
)

/** The picture the tesseract check reads, which says 42. */
export const DIGITS_FIXTURE = fileURLToPath(
  new URL('./test/fixtures/digits-42.png', import.meta.url)
)

/** Whether a binary starts here and answers `-version`: asked once per path, in this process. */
const starts = new Map()
export function startsHere(file, { run = runTool } = {}) {
  if (!starts.has(file))
    starts.set(file, run(file, ['-version'], { timeout: 20_000 }).status === 0)
  return starts.get(file)
}

/** An executable file `name` in one of PATH's directories, by its absolute path; undefined when none is. */
export function onPath(name, env = process.env) {
  for (const folder of String(env.PATH ?? '').split(delimiter)) {
    if (!folder.startsWith(sep)) continue
    const file = join(folder, name)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {
      // Not here: the next folder.
    }
  }
  return undefined
}

/** Where a handed ffprobe came from: `ffprobe-static`, or `PATH`. */
export const ffprobeSource = file =>
  String(file).split(sep).includes('ffprobe-static') ? 'ffprobe-static' : 'PATH'

/**
 * The tools' paths: `{ ffmpeg, ffprobe, tesseract }`, each absolute.
 * ffprobe is the pinned `ffprobe-static` binary when it starts here
 * (`probe`), else an `ffprobe` on PATH that does; a HarnessFault with
 * neither.
 */
export function toolPaths({
  require = required,
  probe = startsHere,
  env = process.env
} = {}) {
  const ffmpeg = require('ffmpeg-static')
  const pinned = require('ffprobe-static')?.path
  if (typeof ffmpeg !== 'string' || ffmpeg === '')
    throw new HarnessFault(
      'ffmpeg-static names no ffmpeg for this platform: run npm run e2e.install'
    )
  const named = typeof pinned === 'string' && pinned !== ''
  if (named && probe(pinned))
    return { ffmpeg, ffprobe: pinned, tesseract: TESSERACT_SHIM }
  const found = onPath('ffprobe', env)
  if (found != null && probe(found))
    return { ffmpeg, ffprobe: found, tesseract: TESSERACT_SHIM }
  throw new HarnessFault(
    `no ffprobe starts on this machine: ${named ? `ffprobe-static's ${pinned} does not (${process.platform}-${process.arch})` : 'ffprobe-static names none for this platform'}, and ${found == null ? 'PATH holds no ffprobe' : `PATH's ${found} does not either`}; put an ffprobe on PATH (brew install ffmpeg)`
  )
}

/** Runs a tool, answering `{ status, stdout, stderr }`; a tool that cannot start answers its error as stderr. */
export function runTool(file, args, { timeout = 120_000 } = {}) {
  const ran = spawnSync(file, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024
  })
  // EBADARCH (-86): a binary built for another CPU, which this Mac cannot run.
  if (ran.error?.errno === -86)
    return {
      status: null,
      stdout: '',
      stderr: `${file} is no executable for this CPU (${process.arch}): Bad CPU type in executable`
    }
  if (ran.error != null)
    return { status: null, stdout: '', stderr: ran.error.message }
  return {
    status: ran.status,
    stdout: ran.stdout ?? '',
    stderr: ran.stderr ?? ''
  }
}

const lastLine = text => String(text).trim().split('\n').at(-1) ?? ''

/**
 * Checks each tool; answers a line per check (`ok` or why not) and throws a
 * HarnessFault naming every tool and capability that failed. `platform`
 * decides whether VideoToolbox is asked for (macOS only).
 */
export function checkTools({
  paths = toolPaths(),
  platform = process.platform,
  run = runTool,
  fixture = DIGITS_FIXTURE,
  exists = existsSync
} = {}) {
  const lines = []
  const problems = []
  const check = (tool, capability, ok, detail) => {
    lines.push(
      `${ok ? 'ok     ' : 'failed '} ${tool} ${capability}${detail == null || detail === '' ? '' : ` (${detail})`}`
    )
    if (!ok)
      problems.push(
        `${tool} has no ${capability}${detail == null || detail === '' ? '' : `: ${detail}`}`
      )
  }
  // ffmpeg-static's binary is fetched by its install script, which `npm run e2e.install` runs.
  const present = exists(paths.ffmpeg)
  if (!present)
    check(
      'ffmpeg',
      'binary',
      false,
      `${paths.ffmpeg} is missing: run npm run e2e.install`
    )
  const filters = present
    ? run(paths.ffmpeg, ['-hide_banner', '-filters'])
    : { status: null, stdout: '', stderr: 'not installed' }
  if (present)
    check(
      'ffmpeg',
      'drawtext',
      filters.status === 0 && /^\s*\S+\s+drawtext\s/m.test(filters.stdout),
      filters.status === 0 ? paths.ffmpeg : lastLine(filters.stderr)
    )
  if (present && platform === 'darwin') {
    const encoders = run(paths.ffmpeg, ['-hide_banner', '-encoders'])
    check(
      'ffmpeg',
      'h264_videotoolbox',
      encoders.status === 0 && /\sh264_videotoolbox\s/.test(encoders.stdout),
      encoders.status === 0 ? '' : lastLine(encoders.stderr)
    )
  }
  const probe = run(paths.ffprobe, ['-version'])
  check(
    'ffprobe',
    '-version',
    probe.status === 0 && /^ffprobe version/m.test(probe.stdout),
    probe.status === 0
      ? `${paths.ffprobe}, from ${ffprobeSource(paths.ffprobe)}: ${probe.stdout.split('\n')[0]}`
      : `${paths.ffprobe}: ${lastLine(probe.stderr) || `exit ${probe.status}`}`
  )
  const read = run(paths.tesseract, [
    fixture,
    'stdout',
    '--psm',
    '7',
    '-c',
    'tessedit_char_whitelist=0123456789'
  ])
  const text = read.stdout.trim()
  check(
    'tesseract',
    'a reading of 42',
    read.status === 0 && text === '42',
    read.status === 0
      ? `${paths.tesseract} read ${JSON.stringify(text)}`
      : lastLine(read.stderr)
  )
  if (problems.length > 0) {
    const fault = new HarnessFault(`tool check failed: ${problems.join('; ')}`)
    fault.lines = lines
    throw fault
  }
  return lines
}
