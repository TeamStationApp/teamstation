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

import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import { statusFromCheckpoints } from './checkpoint'
import {
  browserClassOf,
  goldenKey,
  goldenPinPath,
  olderChromiumGolden,
  readGoldenSuite
} from './goldens'
import { ROOT } from './manifest'
import { BlockedError } from './result'
import {
  androidStatusBarBox,
  compareGoldenInDir,
  type GoldenOptions,
  goldensOf,
  goldensOlderPath,
  goldensOutPath,
  iosStatusBarBox,
  MISSING_GOLDEN
} from './visual'

const KEY =
  'app-shell/lists/list-screens#row/videos-list/web-chromium@chromium-1440x900-128'

/** A device whose screenshot compare answers `reply`, writing its capture as maestro-d does. */
function device(
  reply: 'match' | 'mismatch' | 'missing' | 'broken',
  seen: Array<Record<string, any>>
): any {
  return {
    assertScreenshot: async (options: Record<string, any>) => {
      seen.push(options)
      writeFileSync(options.captureOut, `capture of ${reply}`)
      if (reply === 'match') return { data: { matchPercentage: 100 } }
      const error: any = new Error(
        reply === 'broken' ? 'the daemon went away' : 'screens differ'
      )
      error.code = reply === 'broken' ? 'DAEMON_GONE' : 'COMMAND_FAILED'
      error.result = {
        data:
          reply === 'missing'
            ? { code: 'BASELINE_MISSING' }
            : { matchPercentage: 97, differingPixels: 30, totalPixels: 1000 }
      }
      throw error
    }
  }
}

describe('goldens from a folder', function () {
  let scratch: string
  let goldensDir: string
  let n = 0
  before(function () {
    scratch = mkdtempSync(join(tmpdir(), 'goldens-dir-test-'))
    goldensDir = join(scratch, 'goldens')
    mkdirSync(dirname(join(goldensDir, `${KEY}.png`)), { recursive: true })
    writeFileSync(join(goldensDir, `${KEY}.png`), 'golden bytes')
  })
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })
  const compare = async (
    reply: 'match' | 'mismatch' | 'missing' | 'broken',
    key = KEY
  ): Promise<{ verdict: any; runDir: string; seen: any[] }> => {
    const runDir = join(scratch, `run-${n++}`)
    const seen: any[] = []
    const verdict = await compareGoldenInDir({
      device: device(reply, seen),
      runDir,
      key,
      golden: { mask: [{ id: 'clock' }] },
      goldensDir
    })
    return { verdict, runDir, seen }
  }

  it('passes a match against <goldensDir>/<goldenKey>.png and writes nothing out', async function () {
    const { verdict, runDir, seen } = await compare('match')
    expect(verdict.verdict).equals('pass')
    expect(verdict.goldenPath).equals(join(goldensDir, `${KEY}.png`))
    expect(seen[0].path).equals(join(goldensDir, `${KEY}.png`))
    expect(seen[0].mask).deep.equals([{ id: 'clock' }])
    expect(seen[0].thresholdPercentage).equals(99.9)
    expect(existsSync(goldensOutPath(runDir, KEY))).equals(false)
  })

  it('leaves boxes out of the comparison only when given some, and records them', async function () {
    const exclude = [{ x: 0, y: 0, width: 1179, height: 177 }]
    const seen: any[] = []
    const verdict = await compareGoldenInDir({
      device: device('match', seen),
      runDir: join(scratch, `run-${n++}`),
      key: KEY,
      golden: {},
      goldensDir,
      exclude
    })
    expect(seen[0].regions).deep.equals({ exclude })
    expect(verdict.exclude).deep.equals(exclude)

    const whole = await compare('match')
    expect(whole.seen[0]).not.have.property('regions')
    expect(whole.verdict).not.have.property('exclude')
  })

  it('writes a mismatch out to goldens-out and fails it', async function () {
    const { verdict, runDir } = await compare('mismatch')
    expect(verdict.verdict).equals('fail')
    expect(verdict.differingPixels).equals(30)
    expect(readFileSync(goldensOutPath(runDir, KEY), 'utf8')).equals(
      'capture of mismatch'
    )
    expect(goldensOf([{ visual: verdict }])).deep.equals({
      differs: [KEY],
      missing: []
    })
  })

  it('reports a key with no golden unbaselined, with its screen written out', async function () {
    const key = 'a/b/c#d/e/ios-app@ios-device-1x1-1'
    const { verdict, runDir, seen } = await compare('missing', key)
    expect(verdict.verdict).equals('unbaselined')
    expect(verdict.detail).equals(`no golden for ${key}`)
    expect(seen[0].requireBaseline).equals(true)
    expect(existsSync(goldensOutPath(runDir, key))).equals(true)
    expect(goldensOf([{ visual: verdict }, {}])).deep.equals({
      differs: [],
      missing: [key]
    })
  })

  it('reports a key with no golden unbaselined whatever the device answers', async function () {
    const key = 'a/b/c#d/e/ios-app@ios-device-1x1-2'
    for (const reply of ['match', 'mismatch'] as const) {
      const { verdict, runDir } = await compare(reply, key)
      expect(verdict.verdict, reply).equals('unbaselined')
      expect(verdict.detail).equals(`no golden for ${key}`)
      expect(verdict.goldenPath).equals(undefined)
      expect(readFileSync(goldensOutPath(runDir, key), 'utf8')).equals(
        `capture of ${reply}`
      )
    }
  })

  it("is Blocked with the runner's setup-gap reason for a key whose pin it could not fetch, and asks the device nothing; a key of another class still compares", async function () {
    const broken = 'people/x#y/notice/ios-app@ios-device-393x852-26'
    const used = 'people/x#y/notice/ios-app@ios-device-393x852-27'
    const reason = `setup-gap:goldens-imported: golden ${broken} is pinned at abc, which no stage of paul_x > develop > master holds; import the pinned goldens into the testing Space`
    const marker = join(goldensDir, `${broken}${MISSING_GOLDEN}`)
    mkdirSync(dirname(marker), { recursive: true })
    writeFileSync(marker, `${reason}\n`)
    let thrown: unknown
    const seen: any[] = []
    try {
      await compareGoldenInDir({
        device: device('match', seen),
        runDir: join(scratch, `run-${n++}`),
        key: broken,
        golden: {},
        goldensDir
      })
    } catch (error) {
      thrown = error
    }
    expect(thrown).instanceOf(BlockedError)
    expect((thrown as Error).message).equals(reason)
    expect(seen).deep.equals([])
    // The phone the row actually ran on is of another class: its compare is untouched by the broken pin.
    const { verdict } = await compare('missing', used)
    expect(verdict.verdict).equals('unbaselined')
  })

  it('is a harness error when the compare itself breaks', async function () {
    let message = ''
    try {
      await compare('broken')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).equals('assertScreenshot: the daemon went away')
  })
})

