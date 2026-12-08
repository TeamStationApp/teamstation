import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { fakeMasonHomes } from './masonHomeFakes'
import { runLegacy } from './runLegacy'

/**
 * A legacy script, run as a real child, that writes the Mason homes and HOME
 * it was given to `PROBE_OUT`. Its header names its own daemon home, in
 * `~/.mason`, which the run's must replace.
 */
function probeScript(dir: string): string {
  const file = join(dir, 'masonHomeProbe.mjs')
  writeFileSync(
    file,
    `// MASON_DAEMON_HOME=$HOME/.mason/daemon node ${file}
import { writeFileSync } from 'node:fs'
const { MASON_DAEMON_HOME, MASON_CONFIG, TS_E2E_MASON_HOME, HOME } = process.env
writeFileSync(process.env.PROBE_OUT, JSON.stringify({ MASON_DAEMON_HOME, MASON_CONFIG, TS_E2E_MASON_HOME, HOME }))
`
  )
  return file
}

describe('a legacy script under Mason, as a real child', function () {
  this.timeout(30_000)
  let dir: string
  let original: NodeJS.ProcessEnv
  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'run-legacy-homes-'))
    original = process.env
    // The run log goes under HOME's artifacts: this test's own HOME.
    process.env = { ...original, HOME: join(dir, 'home') }
  })
  afterEach(function () {
    process.env = original
  })

  it("hands the script the run's Mason homes, over its header's, and leaves HOME alone", async function () {
    const homes = fakeMasonHomes(join(dir, 'scratch'))
    const out = join(dir, 'seen.json')
    const ran = await runLegacy(
      probeScript(dir),
      dir,
      { ...process.env, ...homes },
      20_000,
      { env: { PROBE_OUT: out } }
    )
    expect(ran.status).equals('passed')
    expect(JSON.parse(readFileSync(out, 'utf8'))).deep.equals({
      ...homes,
      HOME: join(dir, 'home')
    })
  })

  it('blocks the script, and never starts it, without the run’s Mason homes or with one in ~/.mason', async function () {
    const out = join(dir, 'seen.json')
    const file = probeScript(dir)
    const unset = await runLegacy(file, dir, { ...process.env }, 20_000, {
      env: { PROBE_OUT: out }
    })
    expect(unset).deep.include({ status: 'blocked', exit: 2 })
    expect(unset.reason).includes('MASON_DAEMON_HOME is not set')
    const inside = await runLegacy(
      file,
      dir,
      {
        ...process.env,
        ...fakeMasonHomes(join(dir, 'scratch')),
        MASON_CONFIG: join(dir, 'home', '.mason', 'config.json')
      },
      20_000,
      { env: { PROBE_OUT: out } }
    )
    expect(inside).deep.include({ status: 'blocked', exit: 2 })
    expect(inside.reason).includes('MASON_CONFIG=')
    expect(existsSync(out)).equals(false)
  })
})
