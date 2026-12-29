import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  Checkpoints,
  type CheckpointTarget,
  statusFromCheckpoints,
  surfaceOf
} from './checkpoint'
import * as goldens from './goldens'
import { goldenKey } from './goldens'
import { Budget } from './judge'
import * as visual from './visual'
import { goldensOutPath } from './visual'

describe('a checkpoint’s own surface', function () {
  it('judges a phone beside a desktop browser as the app, and the browser as the page', function () {
    expect(surfaceOf({ deviceClass: 'android-phone' }, 'web-chromium')).equals(
      'android-app'
    )
    expect(surfaceOf({ deviceClass: 'ios-phone' }, 'web-chromium')).equals(
      'ios-app'
    )
    expect(surfaceOf({ deviceClass: 'ipad' }, 'web-chromium')).equals('ios-app')
    // At run time a device's class is its goldens class.
    expect(
      surfaceOf({ deviceClass: 'ios-device-393x852-27' }, 'web-chromium')
    ).equals('ios-app')
    expect(
      surfaceOf({ deviceClass: 'android-device-412x915-16' }, 'web-chromium')
    ).equals('android-app')
    expect(
      surfaceOf({ deviceClass: 'chromium-1280x800' }, 'web-chromium')
    ).equals('web-chromium')
  })

  it('leaves a phone browser’s surface and an app’s surface as they are', function () {
    expect(surfaceOf({ deviceClass: 'ios-phone' }, 'web-safari-ios')).equals(
      'web-safari-ios'
    )
    expect(
      surfaceOf({ deviceClass: 'android-phone' }, 'web-chrome-android')
    ).equals('web-chrome-android')
    expect(surfaceOf({ deviceClass: 'android-phone' }, 'android-app')).equals(
      'android-app'
    )
  })
})

/** A PNG of one colour, as a device's screenshot. */
function screen(): Buffer {
  const image = new PNG({ width: 4, height: 4 })
  image.data.fill(255)
  for (let i = 0; i < 4; i++) image.data[i * 4] = i * 60
  return PNG.sync.write(image)
}

/** A device whose screenshot compare answers `reply`, writing its capture. */
function comparing(reply: 'match' | 'mismatch', diffPath?: string): any {
  return {
    hierarchy: async () => ({ children: [{ text: 'Sox' }] }),
    screenshot: async () => screen(),
    state: async () => ({ foregroundApp: 'app.test' }),
    getConsoleLogs: async () => ({ data: '[]' }),
    assertScreenshot: async (options: Record<string, any>) => {
      mkdirSync(dirname(options.captureOut), { recursive: true })
      writeFileSync(options.captureOut, screen())
      if (reply === 'match') return { data: { matchPercentage: 100 } }
      throw Object.assign(new Error('screens differ'), {
        code: 'COMMAND_FAILED',
        result: { data: { matchPercentage: 90, diffPath } }
      })
    }
  }
}