describe("an older Chrome's golden", function () {
  const at = (
    cls: string,
    checkpoint = 'menu',
    surface = 'web-chromium'
  ): string => goldenKey('scoring/a#b', checkpoint, surface, cls)
  const WANTED = at('chromium-412x915-159-mesh-gpu')
  const OLDER = at('chromium-412x915-158-mesh-gpu')
  let scratch: string
  beforeEach(function () {
    scratch = mkdtempSync(join(tmpdir(), 'goldens-older-test-'))
  })
  afterEach(function () {
    rmSync(scratch, { recursive: true, force: true })
  })
  const compare = async (
    reply: 'match' | 'mismatch',
    held: string[],
    key = WANTED,
    golden: GoldenOptions = {}
  ): Promise<{ verdict: any; runDir: string; seen: any[]; dir: string }> => {
    const dir = join(scratch, 'goldens')
    for (const one of held) {
      mkdirSync(dirname(join(dir, `${one}.png`)), { recursive: true })
      writeFileSync(join(dir, `${one}.png`), `golden ${one}`)
    }
    const runDir = join(scratch, 'run')
    const seen: any[] = []
    const verdict = await compareGoldenInDir({
      device: device(reply, seen),
      runDir,
      key,
      golden,
      goldensDir: dir
    })
    return { verdict, runDir, seen, dir }
  }

  it('is never used while the exact class has one, whichever way that compares', async function () {
    for (const [reply, expected] of [
      ['match', 'pass'],
      ['mismatch', 'fail']
    ] as const) {
      const { verdict, seen, dir } = await compare(reply, [OLDER, WANTED])
      expect(verdict.verdict).equals(expected)
      expect(seen[0].path).equals(join(dir, `${WANTED}.png`))
      expect(verdict.olderGolden).equals(undefined)
    }
    // The older one was there to be used: with the exact one gone, it is.
    rmSync(join(scratch, 'goldens', `${WANTED}.png`))
    const { verdict } = await compare('match', [OLDER])
    expect(verdict.olderGolden?.key).equals(OLDER)
  })

  it('is the nearest older major, never a newer one', async function () {
    const { verdict, seen, dir } = await compare('match', [
      at('chromium-412x915-99-mesh-gpu'),
      OLDER,
      at('chromium-412x915-157-mesh-gpu'),
      at('chromium-412x915-160-mesh-gpu')
    ])
    expect(verdict.verdict).equals('pass')
    expect(seen[0].path).equals(join(dir, `${OLDER}.png`))
    const newer = await compare('match', [], at('chromium-412x915-98-mesh-gpu'))
    expect(newer.verdict.verdict).equals('unbaselined')
    expect(newer.verdict.olderGolden).equals(undefined)
  })

  it('is of the same checkpoint, surface, window size and marker only', async function () {
    const markers = ['', '-mac', '-mesh', '-mesh-gpu']
    const dir = join(scratch, 'goldens')
    for (const own of markers) {
      const key = at(`chromium-412x915-159${own}`)
      const same = at(`chromium-412x915-158${own}`)
      const others = [
        ...markers
          .filter(marker => marker !== own)
          .map(marker => at(`chromium-412x915-158${marker}`)),
        at(`chromium-390x844-158${own}`),
        at(`chromium-412x915-158${own}`, 'pop-up'),
        at(`chromium-412x915-158${own}`, 'menu', 'web-chrome-android')
      ]
      rmSync(dir, { recursive: true, force: true })
      const without = await compare('match', others, key)
      expect(without.verdict.verdict, own).equals('unbaselined')
      expect(without.verdict.detail).equals(`no golden for ${key}`)
      await compare('match', [same], key)
      expect(olderChromiumGolden(dir, key), own).deep.equals({
        key: same,
        major: 158
      })
    }
  })

  it("is compared under the checkpoint's own masks and allowance", async function () {
    const mask = [{ id: 'clock' }]
    const usual = await compare('match', [OLDER], WANTED, { mask })
    expect(usual.seen[0].path).equals(join(usual.dir, `${OLDER}.png`))
    expect(usual.seen[0].mask).deep.equals(mask)
    expect(usual.seen[0].thresholdPercentage).equals(99.9)
    const wider = await compare('match', [OLDER], WANTED, {
      maxDifferingPercent: 0.5,
      reason: 'a gradient'
    })
    expect(wider.seen[0].path).equals(join(wider.dir, `${OLDER}.png`))
    expect(wider.seen[0].thresholdPercentage).equals(99.5)
  })

  it('passes a screen inside the allowance and says which major it matched', async function () {
    const { verdict, runDir } = await compare('match', [OLDER])
    expect(verdict.verdict).equals('pass')
    expect(verdict.key).equals(WANTED)
    expect(verdict.olderGolden).deep.equals({ key: OLDER, major: 158 })
    expect(verdict.detail).equals(`matched the Chrome 158 golden ${OLDER}`)
    expect(goldensOf([{ visual: verdict }])).deep.equals({
      differs: [],
      missing: []
    })
    expect(existsSync(goldensOutPath(runDir, WANTED))).equals(false)
  })

  it('leaves a screen outside it unbaselined, with the difference and both pictures', async function () {
    const { verdict, runDir, dir } = await compare('mismatch', [OLDER])
    expect(verdict.verdict).equals('unbaselined')
    expect(verdict.olderGolden).deep.equals({ key: OLDER, major: 158 })
    expect(verdict.detail).equals(
      `no golden for ${WANTED}; against the Chrome 158 golden ${OLDER}, 3% of pixels differ (30 of 1000), with 0.1% allowed`
    )
    expect(goldensOf([{ visual: verdict }])).deep.equals({
      differs: [],
      missing: [WANTED]
    })
    expect(readFileSync(goldensOutPath(runDir, WANTED), 'utf8')).equals(
      'capture of mismatch'
    )
    expect(verdict.goldenPath).equals(goldensOlderPath(runDir, OLDER))
    expect(readFileSync(verdict.goldenPath, 'utf8')).equals(`golden ${OLDER}`)
    expect(readFileSync(join(dir, `${OLDER}.png`), 'utf8')).equals(
      `golden ${OLDER}`
    )
    expect(existsSync(join(dir, `${WANTED}.png`))).equals(false)
    const status = statusFromCheckpoints([
      {
        id: 'menu',
        basis: 'MEASURED',
        expect: 'pass',
        readBack: 'not-run',
        visual: verdict
      }
    ])
    expect(status.status).equals('unbaselined')
    expect(status.reason).equals(
      `No golden for menu; Checkpoint "menu": ${verdict.detail}`
    )
  })

  it('says how far it was from the share alone, or what the device answered without one', async function () {
    const mismatch = async (data: Record<string, unknown>): Promise<string> => {
      const error: any = new Error('sizes differ')
      error.code = 'COMMAND_FAILED'
      error.result = { data }
      const dir = join(scratch, 'goldens')
      mkdirSync(dirname(join(dir, `${OLDER}.png`)), { recursive: true })
      writeFileSync(join(dir, `${OLDER}.png`), 'golden')
      const verdict = await compareGoldenInDir({
        device: {
          assertScreenshot: async () => {
            throw error
          }
        },
        runDir: join(scratch, 'run'),
        key: WANTED,
        golden: {},
        goldensDir: dir
      })
      expect(verdict.verdict).equals('unbaselined')
      return verdict.detail ?? ''
    }
    expect(await mismatch({ matchPercentage: 98.75 })).contains(
      ', 1.25% of pixels differ, with 0.1% allowed'
    )
    expect(await mismatch({})).contains(', sizes differ, with 0.1% allowed')
  })

  it('is never looked for on a phone, or for a Chrome whose version cannot be read', async function () {
    for (const [older, key] of [
      ['ios-device-393x852-26', 'ios-device-393x852-27'],
      ['android-device-412x915-15', 'android-device-412x915-16'],
      ['chromium-412x915-158', 'chromium-412x915-unknown']
    ]) {
      const { verdict, seen, dir } = await compare(
        'match',
        [at(older)],
        at(key)
      )
      expect(verdict.verdict, key).equals('unbaselined')
      expect(verdict.detail).equals(`no golden for ${at(key)}`)
      expect(verdict.olderGolden).equals(undefined)
      expect(seen[0].path).equals(join(dir, `${at(key)}.png`))
    }
    // The same folder answers a Chrome whose version it can read.
    const { verdict } = await compare('match', [], at('chromium-412x915-159'))
    expect(verdict.olderGolden?.key).equals(at('chromium-412x915-158'))
  })
})

