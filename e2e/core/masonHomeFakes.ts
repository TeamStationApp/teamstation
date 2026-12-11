import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { after, before } from 'mocha'

import type { MasonHomes } from './masonHome'

let made = 0

/**
 * A run's three Mason homes as the end-to-end runner hands them, under a new
 * name in the system's temporary directory: never `~/.mason`. Nothing is
 * created; the guard takes paths that do not exist yet.
 */
export function fakeMasonHomes(
  dir = join(tmpdir(), `ts-e2e-mason-${process.pid}-${++made}`)
): MasonHomes {
  return {
    MASON_DAEMON_HOME: join(dir, 'mason', 'daemon'),
    MASON_CONFIG: join(dir, 'mason', 'config.json'),
    TS_E2E_MASON_HOME: join(dir, 'mason', 'home')
  }
}

/**
 * For a suite whose code starts a Mason client: this process carries fake
 * homes from its first test (mocha `before`) to its last (`after`, which
 * puts back what was there). Answers them.
 */
export function withFakeMasonHomes(): MasonHomes {
  const homes = fakeMasonHomes()
  const saved = new Map<string, string | undefined>()
  before(function () {
    for (const [name, value] of Object.entries(homes)) {
      saved.set(name, process.env[name])
      process.env[name] = value
    }
  })
  after(function () {
    for (const [name, value] of saved) {
      if (value == null) Reflect.deleteProperty(process.env, name)
      else process.env[name] = value
    }
  })
  return homes
}