describe('golden checkpoints against a goldens directory', function () {
  const env = (
    runDir: string,
    over: Partial<ConstructorParameters<typeof Checkpoints>[0]> = {}
  ): ConstructorParameters<typeof Checkpoints>[0] => ({
    scenarioId: 'a/b/c#d',
    surface: 'web-chromium',
    runDir,
    root: runDir,
    settings: {},
    serverErrors: async () => [],
    alone: true,
    worldIds: () => [],
    ...over
  })
  const target = (device: any): CheckpointTarget => ({
    device,
    deviceClass: 'x',
    consoleSeen: 0
  })
  const key = (id: string): string =>
    goldenKey('a/b/c#d', id, 'web-chromium', 'x')

  it('with no handed directory, records every golden checkpoint unbaselined against <runDir>/goldens, never pass', async function () {
    const runDir = mkdtempSync(join(tmpdir(), 'cp-unbaselined-'))
    try {
      const run = new Checkpoints(env(runDir))
      await run.check('first', { golden: {} }, target(comparing('match')))
      await run.check('second', { golden: {} }, target(comparing('mismatch')))
      expect(existsSync(join(runDir, 'goldens'))).equals(true)
      for (const record of run.records) {
        expect(record.visual?.verdict, record.id).equals('unbaselined')
        expect(record.visual?.detail).equals(`no golden for ${key(record.id)}`)
        expect(existsSync(goldensOutPath(runDir, key(record.id)))).equals(true)
      }
      expect(statusFromCheckpoints(run.records).status).equals('unbaselined')
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  })

  it('leaves the status bar out on an iPhone when the golden asks, and nowhere else', async function () {
    const runDir = mkdtempSync(join(tmpdir(), 'cp-status-bar-'))
    try {
      const seen: any[] = []
      const phone = comparing('match')
      const { assertScreenshot } = phone
      phone.assertScreenshot = async (options: any) => {
        seen.push(options.regions)
        return await assertScreenshot(options)
      }
      const size = PNG.sync.read(Buffer.from(await phone.screenshot()))
      const on = (deviceClass: string): CheckpointTarget => ({
        ...target(phone),
        deviceClass
      })
      const iphone = 'ios-device-393x852-27'
      const golden = { excludeIosStatusBar: true }
      const run = new Checkpoints(env(runDir))
      await run.check('asked', { golden }, on(iphone))
      await run.check('unasked', { golden: {} }, on(iphone))
      await run.check('android', { golden }, on('android-device-1080x2340-36'))
      const height = Math.round((59 * size.width) / 393)
      expect(seen).deep.equals([
        { exclude: [{ x: 0, y: 0, width: size.width, height }] },
        undefined,
        undefined
      ])
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  })

  it('leaves the status bar out on an Android phone when the golden asks, by its tree, with any boxes the golden names', async function () {
    const runDir = mkdtempSync(join(tmpdir(), 'cp-android-bar-'))
    try {
      const seen: any[] = []
      const phone = comparing('match')
      const { assertScreenshot } = phone
      const bar = { x: 0, y: 0, width: 1080, height: 98 }
      const avatar = { x: 918, y: 121, width: 96, height: 96 }
      phone.hierarchy = async () => ({
        children: [
          { text: 'Sox' },
          { id: 'com.android.systemui:id/status_bar', bounds: bar }
        ]
      })
      phone.assertScreenshot = async (options: any) => {
        seen.push(options.regions)
        return await assertScreenshot(options)
      }
      const on = (deviceClass: string): CheckpointTarget => ({
        ...target(phone),
        deviceClass
      })
      const android = 'android-device-1080x2340-36'
      const golden = { excludeAndroidStatusBar: true }
      const run = new Checkpoints(env(runDir))
      await run.check('asked', { golden }, on(android))
      await run.check('unasked', { golden: {} }, on(android))
      await run.check(
        'boxes',
        { golden: { ...golden, exclude: [avatar] } },
        on(android)
      )
      await run.check(
        'only-boxes',
        { golden: { exclude: [avatar] } },
        on(android)
      )
      await run.check('iphone', { golden }, on('ios-device-393x852-27'))
      expect(seen).deep.equals([
        { exclude: [bar] },
        undefined,
        { exclude: [bar, avatar] },
        { exclude: [avatar] },
        undefined
      ])
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  })

  it('with a handed directory holding the golden, passes a match and fails a differing screen, annotated', async function () {
    const runDir = mkdtempSync(join(tmpdir(), 'cp-golden-'))
    try {
      const goldensDir = join(runDir, 'handed')
      for (const id of ['same', 'moved']) {
        const file = join(goldensDir, `${key(id)}.png`)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, screen())
      }
      const diffPath = join(runDir, 'diff.png')
      writeFileSync(diffPath, screen())
      const annotated: unknown[] = []
      const run = new Checkpoints(
        env(runDir, {
          goldensDir,
          judges: {
            judge: {
              annotate: async (png: Uint8Array) => {
                annotated.push(png.length)
                return { observed: 'the score moved', costUsd: 0 }
              }
            } as any,
            budget: new Budget(1),
            authoritative: false
          }
        })
      )
      await run.check('same', { golden: {} }, target(comparing('match')))
      await run.check(
        'moved',
        { golden: {} },
        target(comparing('mismatch', diffPath))
      )
      expect(run.records[0].visual?.verdict).equals('pass')
      expect(run.records[0].visual?.goldenPath).equals(
        join(goldensDir, `${key('same')}.png`)
      )
      expect(run.records[1].visual?.verdict).equals('fail')
      expect(run.records[1].failure).equals('screens differ')
      expect(annotated).length(1)
      expect(run.records[1].annotation).deep.equals({
        observed: 'the score moved',
        costUsd: 0
      })
      expect(existsSync(join(runDir, 'goldens'))).equals(false)
      const status = statusFromCheckpoints(run.records)
      expect(status.status).equals('failed')
      expect(status.reason).includes('moved')
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  })

  it('leaves no store comparison behind', function () {
    expect(Object.keys(goldens)).not.include.members([
      'storeRefs',
      'readGolden',
      'syncStore',
      'requireStore',
      'acceptGolden',
      'rotateStore'
    ])
    expect(Object.keys(visual)).not.include('compareGolden')
    expect(Object.keys(visual)).include('compareGoldenInDir')
  })
})