describe('e2e/goldens.json', function () {
  let scratch: string
  before(function () {
    scratch = mkdtempSync(join(tmpdir(), 'goldens-suite-test-'))
    mkdirSync(join(scratch, 'e2e'))
  })
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })
  const suite = (text: string): string => {
    writeFileSync(join(scratch, 'e2e', 'goldens.json'), text)
    try {
      readGoldenSuite(scratch)
      return 'read'
    } catch (error) {
      return (error as Error).message
    }
  }

  it('is committed with the suite folder and each stage parents', function () {
    expect(readGoldenSuite(ROOT)).deep.equals({
      directory: 'teamstation',
      parents: { develop: ['master'], '*': ['develop', 'master'] }
    })
    expect(goldenPinPath('teamstation', KEY)).equals(
      `e2e/goldens/teamstation/${KEY}.sha256`
    )
  })

  it('names what is wrong with a malformed one', function () {
    expect(suite('{')).contains('is not JSON')
    expect(suite('{"directory":"../up","parents":{}}')).contains(
      'directory is a plain folder name'
    )
    expect(
      suite('{"directory":"teamstation","parents":{"develop":"master"}}')
    ).contains('parents maps each stage')
    expect(suite('{"directory":"teamstation","parents":[]}')).contains(
      'parents maps each stage'
    )
    expect(suite('{"directory":"teamstation","parents":{}}')).equals('read')
  })
})

