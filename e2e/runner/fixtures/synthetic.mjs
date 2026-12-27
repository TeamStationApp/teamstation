// The synthetic camera fixtures the streaming end-to-end tests replay, kept in
// the dev Space and named by synthetic.json:
//
//   npm run e2e-fixtures -- render --teamstation <checkout> --ffmpeg <ffmpeg> --out <dir> [--minutes 30]
//   npm run e2e-fixtures -- upload --dir <dir> --seat-host <ssh target> --seat-secrets-path <file> --seat-node-path <node>
//   npm run e2e-fixtures -- verify --dev-space <bucket>/<region>
//
// `render` runs teamstation's e2e/publisher/renderFixture.ts (or, in a
// checkout from before the publisher's files moved, e2e/rigs/streaming/'s)
// for each angle at once and writes the manifest: each file's sha256, size and object
// key, which is relative to the bucket.
// `upload` puts them in the dev Space under e2e-fixtures/synthetic/<sha256>/,
// public-read, from the seat droplet, since the dev Space's key lives there
// alone (in the seat's secrets file) and never comes to this machine.
// Nothing deletes under e2e-fixtures/: a stack reads the fixtures, and a new
// render adds files beside the old ones. `verify` reads each one back by its
// URL and checks its size and sha256. The fixtures are synthetic pictures, so
// public-read gives nothing away.
//
// Which Space and which seat droplet are the caller's flags, never the
// repository's and never a settings file: `--dev-space <bucket>/<region>`,
// and the seat droplet's `--seat-host` (an ssh target), `--seat-secrets-path`
// and `--seat-node-path`. None is committed: the seat host is an ssh target.

import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { execFile } from '../mason/remote.mjs'
import { signRequest } from '../mason/space.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const MANIFEST = join(HERE, 'synthetic.json')
export const PREFIX = 'e2e-fixtures/synthetic'
/** The four cameras of the targeted scenarios and the basic soak, and the two-hour soak's own. */
export const LABELS = ['SynthA', 'SynthB', 'SynthC', 'SynthD', 'Synthetic']
export const DEFAULT_MINUTES = 30
/** Where an upload stages its files on the seat droplet, and nowhere else. */
const STAGING = /^\/tmp\/e2e-fixtures-[A-Za-z0-9]+$/

/** A file's sha256 and size, read as a stream. */
export async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { sha256: hash.digest('hex'), bytes: statSync(file).size }
}

/** The public URL of an object in a Space. */
export const objectUrl = (space, key) =>
  `https://${space.bucket}.${space.region}.digitaloceanspaces.com/${key}`

/** Each angle's object key. */
export const keyOf = angle => `${PREFIX}/${angle.sha256}/${angle.label}.flv`

/** The manifest of rendered files: each one's object key, relative to the bucket. */
export async function manifestOf({
  dir,
  labels = LABELS,
  minutes,
  renderedFrom
}) {
  const angles = []
  for (const label of labels) {
    const { sha256, bytes } = await digest(join(dir, `${label}.flv`))
    const angle = { label, sha256, bytes }
    angles.push({ ...angle, key: keyOf(angle) })
  }
  return { version: 1, minutes, renderedFrom, angles }
}

/**
 * `--dev-space <bucket>/<region>`, the dev Space that holds
 * e2e-fixtures/synthetic, as `{ bucket, region }`. A value without exactly
 * one `/`, or with an empty part, is an Error naming the flag.
 */
export function parseDevSpace(value) {
  const parts = String(value ?? '').split('/')
  if (parts.length !== 2 || parts.some(part => part.trim() === ''))
    throw new Error(`--dev-space takes <bucket>/<region>, not ${value}`)
  return { bucket: parts[0].trim(), region: parts[1].trim() }
}

/** Each angle of the manifest with its public URL in the Space. */
export const anglesIn = (manifest, space) =>
  manifest.angles.map(angle => ({ ...angle, url: objectUrl(space, angle.key) }))

/** Where a checkout keeps renderFixture.ts: e2e/publisher/, else (before the move) e2e/rigs/streaming/. */
export const RENDER_FIXTURE = [
  'e2e/publisher/renderFixture.ts',
  'e2e/rigs/streaming/renderFixture.ts'
]

