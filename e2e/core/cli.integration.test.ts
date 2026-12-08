import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { forgetStack, STACKS } from './attach'
import { main } from './cli'
import { readLegacy } from './legacy'
import type { MachineRemote } from './machine'
import { ROOT } from './manifest'
import { computeFreeze } from './modules'
import { trackedFiles } from './validate'

// Both read the checkout's tracked files through git.
describe('freeze and validate --strict', function () {
  this.timeout(120000)

  it('writes the freeze its roots compute, where --out says', async function () {
    const out = join(mkdtempSync(join(tmpdir(), 'e2e-freeze-')), 'freeze.json')
    const log = console.log
    const printed: string[] = []
    console.log = (line: string) => printed.push(line)
    try {
      expect(await main(['freeze', '--out', out])).equals(0)
    } finally {
      console.log = log
    }
    const written = JSON.parse(readFileSync(out, 'utf8'))
    expect(written).deep.equals(
      computeFreeze(trackedFiles(ROOT), readLegacy(ROOT), ROOT)
    )
    expect(JSON.parse(printed.join('\n'))).deep.equals({
      files: written.files.length,
      written: out
    })
  })

  it('prints how many rigs wait on their legacy category', async function () {
    const log = console.log
    const error = console.error
    const said: string[] = []
    console.log = () => undefined
    console.error = (line: string) => said.push(line)
    try {
      await main(['validate', '--strict'])
    } finally {
      console.log = log
      console.error = error
    }
    // Node prints a module's one-time DeprecationWarning (three's) through
    // console.error too, the first time anything loads it: only validate's
    // own lines are its answer.
    expect(
      said.filter(line => String(line).startsWith('validate:'))
    ).to.have.length(1)
    expect(said.find(line => String(line).startsWith('validate:'))).matches(
      /^validate: \d+ rig\(s\) wait for their legacy category before the lint reads them$/
    )
  })
  it('finds no spec that shapes a phone without declaring network-shaping', async function () {
    const log = console.log
    const error = console.error
    const printed: string[] = []
    console.log = (line: string) => printed.push(String(line))
    console.error = () => undefined
    try {
      await main(['validate', '--strict'])
    } finally {
      console.log = log
      console.error = error
    }
    const { problems } = JSON.parse(printed.join('\n')) as {
      problems: string[]
    }
    expect(
      problems.filter(problem => problem.includes('network-shaping'))
    ).deep.equals([])
  })
})

// A real provider child prints the handle the command attaches and seeds.
describe('stack up', function () {
  this.timeout(60000)

  it("seeds the baseline inside the stack's forward, and refuses a version 3 handle there", async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-stack-up-'))
    const id = `e2e-up-${process.pid}-${Date.now()}`
    const handle = join(dir, 'handle.json')
    writeFileSync(
      handle,
      JSON.stringify({
        version: 3,
        id,
        name: 'e2e-09',
        origin: 'https://e2e-09.example.test',
        api: 'https://e2e-09.example.test/api/v1',
        ssh: 'observer@203.0.113.9',
        serverLog: '/example/log/api.log',
        hlsRoot: '/example/media/videos',
        databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation'
      })
    )
    const provider = join(dir, 'provider.cjs')
    writeFileSync(
      provider,
      `console.log('${id}: teamstation develop'); console.log('handle: ' + ${JSON.stringify(handle)})\n`
    )
    const settings = join(dir, 'local.json')
    writeFileSync(
      settings,
      JSON.stringify({
        mailbox: 'mailbox@example.test',
        stackProvider: { command: [process.execPath, provider] }
      })
    )
    const calls: string[] = []
    const remoteFor = (machine: string): MachineRemote => {
      calls.push(machine)
      return {} as unknown as MachineRemote
    }
    const before = process.env.E2E_LOCAL_SETTINGS
    process.env.E2E_LOCAL_SETTINGS = settings
    let failure: unknown
    try {
      await main(['stack', 'up', '--ref', 'develop'], { remoteFor }).catch(
        (error: unknown) => {
          failure = error
        }
      )
      // Attached before the seed, as a stack the provider made always is.
      expect(existsSync(join(STACKS, `${id}.json`))).equals(true)
    } finally {
      if (before == null) delete process.env.E2E_LOCAL_SETTINGS
      else process.env.E2E_LOCAL_SETTINGS = before
      forgetStack(STACKS, id)
    }
    expect(String(failure)).contains(
      `stack "${id}" has a version 3 handle: take it down and bring it up again with stack up`
    )
    expect(calls).deep.equals([])
  })
})