describe('browserClassOf', function () {
  const size = { width: 1440, height: 900 }

  it('keys a Mac-placed browser apart from a droplet at the same major', function () {
    const version = 'HeadlessChrome/158.0.8127.0'
    expect(browserClassOf(version, size, 'mac')).equals(
      'chromium-1440x900-158-mac'
    )
    expect(browserClassOf(version, size, 'droplet')).equals(
      'chromium-1440x900-158'
    )
    expect(browserClassOf(version, size)).equals('chromium-1440x900-158')
    expect(
      goldenKey('s', 'cp', 'web-chromium', browserClassOf(version, size, 'mac'))
    ).not.equals(
      goldenKey('s', 'cp', 'web-chromium', browserClassOf(version, size))
    )
  })

  it('marks a Mac browser whose version it cannot read', function () {
    expect(browserClassOf('odd', size, 'mac')).equals(
      'chromium-1440x900-unknown-mac'
    )
  })
})

describe('the iPhone status bar box', function () {
  /** A PNG's signature and header chunk, which hold its size. */
  const frame = (width: number, height: number): Uint8Array => {
    const bytes = Buffer.alloc(33)
    bytes.writeUInt32BE(width, 16)
    bytes.writeUInt32BE(height, 20)
    return bytes
  }

  it('spans the top of the screen, as tall as the size of phone has it at the scale of the frame', function () {
    expect(
      iosStatusBarBox('ios-device-393x852-27', frame(1179, 2556))
    ).deep.equals({ x: 0, y: 0, width: 1179, height: 177 })
    expect(
      iosStatusBarBox('ios-device-393x852-27', frame(1178, 2556))
    ).deep.equals({ x: 0, y: 0, width: 1178, height: 177 })
    expect(
      iosStatusBarBox('ios-cloud-device-390x844-27', frame(1170, 2532))
    ).deep.equals({ x: 0, y: 0, width: 1170, height: 141 })
    expect(
      iosStatusBarBox('ios-simulator-402x874-27', frame(402, 874))
    ).deep.equals({ x: 0, y: 0, width: 402, height: 62 })
    expect(
      iosStatusBarBox('ios-device-428x926-27', frame(1284, 2778))
    ).deep.equals({ x: 0, y: 0, width: 1284, height: 141 })
    expect(
      iosStatusBarBox('ios-device-375x812-27', frame(1125, 2436))
    ).deep.equals({ x: 0, y: 0, width: 1125, height: 150 })
    expect(
      iosStatusBarBox('ios-device-414x896-27', frame(828, 1792))
    ).deep.equals({ x: 0, y: 0, width: 828, height: 96 })
    expect(
      iosStatusBarBox('ios-device-420x912-27', frame(1260, 2736))
    ).deep.equals({ x: 0, y: 0, width: 1260, height: 204 })
  })

  it('is none off iOS, and none in landscape', function () {
    expect(
      iosStatusBarBox('android-device-1080x2340-36', frame(1080, 2340))
    ).equals(undefined)
    expect(iosStatusBarBox('chromium-390x844-158', frame(390, 844))).equals(
      undefined
    )
    expect(iosStatusBarBox('ios-device-393x852-27', frame(2556, 1179))).equals(
      undefined
    )
  })

  it('is a harness error naming the class for a size it does not know', function () {
    expect(() => iosStatusBarBox('ios-device-1x2-27', frame(3, 6))).to.throw(
      /no status bar height for ios-device-1x2-27/
    )
  })
})