/** The checkout's renderFixture.ts: the first of RENDER_FIXTURE it has, else the newest path (whose run then fails naming it). */
export const renderFixtureOf = (teamstation, exists = existsSync) =>
  join(
    teamstation,
    RENDER_FIXTURE.find(path => exists(join(teamstation, path))) ??
      RENDER_FIXTURE[0]
  )

export async function render({
  teamstation,
  ffmpeg,
  out,
  minutes = DEFAULT_MINUTES,
  labels = LABELS,
  manifest = MANIFEST,
  exec = execFile,
  say = console.log
}) {
  const head = await exec('git', ['-C', teamstation, 'rev-parse', 'HEAD'])
  if (head.code !== 0)
    throw new Error(
      `${teamstation} is not a teamstation checkout: ${head.stderr.trim()}`
    )
  const script = renderFixtureOf(teamstation)
  const results = await Promise.all(
    labels.map(label =>
      exec(
        'node',
        [
          '-r',
          'sucrase/register',
          script,
          '--label',
          label,
          '--minutes',
          String(minutes),
          '--out',
          join(out, `${label}.flv`),
          '--ffmpeg',
          ffmpeg
        ],
        { cwd: teamstation }
      )
    )
  )
  results.forEach((result, i) => {
    if (result.code !== 0)
      throw new Error(
        `rendering ${labels[i]} failed: ${result.stderr.trim().slice(-500)}`
      )
    say(result.stdout.trim())
  })
  const written = await manifestOf({
    dir: out,
    labels,
    minutes,
    renderedFrom: head.stdout.trim()
  })
  writeFileSync(manifest, `${JSON.stringify(written, null, 2)}\n`)
  say(`wrote ${manifest}`)
  return written
}

/**
 * Copies this repository's e2e/runner and the files to the seat droplet, and has it
 * put them in the Space with its own key. `settings` is the seat droplet's:
 * `{ seatHost, seatSecretsPath, seatNodePath }`, from the flags.
 */
export async function upload({
  dir,
  manifest = MANIFEST,
  exec = execFile,
  now = Date.now,
  say = console.log,
  settings
}) {
  const { seatHost, seatSecretsPath, seatNodePath } = settings
  const { angles } = JSON.parse(readFileSync(manifest, 'utf8'))
  const staging = `/tmp/e2e-fixtures-${now()}`
  const files = angles.map(angle => `${angle.label}.flv`)
  const root = join(HERE, '..', '..', '..')
  // The runner's files without its installed packages, which the seat's put never loads.
  const sent = await exec('sh', [
    '-c',
    `tar -C ${shellQuote(root)} -cf - --exclude e2e/runner/node_modules e2e/runner -C ${shellQuote(dir)} ${files.map(shellQuote).join(' ')} | ssh ${shellQuote(seatHost)} ${shellQuote(`mkdir -p ${staging} && tar -C ${staging} -xf -`)}`
  ])
  if (sent.code !== 0)
    throw new Error(`copying to the seat droplet failed: ${sent.stderr.trim()}`)
  const put = await exec('ssh', [
    seatHost,
    `${shellQuote(seatNodePath)} ${staging}/e2e/runner/fixtures/synthetic.mjs put --staging ${staging} --secrets ${shellQuote(seatSecretsPath)}`
  ])
  say(put.stdout.trim())
  if (put.code !== 0) throw new Error(`the upload failed: ${put.stderr.trim()}`)
}

/**
 * On the seat droplet: puts each staged file in the Space, public-read, unless
 * an object of that key and size is there already, then removes the staging
 * directory.
 */
