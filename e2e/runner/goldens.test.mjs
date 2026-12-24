import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  acceptGoldens,
  chainOf,
  checkAccept,
  dropStage,
  goldenRows,
  GOLDENS_GAP,
  importStore,
  isMeshPin,
  mergeStages,
  MISSING_SUFFIX,
  noMeshPinNote,
  objectKey,
  parseObjectKey,
  pinFile,
  pinFitsRow,
  pinnedAtRefs,
  pinsForRow,
  pinsUnder,
  prefetch,
  pruneShared,
  readSuite,
  scenarioPrefix,
  sha256Of,
  spaceClient,
  stageOf,
  storeHistoryReader,
  writePins
} from './goldens.mjs'
import { fakeSpace } from './test/fakes.mjs'

const KEY = {
  accessKey: 'TESTACCESSKEY0001',
  secretKey: 'test-secret-key-never-printed'
}
const SUITE = {
  directory: 'teamstation',
  parents: { develop: ['master'], '*': ['develop', 'master'] }
}
const PREFIX = scenarioPrefix(
  'app-shell/lists/list-screens',
  'location-row-desktop'
)
const GOLDEN = `${PREFIX}videos-list/web-chromium@chromium-1440x900-128`
const png = text => Buffer.from(`PNG ${text}`)

