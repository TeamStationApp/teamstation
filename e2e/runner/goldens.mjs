// Goldens on the testing Space, the private testing bucket that Mason's
// TESTING_SPACE_SITE names (site.mjs testingSpace), reached with the
// caller's `testingSpace` key alone.
//
//   goldens/<stage>/<suiteDir>/<goldenKey>.<sha256>.png   the images, by hash
//   promotions/<from>.json                               what each merge did
//
// A TeamStation commit pins each golden in its own file,
// `e2e/goldens/<suiteDir>/<goldenKey>.sha256`; `e2e/goldens.json` names the
// suite folder and each stage's lookup chain (a branch over develop over
// master). A stage is a branch with `/` turned into `_`. Before a run the
// pins under the scenario's prefix are fetched down the chain, checked
// against their hashes and handed to the harness as `goldensDir`. After it,
// only `--accept-goldens` uploads, only into the run's own stage, and the
// pin files in the checkout are rewritten. Promotion (`merge`) copies one
// stage onto another and empties it; `drop` deletes a stage only once a
// promotion recorded it; `prune` deletes what no pin of the listed refs
// names. Nothing writes while the bucket answers an anonymous listing.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { presignRequest, signRequest } from './mason/space.mjs'
import { Blocked, HarnessFault } from './secrets.mjs'
import { testingSpace } from './site.mjs'

/** The setup gap a pinned golden no stage holds is Blocked by: the goldens were not imported (`goldens import`). */
export const GOLDENS_GAP = 'setup-gap:goldens-imported'

/**
 * The suffix of the marker prefetch writes in place of a pinned golden no
 * stage holds: `<dir>/<goldenKey>.missing`, holding the GOLDENS_GAP reason.
 * The harness's compare (core/visual.ts MISSING_GOLDEN) is Blocked by it
 * when, and only when, the row compares against that key.
 */
export const MISSING_SUFFIX = '.missing'

/** The stages every branch's chain ends in; a run never writes them, and `drop` never deletes them. */
export const SHARED = ['develop', 'master']

export const sha256Of = bytes =>
  createHash('sha256').update(bytes).digest('hex')

/** A branch's stage folder: `paul/newFeature` is `paul_newFeature`. */
export const stageOf = branch => String(branch).replaceAll('/', '_')

/** Where an image lives on the Space. */
export const objectKey = (stage, suiteDir, goldenKey, sha) =>
  `goldens/${stage}/${suiteDir}/${goldenKey}.${sha}.png`

/** An object key's golden key and hash, under `goldens/<stage>/<suiteDir>/`, or undefined. */
export function parseObjectKey(key, stage, suiteDir) {
  const prefix = `goldens/${stage}/${suiteDir}/`
  if (!key.startsWith(prefix)) return undefined
  const found = /^(.*)\.([0-9a-f]{64})\.png$/.exec(key.slice(prefix.length))
  return found == null ? undefined : { goldenKey: found[1], sha: found[2] }
}

// ---- The checkout's side ----------------------------------------------------------

/** `e2e/goldens.json`: the suite folder and each stage's parents. */
export function readSuite(checkout) {
  const file = join(checkout, 'e2e', 'goldens.json')
  let suite
  try {
    suite = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new HarnessFault(`${file} is missing or not JSON`)
  }
  if (
    typeof suite.directory !== 'string' ||
    suite.directory === '' ||
    suite.directory.includes('..') ||
    suite.parents == null
  ) {
    throw new HarnessFault(`${file} names no suite directory and parents`)
  }
  return suite
}

/**
 * The stages a stage's goldens are looked up in, itself first. A stage the
 * parents name is a shared one: its own entry, or none (master). Any other
 * takes `*`'s.
 */
export function chainOf(suite, stage) {
  const shared = new Set(Object.values(suite.parents).flat())
  const parents =
    suite.parents[stage] ??
    (shared.has(stage) ? [] : (suite.parents['*'] ?? []))
  return [...new Set([stage, ...parents])]
}

