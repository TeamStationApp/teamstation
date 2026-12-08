import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { daemonNames } from './daemons'
import {
  browserKnown,
  deviceKnown,
  readSettings,
  rigSources,
  settingsKnown,
  teamKnown,
  testChrome
} from './runLegacy'

describe('runLegacy browsers', function () {
  it('fills every variable that names a browser, and nothing else', function () {
    expect(
      browserKnown(
        [
          'TS_CHROME_PATH',
          'F1_BROWSER',
          'LIVE_TEST_BROWSER',
          'TS_PLAYER_BROWSER_COVERAGE',
          'OBSERVABILITY_BROWSER_PROFILE'
        ],
        '/chrome'
      )
    ).deep.equals({
      TS_CHROME_PATH: '/chrome',
      F1_BROWSER: '/chrome',
      LIVE_TEST_BROWSER: '/chrome'
    })
    expect(browserKnown(['TS_CHROME_PATH'], null)).deep.equals({})
  })

  it('picks the newest Chrome for Testing in the cache', function () {
    const root = mkdtempSync(join(tmpdir(), 'test-chrome-'))
    try {
      expect(testChrome(join(root, 'missing'))).equals(undefined)
      expect(testChrome(root)).equals(undefined)
      for (const name of [
        'mac_arm-99.0.1.2',
        'mac_arm-153.0.8010.36',
        'win64-200.0.0.0'
      ]) {
        mkdirSync(join(root, name))
      }
      expect(testChrome(root)).equals(
        join(
          root,
          'mac_arm-153.0.8010.36',
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
        )
      )
      mkdirSync(join(root, 'linux-160.0.1.1'))
      expect(testChrome(root)).equals(
        join(root, 'linux-160.0.1.1', 'chrome-linux64/chrome')
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('runLegacy rigs', function () {
  it('reads the rigs a script imports from e2e/rigs, and nothing else', function () {
    const root = mkdtempSync(join(tmpdir(), 'rigs-'))
    try {
      mkdirSync(join(root, 'e2e/rigs'), { recursive: true })
      mkdirSync(join(root, 'src/app'), { recursive: true })
      writeFileSync(join(root, 'e2e/rigs/one.ts'), 'process.env.ONE_BROWSER')
      const script = join(root, 'src/app/a.e2e.ts')
      const source = [
        "import { a } from '../../e2e/rigs/one'",
        "import { b } from '../../e2e/rigs/missing'",
        "import { c } from './elsewhere'"
      ].join('\n')
      expect(rigSources(script, source)).deep.equals([
        'process.env.ONE_BROWSER'
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('runLegacy on Mason', function () {
  it('takes the client and binary from MASON_CLI_ROOT and MASON_CLI_BIN, else only the client from local settings', function () {
    expect(
      readSettings({
        MASON_CLI_ROOT: '/runner/client',
        MASON_CLI_BIN: '/runner/mason'
      })
    ).deep.equals({
      maestroClientRoot: '/runner/client',
      maestroBin: '/runner/mason'
    })
    expect(readSettings({ MASON_CLI_BIN: '/runner/mason' })).deep.equals({
      maestroClientRoot: undefined,
      maestroBin: '/runner/mason'
    })
    const home = mkdtempSync(join(tmpdir(), 'run-legacy-home-'))
    const saved = process.env.HOME
    try {
      process.env.HOME = home
      expect(readSettings({})).deep.equals({})
      mkdirSync(join(home, '.config/teamstation-e2e'), { recursive: true })
      writeFileSync(
        join(home, '.config/teamstation-e2e/local.json'),
        JSON.stringify({
          maestroClientRoot: '/local/client',
          maestroBin: '/local/bin'
        })
      )
      expect(readSettings({})).deep.equals({
        maestroClientRoot: '/local/client'
      })
    } finally {
      process.env.HOME = saved
    }
  })

  it('fills the daemon names, the client and the binary', function () {
    const names = daemonNames()
    const base = {
      MASON_DAEMON: names.web,
      MASON_DAEMON_IOS: names.ios,
      MASON_DAEMON_ANDROID: names.android,
      TS_GUARDIAN_STAGE: 'all'
    }
    expect(settingsKnown({})).deep.equals(base)
    expect(
      settingsKnown({ maestroClientRoot: '/c', maestroBin: '/b' })
    ).deep.equals({ ...base, MASON_CLI_ROOT: '/c', MASON_CLI_BIN: '/b' })
  })

  it("fills a _TEAM_ID key from the app's client config, and nothing without one", function () {
    const cwd = mkdtempSync(join(tmpdir(), 'run-legacy-team-'))
    expect(teamKnown(['DIRECTOR_TEAM_ID'], cwd)).deep.equals({})
    writeFileSync(
      join(cwd, 'clientConfig.json'),
      JSON.stringify({ appleTeamId: 'TEAM1' })
    )
    expect(
      teamKnown(['DIRECTOR_TEAM_ID', 'DIRECTOR_DEVICE_UDID'], cwd)
    ).deep.equals({
      DIRECTOR_TEAM_ID: 'TEAM1'
    })
  })

  it('never fills a MASON_ key, a host, a port or a URL with a device', function () {
    expect(
      deviceKnown(
        [
          'MASON_DAEMON_IOS',
          'MASON_DAEMON_ANDROID',
          'MASON_DEVICE',
          'SEAT_URL',
          'TS_STREAM_IOS_UDID',
          'ANDROID_SERIAL',
          'DIRECTOR_DEVICE_UDID',
          'WEB_DEVICE'
        ],
        { E2E_IOS_UDID: 'IOS-1', E2E_ANDROID_SERIAL: 'AND-1' }
      )
    ).deep.equals({
      TS_STREAM_IOS_UDID: 'IOS-1',
      ANDROID_SERIAL: 'AND-1',
      DIRECTOR_DEVICE_UDID: 'IOS-1'
    })
  })
})
