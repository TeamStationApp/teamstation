import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { withFakeMasonHomes } from './masonHomeFakes'
import { BlockedError } from './result'
import { inRun, runEnv } from './runScope'
import {
  expandHome,
  handoverPath,
  hasSecret,
  loadSettings,
  readSecret,
  requireHanded,
  requireMasonBin,
  requireMasonRoot,
  UNDER_RUNNER
} from './settings'

describe('the handed settings', function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  const masonHomes = withFakeMasonHomes()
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
          benchTv: { url: 'rtsp://card.example.test/x' }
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
      benchTv: { url: 'rtsp://card.example.test/x' },
      // The file's target and tools are not read: they come through the run's environment.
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
        `secret "${name}" was not handed over: run under the end-to-end runner (npm run e2e -- run | exec)`
      )
      expect(hasSecret(given, name)).equals(false)
    }
  })

  it("reads what the runner handed this run, over the process's, and blocks naming a variable it did not hand", function () {
    process.env.MASON_CLI_ROOT = '/process/mason-cli'
    process.env.MASON_URL = 'https://process.example.test'
    expect(requireMasonRoot()).equals('/process/mason-cli')
    inRun(
      {
        env: {
          MASON_CLI_ROOT: '/run/mason-cli',
          MASON_CLI_BIN: '/run/mason',
          MASON_URL: null,
          TS_E2E_HANDOVER: join(dir, 'handover.json')
        }
      },
      () => {
        expect(requireMasonRoot()).equals('/run/mason-cli')
        expect(requireMasonBin()).equals('/run/mason')
        expect(handoverPath()).equals(join(dir, 'handover.json'))
        // Unset for this run alone.
        expect(runEnv().MASON_URL).equals(undefined)
        expect(() => requireHanded('MASON_URL')).throws(
          BlockedError,
          `MASON_URL is not set: ${UNDER_RUNNER}`
        )
      }
    )
    expect(process.env.MASON_URL).equals('https://process.example.test')
    expect(runEnv()).equals(process.env)
    expect(() => requireMasonBin({})).throws(
      BlockedError,
      `MASON_CLI_BIN is not set: ${UNDER_RUNNER}`
    )
  })

  it("hands out the binary only with the run's Mason homes, and the client root only when this process's daemon home is the run's", function () {
    const handed = { MASON_CLI_BIN: '/run/mason', MASON_CLI_ROOT: '/run/cli' }
    expect(requireMasonBin({ ...handed, ...masonHomes })).equals('/run/mason')
    expect(() => requireMasonBin(handed)).throws(
      BlockedError,
      `MASON_DAEMON_HOME is not set: ${UNDER_RUNNER}`
    )
    expect(requireMasonRoot({ ...handed, ...masonHomes })).equals('/run/cli')
    // The client loaded here reads this process's MASON_DAEMON_HOME: another is refused.
    expect(() =>
      requireMasonRoot({
        ...handed,
        ...masonHomes,
        MASON_DAEMON_HOME: join(dir, 'daemon')
      })
    ).throws(BlockedError, "not the run's")
    expect(() =>
      requireMasonRoot({
        ...handed,
        ...masonHomes,
        MASON_CONFIG: 'config.json'
      })
    ).throws(BlockedError, 'MASON_CONFIG=config.json is not an absolute path')
  })
})