const pinRoot = (checkout, suite) =>
  join(checkout, 'e2e', 'goldens', suite.directory)

/** The pin file of a golden. */
export const pinFile = (checkout, suite, goldenKey) =>
  join(pinRoot(checkout, suite), `${goldenKey}.sha256`)

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
  )
}

/** Every pin under a prefix of the suite (a scenario's `<spec id>#<scenario>/`), as golden key and hash. */
export function pinsUnder(checkout, suite, prefix = '') {
  const root = pinRoot(checkout, suite)
  return walk(join(root, prefix))
    .filter(file => file.endsWith('.sha256'))
    .map(file => {
      const goldenKey = relative(root, file)
        .split(sep)
        .join('/')
        .replace(/\.sha256$/, '')
      const sha = readFileSync(file, 'utf8').trim()
      if (!/^[0-9a-f]{64}$/.test(sha))
        throw new HarnessFault(`${file} holds no SHA-256`)
      return { goldenKey, sha }
    })
    .sort((a, b) => a.goldenKey.localeCompare(b.goldenKey))
}

/** Writes a golden's pin file. */
export function writePin(checkout, suite, goldenKey, sha) {
  const file = pinFile(checkout, suite, goldenKey)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${sha}\n`)
  return file
}

/** A scenario's prefix of golden keys. */
export const scenarioPrefix = (specId, scenario) => `${specId}#${scenario}/`

/** Whether a golden key is of a mesh browser's class (`…-mesh`, `…-mesh-gpu`), of any build. */
export const isMeshPin = goldenKey => /-mesh(-gpu)?$/.test(goldenKey)

/**
 * Whether a pin is one a row can compare against: its surface (the part of
 * the key's last segment before `@`) is the row's, and, for a row whose
 * browser the mesh serves (`meshBuild` given), a Chromium class is the
 * mesh's at that build (`chromium-<W>x<H>-<build>-mesh`), of the row's GPU
 * class: `-mesh-gpu` when `meshGpu` (meshBrowsers.mjs takesGpuBrowser), plain
 * `-mesh` when not, and either when `meshGpu` is not given. A pin of another
 * surface, of a Mac's or a droplet's class, of another build or of the other
 * GPU class is no capture of the row, so its object is not fetched. Device
 * classes (`ios-…`, `android-…`) are kept whole.
 */
export function pinFitsRow(goldenKey, { surface, meshBuild, meshGpu } = {}) {
  const leaf = goldenKey.split('/').at(-1)
  const at = leaf.lastIndexOf('@')
  if (at < 0) return surface == null
  if (surface != null && leaf.slice(0, at) !== surface) return false
  const browserClass = leaf.slice(at + 1)
  if (meshBuild == null || !browserClass.startsWith('chromium-')) return true
  return (
    isMeshPin(browserClass) &&
    /^chromium-\d+x\d+-(\d+)-/.exec(browserClass)?.[1] === String(meshBuild) &&
    (meshGpu == null || browserClass.endsWith('-gpu') === meshGpu)
  )
}

/** A mesh browser's golden key: what comes before the build, the build, the marker. */
const MESH_KEY = /^(.*@chromium-\d+x\d+-)(\d+)(-mesh(?:-gpu)?)$/

/**
 * Of a scenario's golden keys, those a row can compare against: each that
 * fits it (pinFitsRow), and, for a mesh browser's screen with no pin at
 * `meshBuild`, the one of the nearest older build of the same class, which
 * the harness falls back to (core/goldens.ts olderChromiumGolden). An older
 * pin beside one of the build itself is never compared, so it is not taken.
 */
export function pinsForRow(goldenKeys, row = {}) {
  const wanted = new Set(goldenKeys.filter(key => pinFitsRow(key, row)))
  if (row.meshBuild == null) return wanted
  const nearest = new Map()
  for (const key of goldenKeys) {
    const [, screen, build, marker] = MESH_KEY.exec(key) ?? []
    if (screen == null || Number(build) >= Number(row.meshBuild)) continue
    if (!pinFitsRow(key, { ...row, meshBuild: build })) continue
    const exact = `${screen}${row.meshBuild}${marker}`
    if (wanted.has(exact)) continue
    const best = nearest.get(exact)
    if (best == null || Number(build) > best.build)
      nearest.set(exact, { key, build: Number(build) })
  }
  for (const { key } of nearest.values()) wanted.add(key)
  return wanted
}

/**
 * Which rows of a checkout are golden rows, whose mesh browser runs the
 * pinned Chromium build (meshBrowsers.mjs goldenNeed): every row of a run or
 * sweep that accepts goldens, else a scenario (`<spec id>#<scenario>`) with
 * a pin of the mesh class in the checkout (isMeshPin). A pin of another
 * class (a Mac's `-mac`, say) no mesh browser can match, so it makes no
 * golden row. A checkout with no `e2e/goldens.json` pins nothing, so has
 * none. The suite is read once, on the first scenario asked.
 */
export function goldenRows(checkout, { accept = [] } = {}) {
  let suite
  return scenarioId => {
    if (accept.length > 0) return true
    if (!existsSync(join(checkout, 'e2e', 'goldens.json'))) return false
    suite ??= readSuite(checkout)
    return pinsUnder(checkout, suite, `${scenarioId}/`).some(pin =>
      isMeshPin(pin.goldenKey)
    )
  }
}

/**
 * For a mesh browser row that is no golden row, the note that its scenario
 * has pins but none of the mesh class, so it leases any Chromium build and
 * its captures are unbaselined; null when it has no pins at all.
 */
export function noMeshPinNote(checkout, suite, scenarioId) {
  const pins = pinsUnder(checkout, suite, `${scenarioId}/`)
  if (pins.length === 0) return null
  const classes = [
    ...new Set(pins.map(pin => pin.goldenKey.split('@').at(-1)))
  ].join(', ')
  return `goldens: ${scenarioId} has no -mesh pin (only ${classes}), so it is no golden row: it leases any Chromium build and its captures are unbaselined`
}

// ---- The Space ------------------------------------------------------------------------

const encodePath = path => path.split('/').map(encodeURIComponent).join('/')

/**
 * The testing Space over S3, every call signed with the caller's key. Before
 * the first write it checks the bucket refuses an anonymous listing, and
 * refuses to write when it does not.
 */
export function spaceClient({ key, space = testingSpace(), fetchFn = fetch }) {
  if (key == null) throw new Blocked('the caller supplied no testingSpace')
  const { endpoint, region, bucket } = space
  const request = async (
    method,
    path,
    { query = '', body = '', headers = {}, signed = true } = {}
  ) => {
    const url = new URL(
      `${endpoint.replace(/\/+$/, '')}/${encodePath(path)}${query}`
    )
    const sent = signed
      ? signRequest({
          method,
          url,
          body,
          accessKey: key.accessKey,
          secretKey: key.secretKey,
          region,
          headers
        })
      : headers
    return await fetchFn(url, {
      method,
      headers: sent,
      body: body === '' ? undefined : body
    })
  }
  const call = async (method, path, options) => {
    const response = await request(method, path, options)
    return {
      status: response.status,
      bytes: Buffer.from(await response.arrayBuffer())
    }
  }
  const need = (answer, what) => {
    if (answer.status >= 300)
      throw new HarnessFault(
        `the testing Space answered ${answer.status} to ${what}`
      )
    return answer
  }
  let privateChecked = false
  const writable = async () => {
    if (privateChecked) return
    const anonymous = await call('GET', bucket, {
      query: '?list-type=2&max-keys=1',
      signed: false
    })
    if (anonymous.status < 300)
      throw new HarnessFault(
        `the bucket ${bucket} answers an anonymous listing; nothing is written to a public bucket`
      )
    privateChecked = true
  }
  return {
    bucket,
    /** Every object under the prefix: key, size, when it was last written and its ETag. */
    list: async prefix => {
      const rows = []
      let token
      for (;;) {
        const query = new URLSearchParams({
          'list-type': '2',
          prefix,
          ...(token == null ? {} : { 'continuation-token': token })
        })
        const text = need(
          await call('GET', bucket, { query: `?${query}` }),
          `listing ${prefix}`
        ).bytes.toString('utf8')
        for (const [, body] of text.matchAll(
          /<Contents>([\s\S]*?)<\/Contents>/g
        )) {
          const field = name =>
            new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1]
          const etag = field('ETag')
          rows.push({
            key: unescapeXml(field('Key')),
            size: Number(field('Size')),
            lastModified: Date.parse(field('LastModified')),
            ...(etag == null
              ? {}
              : { etag: unescapeXml(etag).replace(/"/g, '') })
          })
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(text)
          ? unescapeXml(
              /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(
                text
              )?.[1] ?? ''
            )
          : undefined
        if (token == null || token === '') return rows
      }
    },
    /** An object's bytes, or undefined when it is not there. */
    get: async objectKeyName => {
      const answer = await call('GET', `${bucket}/${objectKeyName}`)
      if (answer.status === 404) return undefined
      return need(answer, `reading ${objectKeyName}`).bytes
    },
    /**
     * Streams an object's body into `file` (created, mode 0600; never an
     * existing one), holding no more of it than a chunk at a time: answers
     * `{ bytes, etag }` (the bytes written, the ETag the GET answered), or
     * undefined when it is not there. On a failed body `file` is left as far
     * as it got, for the caller to remove.
     */
    download: async (objectKeyName, file) => {
      const response = await request('GET', `${bucket}/${objectKeyName}`)
      if (response.status === 404 || response.status >= 300) {
        await response.body?.cancel()
        if (response.status === 404) return undefined
        throw new HarnessFault(
          `the testing Space answered ${response.status} to reading ${objectKeyName}`
        )
      }
      if (response.body == null)
        throw new HarnessFault(
          `the testing Space answered no body to reading ${objectKeyName}`
        )
      const out = createWriteStream(file, { flags: 'wx', mode: 0o600 })
      await pipeline(Readable.fromWeb(response.body), out)
      const etag = response.headers?.get?.('etag')
      return {
        bytes: out.bytesWritten,
        ...(etag == null ? {} : { etag: etag.replace(/"/g, '') })
      }
    },
    exists: async objectKeyName => {
      const answer = await call('HEAD', `${bucket}/${objectKeyName}`)
      if (answer.status === 404) return false
      need(answer, `looking for ${objectKeyName}`)
      return true
    },
    put: async (objectKeyName, bytes, contentType = 'image/png') => {
      await writable()
      need(
        await call('PUT', `${bucket}/${objectKeyName}`, {
          body: bytes,
          headers: { 'content-type': contentType }
        }),
        `writing ${objectKeyName}`
      )
    },
    copy: async (from, to) => {
      await writable()
      need(
        await call('PUT', `${bucket}/${to}`, {
          headers: { 'x-amz-copy-source': `/${bucket}/${encodePath(from)}` }
        }),
        `copying ${from}`
      )
    },
    remove: async objectKeyName => {
      await writable()
      const answer = await call('DELETE', `${bucket}/${objectKeyName}`)
      if (answer.status !== 404) need(answer, `deleting ${objectKeyName}`)
    },
    /** A URL good for one `method` (GET or PUT) of the object, for `seconds`, by a machine with no key; a public bucket gives none to write by. */
    presign: async (method, objectKeyName, seconds) => {
      if (method !== 'GET') await writable()
      return presignRequest({
        method,
        url: new URL(
          `${endpoint.replace(/\/+$/, '')}/${encodePath(`${bucket}/${objectKeyName}`)}`
        ),
        seconds,
        accessKey: key.accessKey,
        secretKey: key.secretKey,
        region
      })
    },
    /** What the bucket answers to a listing with no key: anything under 300 means it is public. */
    anonymousListing: async () =>
      (
        await call('GET', bucket, {
          query: '?list-type=2&max-keys=1',
          signed: false
        })
      ).status
  }
}

const unescapeXml = text =>
  String(text).replace(
    /&(amp|lt|gt|quot|apos|#\d+);/g,
    (_, name) =>
      ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name] ??
      String.fromCharCode(Number(name.slice(1)))
  )

// ---- Before and after a run ---------------------------------------------------------

/**
 * Downloads every pin under the scenario's prefix that `keep` takes (all of
 * them when none is given; the run passes pinsForRow for the row's surface
 * and browser build), each from the first stage of the chain that has its
 * hash, checks its bytes, and writes it to `<dir>/<goldenKey>.png`. A kept
 * hash in no stage (the goldens were not imported: a setup gap) is written
 * as `<dir>/<goldenKey>.missing` holding the GOLDENS_GAP reason that names
 * the key and the hash, and the row goes on: the harness's compare is
 * Blocked by it only when the row compares against that key, so a broken
 * pin of a device class the row never runs on (a phone's iOS major, say)
 * blocks nothing (the run blocks a mesh row's own missing `-mesh` pin
 * itself, before any lease). The scenario's markers an earlier run into
 * `dir` left are removed first. Bytes that do not match their pin are
 * refused. A pin `keep` drops is never read at all.
 */
export async function prefetch(
  client,
  { checkout, suite, stage, prefix, dir, keep = () => true, say = () => {} }
) {
  const chain = chainOf(suite, stage)
  const pins = pinsUnder(checkout, suite, prefix).filter(pin =>
    keep(pin.goldenKey)
  )
  mkdirSync(dir, { recursive: true })
  // A rerun into the same directory: the scenario's markers from an earlier run go first (a pin deleted to re-baseline it, or one `keep` no longer takes), so only this run's kept pins block a compare.
  const scenarioDir = join(dir, prefix)
  if (existsSync(scenarioDir))
    for (const entry of readdirSync(scenarioDir, { recursive: true }))
      if (String(entry).endsWith(MISSING_SUFFIX))
        rmSync(join(scenarioDir, String(entry)), { force: true })
  const fetched = []
  const missing = []
  for (const { goldenKey, sha } of pins) {
    let bytes
    let from
    for (const link of chain) {
      bytes = await client.get(objectKey(link, suite.directory, goldenKey, sha))
      if (bytes != null) {
        from = link
        break
      }
    }
    // A setup gap, not the harness's: the pinned goldens were never imported into the testing Space. It blocks only the compare that needs it.
    if (bytes == null) {
      const reason = `${GOLDENS_GAP}: golden ${goldenKey} is pinned at ${sha}, which no stage of ${chain.join(' > ')} holds; import the pinned goldens into the testing Space`
      const marker = join(dir, `${goldenKey}${MISSING_SUFFIX}`)
      mkdirSync(dirname(marker), { recursive: true })
      writeFileSync(marker, `${reason}\n`)
      missing.push({ goldenKey, sha, reason })
      continue
    }
    if (sha256Of(bytes) !== sha)
      throw new HarnessFault(
        `the bytes of ${goldenKey} in ${from} do not match its pin ${sha}; refused`
      )
    const file = join(dir, `${goldenKey}.png`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
    fetched.push({ goldenKey, sha, stage: from })
  }
  const stages = [...new Set(fetched.map(row => row.stage))]
  say(
    pins.length === 0
      ? `no pinned goldens under ${prefix}`
      : `goldens: ${fetched.length} under ${prefix}${stages.length === 0 ? '' : ` from ${stages.join(', ')}`}`
  )
  for (const row of missing)
    say(
      `goldens: ${row.goldenKey} has no stored object in any stage; a compare against it is Blocked ${GOLDENS_GAP}`
    )
  return { dir, fetched, missing, chain }
}

/** Refuses an accept into a shared stage. */
export function checkAccept(stage, { accept = [] } = {}) {
  if (accept.length === 0) return
  if (SHARED.includes(stage))
    throw new Blocked(
      `--accept-goldens writes the run's own stage only, never ${stage}`
    )
}

/**
 * Uploads the run's candidates for the accepted checkpoints into the run's
 * stage, rereads each, rewrites their pin files in the checkout, and copies
 * each before and after pair into `artifacts` when given. Answers what was
 * accepted.
 */
export async function acceptGoldens(
  client,
  {
    checkout,
    suite,
    stage,
    prefix,
    runDir,
    goldensDir,
    result,
    accept,
    artifacts,
    say = () => {}
  }
) {
  checkAccept(stage, { accept })
  const listed = [
    ...(result?.goldens?.differs ?? []),
    ...(result?.goldens?.missing ?? [])
  ]
  const accepted = []
  for (const goldenKey of listed) {
    const checkpoint = goldenKey.startsWith(prefix)
      ? goldenKey.slice(prefix.length).split('/')[0]
      : undefined
    if (checkpoint == null || !accept.includes(checkpoint)) continue
    const candidate = join(runDir, 'goldens-out', `${goldenKey}.png`)
    if (!existsSync(candidate))
      throw new HarnessFault(
        `no candidate for ${goldenKey} in ${join(runDir, 'goldens-out')}`
      )
    const bytes = readFileSync(candidate)
    const sha = sha256Of(bytes)
    const target = objectKey(stage, suite.directory, goldenKey, sha)
    await client.put(target, bytes)
    const reread = await client.get(target)
    if (reread == null || sha256Of(reread) !== sha)
      throw new HarnessFault(`${target} did not read back as ${sha}`)
    const before = existsSync(pinFile(checkout, suite, goldenKey))
      ? readFileSync(pinFile(checkout, suite, goldenKey), 'utf8').trim()
      : undefined
    writePin(checkout, suite, goldenKey, sha)
    if (artifacts != null) {
      const name = goldenKey.replace(/[^A-Za-z0-9._-]+/g, '_')
      mkdirSync(artifacts, { recursive: true })
      const beforeFile =
        goldensDir == null ? undefined : join(goldensDir, `${goldenKey}.png`)
      if (beforeFile != null && existsSync(beforeFile))
        copyFileSync(beforeFile, join(artifacts, `${name}.before.png`))
      copyFileSync(candidate, join(artifacts, `${name}.after.png`))
    }
    say(
      `accepted ${goldenKey}: ${before ?? 'no golden'} -> ${sha}, uploaded to ${target}`
    )
    accepted.push({ goldenKey, sha, before })
  }
  const unknown = accept.filter(
    checkpoint =>
      !accepted.some(row => row.goldenKey.startsWith(`${prefix}${checkpoint}/`))
  )
  if (unknown.length > 0)
    say(
      `nothing to accept for ${unknown.join(', ')}: those checkpoints matched their goldens or did not run`
    )
  return accepted
}

// ---- Stages -------------------------------------------------------------------------

const promotionKey = from => `promotions/${from}.json`

/**
 * Copies every object of `goldens/<from>/` onto `goldens/<to>/` (names are
 * hashes, so nothing is replaced), then empties `goldens/<from>/`, and
 * records the promotion in `promotions/<from>.json`, an empty one included.
 */
export async function mergeStages(
  client,
  { from, to, now = () => new Date(), say = () => {} }
) {
  if (from === to) throw new Blocked('goldens merge needs two different stages')
  const source = `goldens/${from}/`
  const objects = await client.list(source)
  let copied = 0
  for (const row of objects) {
    const target = `goldens/${to}/${row.key.slice(source.length)}`
    if (!(await client.exists(target))) {
      await client.copy(row.key, target)
      copied++
    }
  }
  for (const row of objects) await client.remove(row.key)
  const record = {
    from,
    to,
    objects: objects.length,
    copied,
    at: now().toISOString()
  }
  await client.put(
    promotionKey(from),
    Buffer.from(`${JSON.stringify(record, null, 2)}\n`),
    'application/json'
  )
  say(
    objects.length === 0
      ? `goldens/${from}/ is empty: nothing to promote; recorded ${promotionKey(from)}`
      : `promoted ${objects.length} object(s) from ${from} to ${to} (${copied} new); ${source} is empty; recorded ${promotionKey(from)}`
  )
  return record
}

/**
 * Deletes `goldens/<stage>/` once a promotion recorded it and nothing in it
 * is newer than that record; otherwise refuses, naming what it kept. Never
 * deletes develop or master.
 */
export async function dropStage(client, { stage, say = () => {} }) {
  if (SHARED.includes(stage))
    throw new Blocked(`goldens drop never deletes ${stage}`)
  const recordBytes = await client.get(promotionKey(stage))
  if (recordBytes == null)
    throw new Blocked(
      `goldens/${stage}/ was never promoted (no ${promotionKey(stage)}); it is kept`
    )
  const record = JSON.parse(recordBytes.toString('utf8'))
  const at = Date.parse(record.at)
  const objects = await client.list(`goldens/${stage}/`)
  const newer = objects.filter(row => row.lastModified > at)
  if (newer.length > 0)
    throw new Blocked(
      `goldens/${stage}/ holds ${newer.length} object(s) newer than its promotion at ${record.at}; kept: ${newer.map(row => row.key).join(', ')}`
    )
  for (const row of objects) await client.remove(row.key)
  say(
    `dropped goldens/${stage}/ (${objects.length} object(s)), promoted to ${record.to} at ${record.at}`
  )
  return objects.length
}

// ---- Moving the old store in, and pins from a manifest -------------------------------

/** A manifest's goldens, key to hash: `{ goldens: { <goldenKey>: { sha256 } } }`. */
export function readManifest(file) {
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  return Object.entries(manifest.goldens ?? {}).map(([goldenKey, row]) => ({
    goldenKey,
    sha: row.sha256
  }))
}

/**
 * Reads a golden from the old store's git history, `master` first then its
 * dated branches, as TeamStation's goldens.ts did; undefined when none has it.
 */
export function storeHistoryReader(store, run = spawnSync) {
  return sha => {
    const listed = run(
      'git',
      [
        '-C',
        store,
        'for-each-ref',
        '--format=%(refname:short)',
        'refs/remotes/origin/master',
        'refs/remotes/origin/master.*'
      ],
      { encoding: 'utf8' }
    )
    const refs = String(listed.stdout ?? '')
      .split('\n')
      .filter(Boolean)
    for (const ref of refs) {
      const shown = run(
        'git',
        ['-C', store, 'show', `${ref}:${sha.slice(0, 2)}/${sha}.png`],
        { maxBuffer: 64 * 1024 * 1024 }
      )
      if (shown.status === 0) return shown.stdout
    }
    return undefined
  }
}

/** A store file's bytes: `<store>/<aa>/<sha>.png` in its working tree, or from its history through `readBlob`. */
function storeBytes(store, sha, readBlob) {
  const file = join(store, sha.slice(0, 2), `${sha}.png`)
  if (existsSync(file)) return readFileSync(file)
  return readBlob?.(sha)
}

/**
 * Uploads each manifest entry from the old store as
 * `<goldenKey>.<sha256>.png` into the stage, rereading each hash after the
 * upload. A store file whose bytes do not match its manifest hash is
 * refused, named, before anything is written. A rerun uploads nothing new.
 */
export async function importStore(
  client,
  { store, manifest, to, suite, readBlob, say = () => {} }
) {
  const entries = readManifest(manifest)
  const files = []
  const bad = []
  for (const entry of entries) {
    const bytes = storeBytes(store, entry.sha, readBlob)
    if (bytes == null || sha256Of(bytes) !== entry.sha)
      bad.push(entry.goldenKey)
    else files.push({ ...entry, bytes })
  }
  if (bad.length > 0)
    throw new Blocked(
      `the store's bytes do not match the manifest for ${bad.join(', ')}; nothing was uploaded`
    )
  let uploaded = 0
  for (const { goldenKey, sha, bytes } of files) {
    const target = objectKey(to, suite.directory, goldenKey, sha)
    const there = await client.get(target)
    if (there != null && sha256Of(there) === sha) {
      say(`already there: ${target}`)
      continue
    }
    await client.put(target, bytes)
    const reread = await client.get(target)
    if (reread == null || sha256Of(reread) !== sha)
      throw new HarnessFault(`${target} did not read back as ${sha}`)
    say(`uploaded ${target}, reread ${sha}`)
    uploaded++
  }
  say(
    `${entries.length} golden(s) in the manifest, ${uploaded} uploaded to goldens/${to}/${suite.directory}/`
  )
  return { total: entries.length, uploaded }
}

/** Writes a pin file in the checkout for every manifest entry; the manifest is the caller's to delete. */
export function writePins({ manifest, checkout, suite, say = () => {} }) {
  const entries = readManifest(manifest)
  for (const { goldenKey, sha } of entries)
    writePin(checkout, suite, goldenKey, sha)
  say(
    `wrote ${entries.length} pin file(s) under ${join('e2e', 'goldens', suite.directory)}; ${manifest} is left for the caller to delete`
  )
  return entries.length
}

// ---- Prune ----------------------------------------------------------------------------

/**
 * Deletes the objects in master and develop that no pin of the given pin
 * sets names, listing them first. `pinned` is a Set of `<goldenKey>.<sha>`.
 */
export async function pruneShared(
  client,
  { suite, pinned, dryRun = false, say = () => {} }
) {
  const doomed = []
  for (const stage of SHARED) {
    for (const row of await client.list(
      `goldens/${stage}/${suite.directory}/`
    )) {
      const parsed = parseObjectKey(row.key, stage, suite.directory)
      if (parsed != null && !pinned.has(`${parsed.goldenKey}.${parsed.sha}`))
        doomed.push(row.key)
    }
  }
  say(
    doomed.length === 0
      ? 'every golden in master and develop is pinned: nothing to prune'
      : `no pin names ${doomed.length} object(s):\n${doomed.map(key => `  ${key}`).join('\n')}`
  )
  if (!dryRun) for (const key of doomed) await client.remove(key)
  if (!dryRun && doomed.length > 0) say(`deleted ${doomed.length} object(s)`)
  return doomed
}

/**
 * Every `<goldenKey>.<sha>` the suite pins at the commits prune keeps: the
 * tips of origin/master and origin/develop, their last 50 first-parent
 * commits, and the tip of every other origin branch, read with git from
 * the TeamStation checkout.
 */
export async function pinnedAtRefs({ checkout, suite, exec }) {
  const git = async args => {
    const got = await exec('git', ['-C', checkout, ...args])
    if (got.code !== 0)
      throw new HarnessFault(
        `git ${args.join(' ')} failed: ${got.stderr.trim()}`
      )
    return got.stdout
  }
  const commits = new Set()
  for (const ref of ['origin/master', 'origin/develop']) {
    for (const sha of (
      await git(['rev-list', '--first-parent', '-n', '50', ref])
    )
      .split('\n')
      .filter(Boolean))
      commits.add(sha)
  }
  for (const sha of (
    await git(['for-each-ref', '--format=%(objectname)', 'refs/remotes/origin'])
  )
    .split('\n')
    .filter(Boolean))
    commits.add(sha)
  const root = `e2e/goldens/${suite.directory}/`
  const blobs = new Map()
  for (const commit of commits) {
    const listed = await git(['ls-tree', '-r', commit, '--', root])
    for (const line of listed.split('\n').filter(Boolean)) {
      const [meta, path] = line.split('\t')
      if (!path.endsWith('.sha256')) continue
      blobs.set(
        `${meta.split(' ')[2]} ${path.slice(root.length).replace(/\.sha256$/, '')}`,
        true
      )
    }
  }
  const pinned = new Set()
  for (const pair of blobs.keys()) {
    const [blob, goldenKey] = [
      pair.slice(0, pair.indexOf(' ')),
      pair.slice(pair.indexOf(' ') + 1)
    ]
    const sha = (await git(['cat-file', 'blob', blob])).trim()
    pinned.add(`${goldenKey}.${sha}`)
  }
  return { pinned, commits: commits.size }
}