describe('goldens on the testing Space', () => {
  let dir
  let checkout
  let space
  let client
  let clock
  let said

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'goldens-'))
    checkout = join(dir, 'ts')
    mkdirSync(join(checkout, 'e2e'), { recursive: true })
    writeFileSync(join(checkout, 'e2e', 'goldens.json'), JSON.stringify(SUITE))
    clock = 1_000_000
    space = fakeSpace({ clock: () => clock })
    client = spaceClient({ key: KEY, fetchFn: space.fetchFn })
    said = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const pin = (goldenKey, bytes) => {
    const file = pinFile(checkout, SUITE, goldenKey)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${sha256Of(bytes)}\n`)
  }
  const store = (stage, goldenKey, bytes) =>
    space.objects.set(
      objectKey(stage, 'teamstation', goldenKey, sha256Of(bytes)),
      { bytes, at: clock }
    )
  const say = line => said.push(line)

  it('maps a branch to its stage and each stage to its chain', () => {
    assert.equal(stageOf('paul/newFeature'), 'paul_newFeature')
    assert.equal(stageOf('develop'), 'develop')
    assert.deepEqual(chainOf(SUITE, 'paul_newFeature'), [
      'paul_newFeature',
      'develop',
      'master'
    ])
    assert.deepEqual(chainOf(SUITE, 'develop'), ['develop', 'master'])
    assert.deepEqual(chainOf(SUITE, 'master'), ['master'])
    assert.deepEqual(readSuite(checkout), SUITE)
    writeFileSync(
      join(checkout, 'e2e', 'goldens.json'),
      '{"directory":"../x","parents":{}}'
    )
    assert.throws(() => readSuite(checkout), /names no suite directory/)
    writeFileSync(join(checkout, 'e2e', 'goldens.json'), 'nope')
    assert.throws(() => readSuite(checkout), /missing or not JSON/)
    assert.deepEqual(
      parseObjectKey(
        objectKey('develop', 'teamstation', GOLDEN, 'a'.repeat(64)),
        'develop',
        'teamstation'
      ),
      { goldenKey: GOLDEN, sha: 'a'.repeat(64) }
    )
    assert.equal(
      parseObjectKey(
        'goldens/develop/teamstation/x.png',
        'develop',
        'teamstation'
      ),
      undefined
    )
    assert.equal(
      parseObjectKey('corpus/x', 'develop', 'teamstation'),
      undefined
    )
  })

  it('resolves each pin down the chain by its hash, a branch over develop over master, into a folder', async () => {
    const a = png('a')
    const b = png('b')
    const c = png('c')
    const keyB = `${PREFIX}other/web-chromium@chromium-1440x900-128`
    const keyC = `${PREFIX}third/web-chromium@chromium-1440x900-128`
    pin(GOLDEN, a)
    pin(keyB, b)
    pin(keyC, c)
    // A pin elsewhere is not this scenario's.
    pin('other/spec#s/x/web', png('elsewhere'))
    store('paul_newFeature', GOLDEN, a)
    store('develop', GOLDEN, png('stale'))
    store('develop', keyB, b)
    store('master', keyB, png('older'))
    store('master', keyC, c)
    const into = join(dir, 'in')
    const got = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_newFeature',
      prefix: PREFIX,
      dir: into,
      say
    })
    assert.deepEqual(
      got.fetched.map(row => [row.goldenKey, row.stage]).sort(),
      [
        [GOLDEN, 'paul_newFeature'],
        [keyB, 'develop'],
        [keyC, 'master']
      ].sort()
    )
    assert.deepEqual(readFileSync(join(into, `${GOLDEN}.png`)), a)
    assert.deepEqual(readFileSync(join(into, `${keyC}.png`)), c)
    assert.equal(existsSync(join(into, 'other')), false)
    assert.match(
      said.at(-1),
      /goldens: 3 under app-shell\/lists\/list-screens#location-row-desktop\//
    )
  })

  it('G7 golden rows: a scenario with a pin of the mesh class, or every scenario of a run that accepts goldens; none in a checkout with no goldens.json', () => {
    const scenarioId = PREFIX.slice(0, -1)
    const rows = goldenRows(checkout)
    assert.equal(rows(scenarioId), false)
    assert.equal(noMeshPinNote(checkout, SUITE, scenarioId), null)
    // A pin of another class only (a Mac's, here): no golden row, and the note says why its captures end unbaselined.
    const mac = `${PREFIX}videos-list/web-chromium@chromium-1280x800-153-mac`
    pin(GOLDEN, png('a'))
    pin(mac, png('m'))
    assert.equal(rows(scenarioId), false)
    assert.equal(
      noMeshPinNote(checkout, SUITE, scenarioId),
      `goldens: ${scenarioId} has no -mesh pin (only chromium-1280x800-153-mac, chromium-1440x900-128), so it is no golden row: it leases any Chromium build and its captures are unbaselined`
    )
    // A mesh pin, of any build and with or without the GPU suffix, makes it one.
    assert.deepEqual(
      [
        `${PREFIX}a/web-chromium@chromium-1280x900-158-mesh`,
        `${PREFIX}a/web-chromium@chromium-1280x800-159-mesh-gpu`,
        mac,
        GOLDEN,
        `${PREFIX}a/web-chromium@chromium-1280x900-158-meshy`
      ].map(isMeshPin),
      [true, true, false, false, false]
    )
    pin(
      `${PREFIX}videos-list/web-chromium@chromium-1280x800-159-mesh-gpu`,
      png('g')
    )
    assert.equal(goldenRows(checkout)(scenarioId), true)
    // A scenario whose name only starts like the pinned one's has no pin.
    assert.equal(rows(`${scenarioId}-other`), false)
    assert.equal(
      goldenRows(checkout, { accept: ['x/y#z/first'] })('a/b/c#d'),
      true
    )
    assert.equal(goldenRows(join(dir, 'nowhere'))(scenarioId), false)
  })

  it('keeps only the pins a row compares against: its own surface, and for a mesh browser the mesh class at the golden build', () => {
    const at = cls => `${PREFIX}first/web-chromium@${cls}`
    const mesh = { surface: 'web-chromium', meshBuild: '158' }
    assert.deepEqual(
      [
        at('chromium-1280x900-158-mesh'),
        at('chromium-1280x900-158-mesh-gpu'),
        at('chromium-1280x900-158-mac'),
        at('chromium-1280x900-158'),
        at('chromium-1280x900-159-mesh'),
        at('chromium-1280x900-158-meshy'),
        `${PREFIX}first/ios-app@ios-device-1179x2556-26`,
        `${PREFIX}first/noclass`
      ].map(key => pinFitsRow(key, mesh)),
      [true, true, false, false, false, false, false, false]
    )
    // The row's GPU class, known before the lease: a generic row keeps only plain -mesh, a row with features only -mesh-gpu.
    const classes = [
      at('chromium-1280x900-158-mesh'),
      at('chromium-1280x900-158-mesh-gpu'),
      at('chromium-1280x900-159-mesh-gpu')
    ]
    assert.deepEqual(
      classes.map(key => pinFitsRow(key, { ...mesh, meshGpu: false })),
      [true, false, false]
    )
    assert.deepEqual(
      classes.map(key => pinFitsRow(key, { ...mesh, meshGpu: true })),
      [false, true, false]
    )
    // A device row keeps every class of its own surface.
    assert.equal(
      pinFitsRow(`${PREFIX}first/ios-app@ios-device-1179x2556-26`, {
        surface: 'ios-app'
      }),
      true
    )
    assert.equal(
      pinFitsRow(at('chromium-1280x900-158-mac'), { surface: 'ios-app' }),
      false
    )
    // No row given: every pin, as before.
    assert.equal(pinFitsRow(at('chromium-1280x900-158-mac')), true)
    assert.equal(pinFitsRow(`${PREFIX}first/noclass`), true)
  })

  it("takes the nearest older build's pin for a screen with none at the row's build, of the row's own class only, and none beside one of the build itself", () => {
    const at = (checkpoint, browserClass) =>
      `${PREFIX}${checkpoint}/web-chromium@${browserClass}`
    const keys = [
      at('both', 'chromium-1280x900-158-mesh'),
      at('both', 'chromium-1280x900-159-mesh'),
      at('older', 'chromium-1280x900-99-mesh'),
      at('older', 'chromium-1280x900-157-mesh'),
      at('older', 'chromium-1280x900-158-mesh'),
      at('older', 'chromium-1280x900-160-mesh'),
      at('older', 'chromium-1280x900-158-mac'),
      at('older', 'chromium-1280x900-158-mesh-gpu'),
      at('older', 'chromium-390x844-157-mesh'),
      `${PREFIX}older/web-chrome-android@chromium-1280x900-158-mesh`
    ]
    const row = { surface: 'web-chromium', meshBuild: '159', meshGpu: false }
    assert.deepEqual(
      [...pinsForRow(keys, row)].sort(),
      [
        at('both', 'chromium-1280x900-159-mesh'),
        at('older', 'chromium-1280x900-158-mesh'),
        at('older', 'chromium-390x844-157-mesh')
      ].sort()
    )
    assert.deepEqual(
      [...pinsForRow(keys, { ...row, meshGpu: true })],
      [at('older', 'chromium-1280x900-158-mesh-gpu')]
    )
    // A row no mesh browser serves takes what fits it, and nothing older.
    const phone = `${PREFIX}older/ios-app@ios-device-1179x2556-26`
    assert.deepEqual(
      [...pinsForRow([...keys, phone], { surface: 'ios-app' })],
      [phone]
    )
  })

  it("fetches only the pins keep takes, so another class's pin with no stored object blocks nothing", async () => {
    const meshKey = `${PREFIX}first/web-chromium@chromium-1280x900-158-mesh`
    const macKey = `${PREFIX}first/web-chromium@chromium-1280x900-158-mac`
    const bytes = png('mesh')
    pin(meshKey, bytes)
    pin(macKey, png('never imported'))
    store('develop', meshKey, bytes)
    const into = join(dir, 'in')
    const got = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: into,
      keep: key =>
        pinFitsRow(key, { surface: 'web-chromium', meshBuild: '158' }),
      say
    })
    assert.deepEqual(
      got.fetched.map(row => [row.goldenKey, row.stage]),
      [[meshKey, 'develop']]
    )
    assert.deepEqual(readFileSync(join(into, `${meshKey}.png`)), bytes)
    assert.equal(existsSync(join(into, `${macKey}.png`)), false)
    // Neither a marker: a pin keep drops is never read.
    assert.equal(existsSync(join(into, `${macKey}.missing`)), false)
    assert.deepEqual(got.missing, [])
  })

  it('marks a kept pin no stage holds as missing and goes on, so a missing pin of a class the row never compares blocks nothing', async () => {
    // Develop's broken phone pin: an iOS 26 class, where every pool iPhone runs iOS 27.
    const unused = `${PREFIX}notice/ios-app@ios-device-393x852-26`
    const used = `${PREFIX}notice/ios-app@ios-device-393x852-27`
    const bytes = png('ios 27')
    pin(unused, png('never imported'))
    pin(used, bytes)
    store('develop', used, bytes)
    const into = join(dir, 'in')
    const got = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: into,
      keep: key => pinFitsRow(key, { surface: 'ios-app' }),
      say
    })
    assert.deepEqual(
      got.fetched.map(row => row.goldenKey),
      [used]
    )
    assert.deepEqual(readFileSync(join(into, `${used}.png`)), bytes)
    const reason = `${GOLDENS_GAP}: golden ${unused} is pinned at ${sha256Of(png('never imported'))}, which no stage of paul_x > develop > master holds; import the pinned goldens into the testing Space`
    assert.deepEqual(
      got.missing.map(row => [row.goldenKey, row.reason]),
      [[unused, reason]]
    )
    assert.equal(
      readFileSync(join(into, `${unused}${MISSING_SUFFIX}`), 'utf8'),
      `${reason}\n`
    )
    assert.equal(existsSync(join(into, `${unused}.png`)), false)
    assert.ok(
      said.includes(
        `goldens: ${unused} has no stored object in any stage; a compare against it is Blocked ${GOLDENS_GAP}`
      ),
      said.join('\n')
    )
  })

  it('downloads nothing for a scenario with no pin files', async () => {
    const got = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'develop',
      prefix: PREFIX,
      dir: join(dir, 'in'),
      say
    })
    assert.deepEqual(got.fetched, [])
    assert.deepEqual(space.calls, [])
    assert.match(said.at(-1), /no pinned goldens/)
  })

  it('marks a hash in no stage as a setup gap (goldens not imported), and refuses bytes that do not match their pin', async () => {
    pin(GOLDEN, png('a'))
    const marked = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: join(dir, 'in'),
      say
    })
    assert.deepEqual(marked.fetched, [])
    assert.equal(
      readFileSync(join(dir, 'in', `${GOLDEN}${MISSING_SUFFIX}`), 'utf8'),
      `${GOLDENS_GAP}: golden ${GOLDEN} is pinned at ${sha256Of(png('a'))}, which no stage of paul_x > develop > master holds; import the pinned goldens into the testing Space\n`
    )
    assert.ok(said.includes(`goldens: 0 under ${PREFIX}`), said.join('\n'))
    space.objects.set(
      objectKey('develop', 'teamstation', GOLDEN, sha256Of(png('a'))),
      { bytes: png('tampered'), at: clock }
    )
    await assert.rejects(
      prefetch(client, {
        checkout,
        suite: SUITE,
        stage: 'paul_x',
        prefix: PREFIX,
        dir: join(dir, 'in')
      }),
      /do not match its pin .*refused/
    )
    writeFileSync(pinFile(checkout, SUITE, GOLDEN), 'not a hash\n')
    assert.throws(() => pinsUnder(checkout, SUITE, PREFIX), /holds no SHA-256/)
  })

  it('clears the setup-gap marker when a rerun into the same directory fetches the golden after it was imported', async () => {
    const bytes = png('imported later')
    pin(GOLDEN, bytes)
    const into = join(dir, 'in')
    const marker = join(into, `${GOLDEN}${MISSING_SUFFIX}`)
    const first = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: into
    })
    assert.deepEqual(
      first.missing.map(row => row.goldenKey),
      [GOLDEN]
    )
    assert.equal(existsSync(marker), true)
    space.objects.set(
      objectKey('develop', 'teamstation', GOLDEN, sha256Of(bytes)),
      { bytes, at: clock }
    )
    const second = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: into
    })
    assert.deepEqual(second.missing, [])
    assert.deepEqual(
      second.fetched.map(row => row.goldenKey),
      [GOLDEN]
    )
    assert.deepEqual(readFileSync(join(into, `${GOLDEN}.png`)), bytes)
    assert.equal(existsSync(marker), false)
  })

  it("clears the scenario's markers from an earlier run into the same directory when its pin is deleted, keeping another scenario's", async () => {
    pin(GOLDEN, png('re-baselined'))
    const into = join(dir, 'in')
    const marker = join(into, `${GOLDEN}${MISSING_SUFFIX}`)
    const other = join(
      into,
      'other#scenario',
      `shot/web-chromium@x${MISSING_SUFFIX}`
    )
    mkdirSync(dirname(other), { recursive: true })
    writeFileSync(other, 'another scenario\n')
    const first = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: into
    })
    assert.deepEqual(
      first.missing.map(row => row.goldenKey),
      [GOLDEN]
    )
    assert.equal(existsSync(marker), true)
    rmSync(pinFile(checkout, SUITE, GOLDEN))
    const second = await prefetch(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      dir: into
    })
    assert.deepEqual(second.missing, [])
    assert.equal(existsSync(marker), false)
    assert.equal(existsSync(other), true)
  })

  it("uploads accepted candidates only into the run's stage, rereads them, rewrites their pins, and writes the before and after pair", async () => {
    const old = png('before')
    pin(GOLDEN, old)
    const goldensDir = join(dir, 'in')
    mkdirSync(dirname(join(goldensDir, `${GOLDEN}.png`)), { recursive: true })
    writeFileSync(join(goldensDir, `${GOLDEN}.png`), old)
    const runDir = join(dir, 'run')
    const candidate = png('after')
    const missingKey = `${PREFIX}not-accepted/web-chromium@chromium-1440x900-128`
    for (const [key, bytes] of [
      [GOLDEN, candidate],
      [missingKey, png('m')]
    ]) {
      mkdirSync(dirname(join(runDir, 'goldens-out', `${key}.png`)), {
        recursive: true
      })
      writeFileSync(join(runDir, 'goldens-out', `${key}.png`), bytes)
    }
    const result = { goldens: { differs: [GOLDEN], missing: [missingKey] } }
    const artifacts = join(dir, 'artifacts')
    const accepted = await acceptGoldens(client, {
      checkout,
      suite: SUITE,
      stage: 'paul_e2eInfraSplit',
      prefix: PREFIX,
      runDir,
      goldensDir,
      result,
      accept: ['videos-list', 'never-ran'],
      artifacts,
      say
    })
    assert.deepEqual(accepted, [
      { goldenKey: GOLDEN, sha: sha256Of(candidate), before: sha256Of(old) }
    ])
    assert.deepEqual(
      [...space.objects.keys()],
      [
        objectKey(
          'paul_e2eInfraSplit',
          'teamstation',
          GOLDEN,
          sha256Of(candidate)
        )
      ]
    )
    assert.ok(
      space
        .writes()
        .every(call =>
          call.path.startsWith(
            'testing-bucket/goldens/paul_e2eInfraSplit/teamstation/'
          )
        )
    )
    assert.equal(
      readFileSync(pinFile(checkout, SUITE, GOLDEN), 'utf8'),
      `${sha256Of(candidate)}\n`
    )
    const name = GOLDEN.replace(/[^A-Za-z0-9._-]+/g, '_')
    assert.deepEqual(readFileSync(join(artifacts, `${name}.before.png`)), old)
    assert.deepEqual(
      readFileSync(join(artifacts, `${name}.after.png`)),
      candidate
    )
    assert.ok(
      said.some(line => line.includes('nothing to accept for never-ran'))
    )
    // The anonymous listing was asked before the first write, and answered no.
    assert.deepEqual(space.calls[0], {
      method: 'GET',
      path: 'testing-bucket',
      query: '?list-type=2&max-keys=1',
      signed: false
    })
    // A missing candidate is a harness error.
    await assert.rejects(
      acceptGoldens(client, {
        checkout,
        suite: SUITE,
        stage: 's',
        prefix: PREFIX,
        runDir: join(dir, 'empty'),
        result: { goldens: { differs: [GOLDEN], missing: [] } },
        accept: ['videos-list']
      }),
      /no candidate for/
    )
  })

  it('never accepts into develop or master', () => {
    assert.throws(
      () => checkAccept('develop', { accept: ['x'] }),
      /never develop/
    )
    assert.throws(
      () => checkAccept('master', { accept: ['x'] }),
      /never master/
    )
    assert.doesNotThrow(() => checkAccept('develop', { accept: [] }))
    assert.doesNotThrow(() => checkAccept('paul_x', { accept: ['x'] }))
  })

  it('refuses to write to a bucket that answers an anonymous listing', async () => {
    const open = fakeSpace({ isPublic: true })
    const exposed = spaceClient({ key: KEY, fetchFn: open.fetchFn })
    assert.equal(await exposed.anonymousListing(), 200)
    await assert.rejects(
      exposed.put('goldens/x/y.png', png('x')),
      /answers an anonymous listing; nothing is written/
    )
    assert.equal(open.objects.size, 0)
    assert.equal(await client.anonymousListing(), 403)
    assert.throws(
      () => spaceClient({ key: undefined }),
      /the caller supplied no testingSpace/
    )
  })

  it('merges a stage: copies, empties the source, records the promotion, and does nothing more when run again', async () => {
    store('paul_x', GOLDEN, png('a'))
    store('paul_x', `${PREFIX}b/w`, png('b'))
    store('paul_x', `${PREFIX}c/w`, png('c'))
    store('develop', `${PREFIX}b/w`, png('b'))
    const at = new Date('2026-11-26T20:00:00Z')
    const record = await mergeStages(client, {
      from: 'paul_x',
      to: 'develop',
      now: () => at,
      say
    })
    assert.deepEqual(record, {
      from: 'paul_x',
      to: 'develop',
      objects: 3,
      copied: 2,
      at: at.toISOString()
    })
    assert.deepEqual(
      [...space.objects.keys()].filter(key =>
        key.startsWith('goldens/paul_x/')
      ),
      []
    )
    assert.equal(
      [...space.objects.keys()].filter(key =>
        key.startsWith('goldens/develop/')
      ).length,
      3
    )
    assert.deepEqual(
      JSON.parse(space.objects.get('promotions/paul_x.json').bytes),
      record
    )
    // An idempotent rerun, and an empty source: nothing to copy, the record written again.
    const again = await mergeStages(client, {
      from: 'paul_x',
      to: 'develop',
      now: () => at,
      say
    })
    assert.deepEqual([again.objects, again.copied], [0, 0])
    assert.match(
      said.at(-1),
      /empty: nothing to promote; recorded promotions\/paul_x\.json/
    )
    const none = await mergeStages(client, {
      from: 'never_used',
      to: 'develop',
      now: () => at
    })
    assert.equal(none.objects, 0)
    assert.ok(space.objects.has('promotions/never_used.json'))
    await assert.rejects(
      mergeStages(client, { from: 'develop', to: 'develop' }),
      /two different stages/
    )
  })

  it('drops a stage only after a promotion recorded it and nothing in it is newer, and never develop or master', async () => {
    await assert.rejects(
      dropStage(client, { stage: 'develop' }),
      /never deletes develop/
    )
    await assert.rejects(
      dropStage(client, { stage: 'master' }),
      /never deletes master/
    )
    store('paul_x', GOLDEN, png('a'))
    await assert.rejects(
      dropStage(client, { stage: 'paul_x' }),
      /was never promoted \(no promotions\/paul_x\.json\); it is kept/
    )
    await mergeStages(client, {
      from: 'paul_x',
      to: 'develop',
      now: () => new Date(clock)
    })
    // An upload after the promotion: kept, and named.
    clock += 60_000
    store('paul_x', `${PREFIX}late/w`, png('late'))
    await assert.rejects(dropStage(client, { stage: 'paul_x' }), error => {
      assert.match(
        error.message,
        /holds 1 object\(s\) newer than its promotion/
      )
      assert.ok(
        error.message.includes(`goldens/paul_x/teamstation/${PREFIX}late/w.`)
      )
      return true
    })
    await mergeStages(client, {
      from: 'paul_x',
      to: 'develop',
      now: () => new Date(clock)
    })
    assert.equal(await dropStage(client, { stage: 'paul_x', say }), 0)
    assert.match(said.at(-1), /dropped goldens\/paul_x\//)
  })

  it('imports the old store: each entry by its hash, reread after upload; a bad store file is refused and named; a rerun uploads nothing', async () => {
    const storeDir = join(dir, 'store')
    const one = png('one')
    const two = png('two')
    mkdirSync(join(storeDir, sha256Of(one).slice(0, 2)), { recursive: true })
    writeFileSync(
      join(storeDir, sha256Of(one).slice(0, 2), `${sha256Of(one)}.png`),
      one
    )
    const manifest = join(checkout, 'e2e', 'goldens', 'manifest.json')
    mkdirSync(dirname(manifest), { recursive: true })
    const entries = {
      [GOLDEN]: { sha256: sha256Of(one), size: one.length, masks: [] },
      [`${PREFIX}two/w`]: { sha256: sha256Of(two), size: two.length, masks: [] }
    }
    writeFileSync(manifest, JSON.stringify({ goldens: entries }))
    // The second is in the store's history only.
    const fromHistory = sha => (sha === sha256Of(two) ? two : undefined)
    const first = await importStore(client, {
      store: storeDir,
      manifest,
      to: 'develop',
      suite: SUITE,
      readBlob: fromHistory,
      say
    })
    assert.deepEqual(first, { total: 2, uploaded: 2 })
    assert.deepEqual(
      space.objects.get(
        objectKey('develop', 'teamstation', GOLDEN, sha256Of(one))
      ).bytes,
      one
    )
    assert.ok(
      said.some(
        line =>
          line ===
          `uploaded ${objectKey('develop', 'teamstation', GOLDEN, sha256Of(one))}, reread ${sha256Of(one)}`
      )
    )
    const writes = space.writes().length
    assert.deepEqual(
      await importStore(client, {
        store: storeDir,
        manifest,
        to: 'develop',
        suite: SUITE,
        readBlob: fromHistory
      }),
      { total: 2, uploaded: 0 }
    )
    assert.equal(space.writes().length, writes)
    // A store file that is not what the manifest says.
    writeFileSync(
      join(storeDir, sha256Of(one).slice(0, 2), `${sha256Of(one)}.png`),
      png('corrupt')
    )
    await assert.rejects(
      importStore(client, {
        store: storeDir,
        manifest,
        to: 'other',
        suite: SUITE
      }),
      error => {
        assert.match(
          error.message,
          new RegExp(
            `do not match the manifest for .*${PREFIX.replace(/[#/]/g, '.')}`
          )
        )
        return true
      }
    )
    assert.equal(
      [...space.objects.keys()].some(key => key.startsWith('goldens/other/')),
      false
    )
  })

  it('reads the old store from its git history, master first', () => {
    const asked = []
    const run = (cmd, args) => {
      asked.push(args.slice(2).join(' '))
      if (args[2] === 'for-each-ref')
        return { stdout: 'origin/master\norigin/master.2026\n' }
      return args[3] === `origin/master.2026:ab/${'ab'.repeat(32)}.png`
        ? { status: 0, stdout: Buffer.from('x') }
        : { status: 128, stdout: Buffer.alloc(0) }
    }
    assert.deepEqual(
      storeHistoryReader('/store', run)('ab'.repeat(32)),
      Buffer.from('x')
    )
    assert.equal(storeHistoryReader('/store', run)('cd'.repeat(32)), undefined)
    assert.ok(asked[1].startsWith('show origin/master:'))
  })

  it('writes a pin file for every manifest entry, leaving the manifest', () => {
    const manifest = join(dir, 'manifest.json')
    writeFileSync(
      manifest,
      JSON.stringify({
        goldens: {
          [GOLDEN]: { sha256: 'a'.repeat(64) },
          'x/y#z/c/d': { sha256: 'b'.repeat(64) }
        }
      })
    )
    assert.equal(writePins({ manifest, checkout, suite: SUITE, say }), 2)
    assert.equal(
      readFileSync(
        join(checkout, 'e2e', 'goldens', 'teamstation', `${GOLDEN}.sha256`),
        'utf8'
      ),
      `${'a'.repeat(64)}\n`
    )
    assert.deepEqual(
      pinsUnder(checkout, SUITE).map(row => row.goldenKey),
      [GOLDEN, 'x/y#z/c/d']
    )
    assert.ok(existsSync(manifest))
    assert.match(said.at(-1), /left for the caller to delete/)
  })

  it('prunes what no listed ref pins in master and develop, listing it before it deletes', async () => {
    store('master', GOLDEN, png('kept'))
    store('develop', GOLDEN, png('stale'))
    store('develop', `${PREFIX}x/w`, png('kept2'))
    store('paul_x', GOLDEN, png('branch stage, never pruned'))
    const pinned = new Set([
      `${GOLDEN}.${sha256Of(png('kept'))}`,
      `${PREFIX}x/w.${sha256Of(png('kept2'))}`
    ])
    const listed = await pruneShared(client, {
      suite: SUITE,
      pinned,
      dryRun: true,
      say
    })
    assert.deepEqual(listed, [
      objectKey('develop', 'teamstation', GOLDEN, sha256Of(png('stale')))
    ])
    assert.ok(space.objects.has(listed[0]))
    assert.ok(said.at(-1).includes(listed[0]))
    await pruneShared(client, { suite: SUITE, pinned, say })
    assert.equal(space.objects.has(listed[0]), false)
    assert.equal(space.objects.size, 3)
    assert.deepEqual(
      await pruneShared(client, { suite: SUITE, pinned, say }),
      []
    )
    assert.match(said.at(-1), /nothing to prune/)
  })

  it('reads the pins of the refs prune keeps from git', async () => {
    const runs = []
    const exec = async (file, args) => {
      runs.push(args.slice(2).join(' '))
      const [command] = args.slice(2)
      if (command === 'rev-list')
        return {
          code: 0,
          stdout: args.includes('origin/master') ? 'm1\nm2\n' : 'd1\n',
          stderr: ''
        }
      if (command === 'for-each-ref')
        return { code: 0, stdout: 'b1\nm1\n', stderr: '' }
      if (command === 'ls-tree')
        return {
          code: 0,
          stdout: `100644 blob blob${args[4]}\te2e/goldens/teamstation/${GOLDEN}.sha256\n100644 blob other\te2e/goldens/teamstation/README.md\n`,
          stderr: ''
        }
      if (command === 'cat-file')
        return {
          code: 0,
          stdout: `${args.at(-1).replace('blob', '').padEnd(64, '0')}\n`,
          stderr: ''
        }
      return { code: 1, stdout: '', stderr: 'unknown' }
    }
    const { pinned, commits } = await pinnedAtRefs({
      checkout,
      suite: SUITE,
      exec
    })
    assert.equal(commits, 4)
    assert.ok(pinned.has(`${GOLDEN}.${'m1'.padEnd(64, '0')}`))
    assert.ok(runs.includes('rev-list --first-parent -n 50 origin/develop'))
    await assert.rejects(
      pinnedAtRefs({
        checkout,
        suite: SUITE,
        exec: async () => ({ code: 128, stdout: '', stderr: 'no such ref' })
      }),
      /git rev-list .* failed: no such ref/
    )
  })

  it('lists every page of a prefix, and prints no key', async () => {
    for (let i = 0; i < 5; i++)
      store('develop', `${PREFIX}p${i}/w`, png(String(i)))
    const rows = await client.list('goldens/develop/')
    assert.equal(rows.length, 5)
    assert.ok(
      rows.every(row => row.size > 0 && Number.isFinite(row.lastModified))
    )
    assert.equal(
      await client.exists(
        objectKey('develop', 'teamstation', `${PREFIX}p0/w`, sha256Of(png('0')))
      ),
      true
    )
    assert.equal(await client.exists('goldens/none.png'), false)
    await client.remove('goldens/none.png')
    for (const line of said) {
      assert.ok(!line.includes(KEY.secretKey))
      assert.ok(!line.includes(KEY.accessKey))
    }
    const failing = spaceClient({
      key: KEY,
      fetchFn: async () => new Response('', { status: 500 })
    })
    await assert.rejects(failing.list('x'), /answered 500 to listing x/)
  })
})
