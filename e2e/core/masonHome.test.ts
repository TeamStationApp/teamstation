import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { beforeEach, describe, it } from 'mocha'

import {
  masonChildEnv,
  masonClientEnv,
  requireInProcessMasonHome,
  requireMasonHomes
} from './masonHome'
import {
  isWithin,
  MASON_HOME_VARS,
  MasonHomeRefused,
  masonHomes,
  realPath
} from './masonHome.cjs'
import { fakeMasonHomes } from './masonHomeFakes'
import { BlockedError } from './result'
import { inRun } from './runScope'

const UNDER_RUNNER =
  'run under the end-to-end runner (npm run e2e -- run | exec)'

function refusal(check: () => unknown): string {
  try {
    check()
  } catch (error) {
    expect(error).instanceOf(BlockedError)
    return (error as Error).message
  }
  throw new Error('expected a refusal')
}

/**
 * Each case has a home of its own in the system's temporary directory, as
 * both HOME and this user's home (injected), so nothing real is touched: the
 * real home's `.mason` is never looked at.
 */
describe("the run's Mason homes", function () {
  let dir: string
  let home: string
  let other: string
  let good: Record<string, string>
  let options: { homedir: () => string }
  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'mason-home-guard-'))
    home = join(dir, 'home')
    other = join(dir, 'user')
    mkdirSync(join(home, '.mason', 'daemon'), { recursive: true })
    mkdirSync(join(other, '.mason'), { recursive: true })
    good = { HOME: home, ...fakeMasonHomes(join(dir, 'scratch')) }
    options = { homedir: () => other }
  })

  it('answers the three when each is absolute and outside ~/.mason, whether or not it exists yet', function () {
    expect(requireMasonHomes(good, options)).deep.equals({
      MASON_DAEMON_HOME: join(dir, 'scratch', 'mason', 'daemon'),
      MASON_CONFIG: join(dir, 'scratch', 'mason', 'config.json'),
      TS_E2E_MASON_HOME: join(dir, 'scratch', 'mason', 'home')
    })
    // A name that only starts like `.mason` is not inside it.
    expect(
      requireMasonHomes(
        { ...good, MASON_DAEMON_HOME: join(home, '.mason-run', 'daemon') },
        options
      ).MASON_DAEMON_HOME
    ).equals(join(home, '.mason-run', 'daemon'))
    expect(MASON_HOME_VARS).deep.equals([
      'MASON_DAEMON_HOME',
      'MASON_CONFIG',
      'TS_E2E_MASON_HOME'
    ])
  })

  it('refuses each one unset or empty, naming it: a script run by hand never falls back to ~/.mason', function () {
    expect(refusal(() => requireMasonHomes({ HOME: home }, options))).equals(
      `MASON_DAEMON_HOME is not set: ${UNDER_RUNNER}; a Mason client is never started without the run's own homes, so it never falls back to ~/.mason`
    )
    for (const name of MASON_HOME_VARS) {
      for (const unset of [undefined, '']) {
        expect(
          refusal(() => requireMasonHomes({ ...good, [name]: unset }, options))
        ).includes(`${name} is not set: ${UNDER_RUNNER}`)
      }
    }
  })

  it('refuses a relative path', function () {
    for (const name of MASON_HOME_VARS) {
      expect(
        refusal(() =>
          requireMasonHomes({ ...good, [name]: 'mason/here' }, options)
        )
      ).equals(`${name}=mason/here is not an absolute path: ${UNDER_RUNNER}`)
    }
  })

  it("refuses each one inside HOME's .mason, or this user's, or .mason itself", function () {
    for (const name of MASON_HOME_VARS) {
      for (const root of [home, other]) {
        for (const path of [
          join(root, '.mason'),
          join(root, '.mason', 'daemon'),
          join(root, '.mason', 'not', 'yet', 'there')
        ]) {
          const message = refusal(() =>
            requireMasonHomes({ ...good, [name]: path }, options)
          )
          expect(message).includes(`${name}=${path} puts Mason in `)
          expect(message).includes(
            `inside ${join(realpathSync(root), '.mason')}: that is the machine's own Mason home`
          )
        }
      }
    }
  })

  it('refuses one that reaches ~/.mason through a symlink, a dangling one included, or through a symlinked HOME', function () {
    const link = join(dir, 'link')
    symlinkSync(join(home, '.mason'), link)
    expect(
      refusal(() =>
        requireMasonHomes(
          { ...good, MASON_DAEMON_HOME: join(link, 'daemon') },
          options
        )
      )
    ).includes(`inside ${join(realpathSync(home), '.mason')}`)
    // A link whose target is not there yet still points into ~/.mason.
    const dangling = join(dir, 'dangling')
    symlinkSync(join(other, '.mason', 'later'), dangling)
    expect(
      refusal(() =>
        requireMasonHomes({ ...good, MASON_CONFIG: dangling }, options)
      )
    ).includes(`MASON_CONFIG=${dangling} puts Mason in`)
    // A relative link, read from its own directory.
    mkdirSync(join(dir, 'scratch'))
    symlinkSync(join('..', 'home', '.mason'), join(dir, 'scratch', 'rel'))
    expect(
      refusal(() =>
        requireMasonHomes(
          { ...good, TS_E2E_MASON_HOME: join(dir, 'scratch', 'rel', 'x') },
          options
        )
      )
    ).includes('TS_E2E_MASON_HOME=')
    // HOME itself a symlink: its .mason is the real one.
    const linkedHome = join(dir, 'linked-home')
    symlinkSync(home, linkedHome)
    expect(
      refusal(() =>
        requireMasonHomes(
          {
            ...good,
            HOME: linkedHome,
            MASON_DAEMON_HOME: join(home, '.mason', 'daemon')
          },
          options
        )
      )
    ).includes('MASON_DAEMON_HOME=')
  })

  it('refuses the real HOME as TS_E2E_MASON_HOME: a client command there keeps its store in ~/.mason', function () {
    for (const root of [home, other]) {
      expect(
        refusal(() =>
          requireMasonHomes({ ...good, TS_E2E_MASON_HOME: root }, options)
        )
      ).includes(`TS_E2E_MASON_HOME=${root} puts Mason in`)
    }
  })

  it('refuses a symlink loop rather than following it forever', function () {
    symlinkSync(join(dir, 'b'), join(dir, 'a'))
    symlinkSync(join(dir, 'a'), join(dir, 'b'))
    expect(
      refusal(() =>
        requireMasonHomes(
          { ...good, MASON_DAEMON_HOME: join(dir, 'a', 'daemon') },
          options
        )
      )
    ).includes('too many symbolic links')
  })

  it('compares without case on a Mac and on Windows, and with it elsewhere', function () {
    expect(isWithin('/u/X/.MASON/d', '/u/x/.mason', 'darwin')).equals(true)
    expect(isWithin('/u/x/.MASON/d', '/u/x/.mason', 'linux')).equals(false)
    expect(isWithin('/u/x/.mason', '/u/x/.mason', 'linux')).equals(true)
    expect(isWithin('/u/x/.masonry', '/u/x/.mason', 'linux')).equals(false)
    expect(isWithin('/u/x', '/', 'linux')).equals(true)
    expect(realPath(join(dir, 'none', 'yet'))).equals(
      join(realpathSync(dir), 'none', 'yet')
    )
    expect(realPath('/')).equals('/')
  })

  it("gives a child the run's homes, and a client command HOME at TS_E2E_MASON_HOME", function () {
    const child = masonChildEnv({ ...good, PATH: '/bin', UNSET: undefined })
    expect(child).deep.equals({ ...good, PATH: '/bin' })
    expect(child.HOME).equals(home)
    const client = masonClientEnv({ ...good, PATH: '/bin' })
    expect(client.HOME).equals(good.TS_E2E_MASON_HOME)
    expect(client.MASON_DAEMON_HOME).equals(good.MASON_DAEMON_HOME)
    expect(client.PATH).equals('/bin')
    expect(refusal(() => masonClientEnv({ HOME: home }))).includes(
      'MASON_DAEMON_HOME is not set'
    )
    expect(refusal(() => masonChildEnv({ HOME: home }))).includes(
      'MASON_DAEMON_HOME is not set'
    )
    // By default, the run's environment.
    const run = fakeMasonHomes(join(dir, 'run'))
    inRun({ env: { ...run, HOME: home } }, () => {
      expect(masonChildEnv(undefined, options).MASON_CONFIG).equals(
        run.MASON_CONFIG
      )
      expect(masonClientEnv(undefined, options).HOME).equals(
        run.TS_E2E_MASON_HOME
      )
      expect(requireMasonHomes(undefined, options)).deep.equals(run)
    })
  })

  it("lets a client in this process connect only when this process's MASON_DAEMON_HOME and MASON_CONFIG are the run's and it has no caller target", function () {
    expect(
      requireInProcessMasonHome(good, { ...good }, options).MASON_CONFIG
    ).equals(good.MASON_CONFIG)
    // The same directory through a symlink.
    mkdirSync(good.MASON_DAEMON_HOME, { recursive: true })
    const link = join(dir, 'daemon-link')
    symlinkSync(good.MASON_DAEMON_HOME, link)
    expect(
      requireInProcessMasonHome(
        good,
        { ...good, MASON_DAEMON_HOME: link },
        options
      ).MASON_DAEMON_HOME
    ).equals(good.MASON_DAEMON_HOME)
    for (const own of [undefined, '', join(dir, 'elsewhere')]) {
      expect(
        refusal(() =>
          requireInProcessMasonHome(good, { MASON_DAEMON_HOME: own }, options)
        )
      ).equals(
        `the Mason client in this process reads this process's MASON_DAEMON_HOME (${own == null || own === '' ? 'unset' : own}), not the run's (${good.MASON_DAEMON_HOME}): it would use another daemon home; ${UNDER_RUNNER}`
      )
    }
    // A daemon the client starts inherits this process's environment: its MASON_CONFIG unset (Mason's
    // default ~/.mason/config.json) or not the run's is refused.
    for (const config of [
      undefined,
      '',
      join(dir, 'elsewhere', 'config.json')
    ]) {
      expect(
        refusal(() =>
          requireInProcessMasonHome(
            good,
            { ...good, MASON_CONFIG: config },
            options
          )
        )
      ).equals(
        `a daemon the Mason client in this process starts reads this process's MASON_CONFIG (${config == null || config === '' ? `unset: Mason's default ~/.mason/config.json` : config}), not the run's (${good.MASON_CONFIG}); ${UNDER_RUNNER}`
      )
    }
    // Nor do the run's homes resolve into this process's own ~/.mason (a HOME of its own whose .mason is the run's directory).
    const processHome = join(dir, 'process-home')
    mkdirSync(join(dir, 'scratch', 'mason'), { recursive: true })
    mkdirSync(processHome, { recursive: true })
    symlinkSync(join(dir, 'scratch', 'mason'), join(processHome, '.mason'))
    expect(
      refusal(() =>
        requireInProcessMasonHome(good, { ...good, HOME: processHome }, options)
      )
    ).includes(
      `this process's MASON_DAEMON_HOME=${good.MASON_DAEMON_HOME} puts Mason in`
    )
    // A caller's MASON_TARGET or MASON_PIN, which a daemon would inherit, is refused; the run's own, or none, is not.
    for (const name of ['MASON_TARGET', 'MASON_PIN']) {
      expect(
        refusal(() =>
          requireInProcessMasonHome(
            good,
            { ...good, [name]: 'callers' },
            options
          )
        )
      ).equals(
        `this process's ${name} is callers, not the run's (none): a daemon the Mason client in this process starts would inherit a target of the caller's; ${UNDER_RUNNER}`
      )
      expect(
        requireInProcessMasonHome(
          { ...good, [name]: 'runs' },
          { ...good, [name]: 'runs' },
          options
        ).MASON_CONFIG
      ).equals(good.MASON_CONFIG)
      expect(
        requireInProcessMasonHome(good, { ...good, [name]: '' }, options)
          .MASON_CONFIG
      ).equals(good.MASON_CONFIG)
    }
    // The run's own homes are checked first.
    expect(
      refusal(() =>
        requireInProcessMasonHome({ HOME: home }, { ...good }, options)
      )
    ).includes('MASON_DAEMON_HOME is not set')
    // By default the run's variables and this process's environment.
    const run = fakeMasonHomes(join(dir, 'run'))
    inRun({ env: { ...run, HOME: home } }, () => {
      expect(
        refusal(() => requireInProcessMasonHome(undefined, undefined, options))
      ).includes(`not the run's (${run.MASON_DAEMON_HOME})`)
    })
  })

  it('refuses in plain JavaScript with its own error, which the harness reports as Blocked, and passes any other error on', function () {
    expect(() => masonHomes({}, options)).throws(
      MasonHomeRefused,
      'MASON_DAEMON_HOME is not set'
    )
    const broken = {
      get MASON_DAEMON_HOME(): string {
        throw new TypeError('unreadable')
      }
    }
    expect(() => requireMasonHomes(broken, options)).throws(
      TypeError,
      'unreadable'
    )
    expect(new MasonHomeRefused('x').name).equals('MasonHomeRefused')
  })
})
