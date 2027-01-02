import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { DEFAULTS } from './config.mjs'
import {
  applyEnv,
  GOG_KEYRING_FILE,
  handedSecrets,
  handedSettings,
  HANDOVER_FILE,
  handoverEnv,
  scopedEnv,
  SETTINGS_SECRETS,
  TARGET_VARS,
  UNTOUCHED,
  writeHandover
} from './handover.mjs'
import { setSite } from './site.mjs'
import { TEST_SITE } from './test/useTestSite.mjs'

const TOOLS = {
  ffmpeg: '/d/ffmpeg',
  ffprobe: '/d/ffprobe',
  tesseract: '/d/tesseract.mjs'
}
const CONFIG = {
  ...DEFAULTS,
  seatCommand: '/d/testerSeat.sh',
  seatManifest: '/s/seat-manifest.json'
}

describe('the handover (U20)', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-handover-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('hands the declared secrets and the ones TeamStation reads itself, only those the run has', () => {
    const secrets = {
      digitalocean: 'do-1',
      testingSpace: 'a:b',
      jev: 'jev-1',
      anthropic: 'an-1',
      speech: '',
      googlePlaces: 'gp-1',
      directorTake: '/state/fixtures/director-take/take.mov',
      gogKeyring: 'k',
      webcam: 'w',
      benchTv: 't'
    }
    // Only what the spec declares: the AI keys and the director take only when declared, an empty one never.
    assert.deepEqual(handedSecrets(secrets, ['jev']), { jev: 'jev-1' })
    assert.deepEqual(
      handedSecrets(secrets, ['anthropic', 'speech', 'directorTake']),
      {
        anthropic: 'an-1',
        directorTake: '/state/fixtures/director-take/take.mov'
      }
    )
    assert.deepEqual(handedSecrets({}, ['jev']), {})
    assert.deepEqual(handedSecrets(), {})
    // An object is handed as its JSON, never "[object Object]".
    assert.deepEqual(handedSecrets({ block: { a: [1] } }, ['block']), {
      block: '{"a":[1]}'
    })
    assert.deepEqual(SETTINGS_SECRETS, ['gogKeyring', 'webcam', 'benchTv'])
  })

  it("hands the settings: the committed ones, the gog keyring file, the webcam and the TV's capture card when the run has them, and never a soak block", () => {
    assert.deepEqual(handedSettings(CONFIG), {
      mailbox: 'tester@example.test',
      seats: {},
      seatCommand: '/d/testerSeat.sh',
      seatManifest: '/s/seat-manifest.json',
      judgeBudgetUsd: DEFAULTS.judgeBudgetUsd
    })
    const soak = { tvJoinSteps: ['a'] }
    assert.deepEqual(
      handedSettings(
        { ...CONFIG, seats: undefined },
        {
          webcam: 'rtsps://cam.test/1',
          benchTv: 'rtsp://card.example.test/1',
          soak
        },
        { gogEnvFile: '/r/gog-keyring.env' }
      ),
      {
        mailbox: 'tester@example.test',
        seats: {},
        seatCommand: '/d/testerSeat.sh',
        seatManifest: '/s/seat-manifest.json',
        judgeBudgetUsd: DEFAULTS.judgeBudgetUsd,
        gogEnvFile: '/r/gog-keyring.env',
        webcam: { url: 'rtsps://cam.test/1' },
        benchTv: { url: 'rtsp://card.example.test/1' }
      }
    )
    // Mason holds no test mailbox: none is handed, so the harness's own check blocks a scenario that needs one.
    setSite({ ...TEST_SITE, mailbox: undefined })
    try {
      assert.equal('mailbox' in handedSettings(CONFIG), false)
    } finally {
      setSite(TEST_SITE)
    }
  })

  it('writes handover.json and the gog keyring 0600, and removes both by their paths, once', () => {
    const written = writeHandover({
      runDir: dir,
      target: { origin: 'https://mason.test', key: 'never-in-the-file-1' },
      tools: TOOLS,
      config: CONFIG,
      secrets: {
        jev: 'jev-1',
        anthropic: 'an-1',
        gogKeyring: 'GOG_KEYRING_PASSWORD=x\n'
      },
      declared: ['jev']
    })
    assert.equal(written.file, join(dir, HANDOVER_FILE))
    assert.equal(written.keyringFile, join(dir, GOG_KEYRING_FILE))
    for (const file of [written.file, written.keyringFile])
      assert.equal(statSync(file).mode & 0o777, 0o600)
    const handover = JSON.parse(readFileSync(written.file, 'utf8'))
    assert.deepEqual(handover, written.handover)
    assert.equal(handover.target, 'https://mason.test')
    assert.deepEqual(handover.tools, TOOLS)
    // An ffprobe outside ffprobe-static is PATH's.
    assert.deepEqual(handover.toolSources, { ffprobe: 'PATH' })
    assert.equal(handover.settings.gogEnvFile, written.keyringFile)
    assert.deepEqual(handover.secrets, { jev: 'jev-1' })
    assert.ok(
      !readFileSync(written.file, 'utf8').includes('never-in-the-file-1')
    )
    assert.equal(
      readFileSync(written.keyringFile, 'utf8'),
      'GOG_KEYRING_PASSWORD=x\n'
    )
    written.remove()
    assert.equal(existsSync(written.file), false)
    assert.equal(existsSync(written.keyringFile), false)
    written.remove()
    // No target, no keyring: '' and one file.
    const bare = writeHandover({ runDir: dir, tools: TOOLS, config: CONFIG })
    assert.equal(bare.handover.target, '')
    assert.equal(bare.keyringFile, undefined)
    assert.equal(bare.handover.settings.gogEnvFile, undefined)
    bare.remove()
    assert.equal(existsSync(bare.file), false)
  })

  it('names the environment, with the target only when there is one, and never a variable the runner leaves alone', () => {
    const homes = {
      root: '/r/mason',
      daemon: '/r/mason/daemon',
      config: '/r/mason/config.json',
      cli: '/r/mason/home'
    }
    const base = {
      file: '/r/handover.json',
      tools: TOOLS,
      clientRoot: '/c',
      bin: '/b/mason',
      homes,
      daemon: 'e2e-run-1'
    }
    const vars = handoverEnv({
      ...base,
      target: { origin: 'https://mason.test', key: 'k-1' }
    })
    assert.deepEqual(vars, {
      TS_E2E_HANDOVER: '/r/handover.json',
      MASON_CLI_ROOT: '/c',
      MASON_CLI_BIN: '/b/mason',
      MASON_DAEMON_HOME: '/r/mason/daemon',
      MASON_CONFIG: '/r/mason/config.json',
      TS_E2E_MASON_HOME: '/r/mason/home',
      MASON_DAEMON: 'e2e-run-1',
      TS_E2E_FFMPEG: TOOLS.ffmpeg,
      TS_E2E_FFPROBE: TOOLS.ffprobe,
      TS_E2E_TESSERACT: TOOLS.tesseract,
      MASON_URL: 'https://mason.test',
      MASON_API_KEY: 'k-1'
    })
    const local = handoverEnv(base)
    for (const name of TARGET_VARS)
      assert.equal(Object.hasOwn(local, name), false)
    for (const name of UNTOUCHED) assert.equal(Object.hasOwn(vars, name), false)
    assert.throws(
      () => handoverEnv({ ...base, bin: undefined }),
      /^HarnessFault: the handover's MASON_CLI_BIN is empty$/
    )
    // The run's homes, each set and outside ~/.mason: a handover without them, or with one in ~/.mason, is refused.
    assert.throws(
      () => handoverEnv({ ...base, homes: undefined }),
      /^HarnessFault: the handover's MASON_DAEMON_HOME is not set/
    )
    assert.throws(
      () => handoverEnv({ ...base, homes: { ...homes, config: '' } }),
      /^HarnessFault: the handover's MASON_CONFIG is not set/
    )
    assert.throws(
      () =>
        handoverEnv({
          ...base,
          homes: { ...homes, cli: join(homedir(), '.mason') }
        }),
      /^HarnessFault: the handover's TS_E2E_MASON_HOME is .*on a Mason node that is the node's own engine's/
    )
  })

  it('sets the variables and puts back the previous values, deleting those that were unset, once; clearing the target for a run without one', () => {
    const env = {
      KEEP: 'k',
      TS_FFMPEG: '/pinned',
      MASON_DAEMON: 'before',
      MASON_URL: 'https://elsewhere.test',
      MASON_API_KEY: 'theirs'
    }
    const restore = applyEnv(
      env,
      { MASON_DAEMON: 'run', TS_E2E_HANDOVER: '/r/h.json' },
      { clear: TARGET_VARS }
    )
    assert.deepEqual(env, {
      KEEP: 'k',
      TS_FFMPEG: '/pinned',
      MASON_DAEMON: 'run',
      TS_E2E_HANDOVER: '/r/h.json'
    })
    restore()
    assert.deepEqual(env, {
      KEEP: 'k',
      TS_FFMPEG: '/pinned',
      MASON_DAEMON: 'before',
      MASON_URL: 'https://elsewhere.test',
      MASON_API_KEY: 'theirs'
    })
    env.MASON_DAEMON = 'changed later'
    restore()
    assert.equal(env.MASON_DAEMON, 'changed later')
    // With a target the caller's are replaced, and come back.
    const withTarget = applyEnv(
      env,
      { MASON_URL: 'https://mason.test', MASON_API_KEY: 'k-1' },
      { clear: [] }
    )
    assert.equal(env.MASON_URL, 'https://mason.test')
    withTarget()
    assert.equal(env.MASON_API_KEY, 'theirs')
  })

  it("scopes a run's variables for its harness alone: the cleared ones as null, a set one never cleared", () => {
    assert.deepEqual(
      scopedEnv(
        { MASON_DAEMON: 'run', TS_E2E_HANDOVER: '/r/h.json' },
        { clear: TARGET_VARS }
      ),
      {
        MASON_URL: null,
        MASON_API_KEY: null,
        MASON_TARGET: null,
        MASON_PIN: null,
        MASON_DAEMON: 'run',
        TS_E2E_HANDOVER: '/r/h.json'
      }
    )
    assert.deepEqual(
      scopedEnv({ MASON_URL: 'https://mason.test' }, { clear: TARGET_VARS }),
      {
        MASON_API_KEY: null,
        MASON_TARGET: null,
        MASON_PIN: null,
        MASON_URL: 'https://mason.test'
      }
    )
    // A run handed a target clears a caller's MASON_TARGET and MASON_PIN: its MASON_CONFIG, the run's own, names no target.
    assert.deepEqual(
      scopedEnv(
        { MASON_URL: 'https://mason.test', MASON_API_KEY: 'k' },
        { clear: TARGET_VARS }
      ),
      {
        MASON_TARGET: null,
        MASON_PIN: null,
        MASON_URL: 'https://mason.test',
        MASON_API_KEY: 'k'
      }
    )
    assert.deepEqual(scopedEnv({ A: 'a' }), { A: 'a' })
  })
})
