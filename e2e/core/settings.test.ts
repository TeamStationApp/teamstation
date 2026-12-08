import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { BlockedError } from './result'
import {
  expandHome,
  handoverPath,
  hasSecret,
  loadSettings,
  readSecret
} from './settings'

describe('the handed settings', function () {
  let dir: string
  let original: NodeJS.ProcessEnv
  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'e2e-settings-'))
    original = process.env
    process.env = { ...original }
    delete process.env.TS_E2E_HANDOVER
  })
  afterEach(function () {
    process.env = original
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads ~/ as the home directory, and leaves every other value', function () {
    expect(expandHome('~/a/b', '/home/x')).equals('/home/x/a/b')
    expect(expandHome('/abs/a', '/home/x')).equals('/abs/a')
    expect(expandHome('~other', '/home/x')).equals('~other')
    expect(expandHome(3, '/home/x')).equals(3)
  })

  it('reads the file TS_E2E_HANDOVER names, and {} without one, never a local.json', function () {
    // A stray local.json where the old settings were, and E2E_LOCAL_SETTINGS naming it.
    const home = join(dir, 'home')
    mkdirSync(join(home, '.config', 'teamstation-e2e'), { recursive: true })
    const stray = join(home, '.config', 'teamstation-e2e', 'local.json')
    writeFileSync(stray, JSON.stringify({ mailbox: 'stray@example.test' }))
    process.env.HOME = home
    process.env.E2E_LOCAL_SETTINGS = stray
    expect(handoverPath()).equals(undefined)
    expect(loadSettings()).deep.equals({})
    process.env.TS_E2E_HANDOVER = ''
    expect(loadSettings()).deep.equals({})
    process.env.TS_E2E_HANDOVER = join(dir, 'gone.json')
    expect(loadSettings()).deep.equals({})

    const file = join(dir, 'handover.json')
    const tools = {
      ffmpeg: '/runner/ffmpeg',
      ffprobe: '/runner/ffprobe',
      tesseract: '/runner/tesseract'
    }
    writeFileSync(
      file,
      JSON.stringify({
        target: 'https://mason.example.test',
        tools,
        settings: {
          mailbox: 'e2e@example.test',
          seats: { tester: { origin: 'https://tester.example.test' } },
          seatCommand: '~/seat',
          seatManifest: '/runs/manifest.json',
          judgeBudgetUsd: 1,
          gogEnvFile: '/runs/1/gog-keyring.env',
          webcam: { url: 'rtsps://camera/x' },
          soak: { tvJoinSteps: ['a'] }
        },
        secrets: { anthropic: 'sk-test' }
      })
    )
    process.env.TS_E2E_HANDOVER = file
    expect(handoverPath()).equals(file)
    expect(loadSettings()).deep.equals({
      mailbox: 'e2e@example.test',
      seats: { tester: { origin: 'https://tester.example.test' } },
      seatCommand: join(homedir(), 'seat'),
      seatManifest: '/runs/manifest.json',
      judgeBudgetUsd: 1,
      gogEnvFile: '/runs/1/gog-keyring.env',
      webcam: { url: 'rtsps://camera/x' },
      soak: { tvJoinSteps: ['a'] },
      tools,
      target: 'https://mason.example.test',
      secrets: { anthropic: 'sk-test' }
    })
    writeFileSync(file, JSON.stringify({}))
    expect(loadSettings()).deep.equals({})
  })

  it('reads a secret from the handover, and blocks with the sentence otherwise', function () {
    const settings = { secrets: { anthropic: 'sk-test', empty: '' } }
    expect(readSecret(settings, 'anthropic')).equals('sk-test')
    expect(hasSecret(settings, 'anthropic')).equals(true)
    for (const [given, name] of [
      [settings, 'speech'],
      [settings, 'empty'],
      [{}, 'anthropic']
    ] as const) {
      let error: unknown
      try {
        readSecret(given, name)
      } catch (caught) {
        error = caught
      }
      expect(error).instanceOf(BlockedError)
      expect((error as Error).message).equals(
        `secret "${name}" was not handed over: run under the devops runner (npm run e2e -- run | exec)`
      )
      expect(hasSecret(given, name)).equals(false)
    }
  })
})