export async function put({
  staging,
  secrets,
  fetchImpl = fetch,
  now = () => new Date(),
  say = console.log
}) {
  if (!STAGING.test(staging))
    throw new Error(`${staging} is not an upload's staging directory`)
  const space = JSON.parse(readFileSync(secrets, 'utf8')).devSpace
  const { angles } = JSON.parse(
    readFileSync(join(staging, 'e2e/runner/fixtures/synthetic.json'), 'utf8')
  )
  try {
    for (const angle of angles) {
      const url = new URL(objectUrl(space, angle.key))
      const there = await fetchImpl(url, { method: 'HEAD' })
      if (
        there.ok &&
        Number(there.headers.get('content-length')) === angle.bytes
      ) {
        say(`${angle.label}: already in the Space`)
        continue
      }
      const body = readFileSync(join(staging, `${angle.label}.flv`))
      if (createHash('sha256').update(body).digest('hex') !== angle.sha256)
        throw new Error(`${angle.label}.flv is not the file the manifest names`)
      const headers = {
        'content-type': 'video/x-flv',
        'x-amz-acl': 'public-read'
      }
      const signed = signRequest({
        method: 'PUT',
        url,
        body,
        accessKey: space.accessKeyId,
        secretKey: space.secretAccessKey,
        region: space.region,
        now: now(),
        headers
      })
      const response = await fetchImpl(url, {
        method: 'PUT',
        headers: signed,
        body
      })
      if (!response.ok)
        throw new Error(`putting ${angle.label} answered ${response.status}`)
      say(`${angle.label}: put, ${angle.bytes} bytes`)
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Reads each fixture back by its URL, in `settings.devSpace` (`--dev-space`); answers the angles that do not match. */
export async function verify({
  manifest = MANIFEST,
  fetchImpl = fetch,
  say = console.log,
  settings
}) {
  const { devSpace } = settings
  const angles = anglesIn(JSON.parse(readFileSync(manifest, 'utf8')), devSpace)
  const bad = []
  for (const angle of angles) {
    const response = await fetchImpl(angle.url)
    if (!response.ok) {
      bad.push(`${angle.label}: ${response.status}`)
      continue
    }
    const body = Buffer.from(await response.arrayBuffer())
    const sha256 = createHash('sha256').update(body).digest('hex')
    if (body.length !== angle.bytes || sha256 !== angle.sha256) {
      bad.push(`${angle.label}: ${body.length} bytes, sha256 ${sha256}`)
      continue
    }
    say(`${angle.label} ${angle.bytes} ${angle.sha256} ok`)
  }
  for (const line of bad) say(`${line} does not match the manifest`)
  return bad
}

const shellQuote = text => `'${String(text).replace(/'/g, `'\\''`)}'`

/** The command line's options, `--name value` each. */
export function parseOptions(argv) {
  const values = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] == null)
      throw new Error(`unknown or empty option ${argv[i]}`)
    values[argv[i].slice(2)] = argv[i + 1]
  }
  return values
}

export async function main(argv, deps = {}) {
  const [command, ...rest] = argv
  const options = parseOptions(rest)
  const need = names => {
    for (const name of names)
      if (options[name] == null) throw new Error(`${command} needs --${name}`)
  }
  if (command === 'render') {
    need(['teamstation', 'ffmpeg', 'out'])
    await render({
      ...deps,
      teamstation: options.teamstation,
      ffmpeg: options.ffmpeg,
      out: options.out,
      ...(options.minutes == null ? {} : { minutes: Number(options.minutes) })
    })
    return 0
  }
  if (command === 'upload') {
    need(['dir', 'seat-host', 'seat-secrets-path', 'seat-node-path'])
    await upload({
      ...deps,
      dir: options.dir,
      settings: {
        seatHost: options['seat-host'],
        seatSecretsPath: options['seat-secrets-path'],
        seatNodePath: options['seat-node-path']
      }
    })
    return 0
  }
  if (command === 'put') {
    need(['staging', 'secrets'])
    await put({ ...deps, staging: options.staging, secrets: options.secrets })
    return 0
  }
  if (command === 'verify') {
    need(['dev-space'])
    return (
      await verify({
        ...deps,
        settings: { devSpace: parseDevSpace(options['dev-space']) }
      })
    ).length === 0
      ? 0
      : 1
  }
  throw new Error(`e2e-fixtures wants render, upload or verify, not ${command}`)
}

if (
  process.argv[1] != null &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    error => {
      console.error(error.message)
      process.exit(1)
    }
  )
}