describe('the status bar of an Android phone', function () {
  const bar = { x: 0, y: 0, width: 1080, height: 98 }
  const tree = (id: string, bounds?: typeof bar): unknown => ({
    children: [
      { id: 'com.android.systemui:id/navigation_bar_frame' },
      { children: [{ id, ...(bounds == null ? {} : { bounds }) }] }
    ]
  })
  const phone = 'android-device-1080x2340-36'

  it('is the box its tree gives the bar or the bar’s container', function () {
    for (const id of ['status_bar', 'status_bar_container'])
      expect(
        androidStatusBarBox(phone, tree(`com.android.systemui:id/${id}`, bar))
      ).deep.equals(bar)
  })

  it('is none off Android', function () {
    expect(androidStatusBarBox('ios-device-393x852-27', tree('x'))).equals(
      undefined
    )
    expect(androidStatusBarBox('chromium-390x844-158', tree('x'))).equals(
      undefined
    )
  })

  it('is looked for inside a container that has no size of its own', function () {
    const inner = { id: 'com.android.systemui:id/status_bar', bounds: bar }
    const id = 'com.android.systemui:id/status_bar_container'
    for (const bounds of [
      undefined,
      { ...bar, height: 0 },
      { ...bar, width: 0 }
    ])
      expect(
        androidStatusBarBox(phone, {
          children: [{ id, bounds, children: [inner] }]
        })
      ).deep.equals(bar)
  })

  it('is a harness error naming the class where the tree has none, or one of no size', function () {
    const id = 'com.android.systemui:id/status_bar'
    for (const without of [
      {},
      tree('app.test:id/status_bar', bar),
      tree(id),
      tree(id, { ...bar, height: 0 })
    ])
      expect(() => androidStatusBarBox(phone, without)).to.throw(
        /no status bar in the tree of android-device-1080x2340-36/
      )
  })
})
