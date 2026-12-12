import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { Containment, STRAY_EVENTS, StrayError } from './contain.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))

describe('stray errors', () => {
  it('goes to the scope that raised it, and only that one', async () => {
    const proc = new EventEmitter()
    const containment = new Containment({ proc })
    const uninstall = containment.install()
    let release
    const other = containment.within(
      'other',
      async () =>
        await containment.guard(new Promise(resolve => (release = resolve)))
    )
    const own = containment.within('own', async () => {
      setTimeout(
        () =>
          proc.emit(
            'unhandledRejection',
            new Error('startRecording is not supported')
          ),
        1
      )
      return await containment.guard(new Promise(() => {}))
    })
    await assert.rejects(
      own,
      error =>
        error instanceof StrayError &&
        error.event === 'unhandledRejection' &&
        error.message ===
          'an unhandled rejection during the scenario: startRecording is not supported'
    )
    release('other finished')
    assert.equal(await other, 'other finished')
    uninstall()
    for (const event of STRAY_EVENTS) assert.equal(proc.listenerCount(event), 0)
  })

  it('goes to every running scope when it comes from outside them, and is only logged when none runs', async () => {
    const proc = new EventEmitter()
    const said = []
    const containment = new Containment({ proc, say: line => said.push(line) })
    const uninstall = containment.install()
    proc.emit('uncaughtException', new TypeError('nobody'))
    assert.deepEqual(said, [
      'an uncaught exception with no scenario running: nobody (the sweep carries on)'
    ])
    const runs = ['a', 'b'].map(label =>
      containment.within(
        label,
        async () => await containment.guard(new Promise(() => {}))
      )
    )
    await tick()
    proc.emit('uncaughtException', 'thrown from the sweep')
    for (const run of runs)
      await assert.rejects(
        run,
        /^StrayError: an uncaught exception during the scenario: thrown from the sweep$/
      )
    uninstall()
  })

  it('ignores what a scope raises after it ended, keeps the first fault, and checks it', async () => {
    const proc = new EventEmitter()
    const said = []
    const containment = new Containment({ proc, say: line => said.push(line) })
    const uninstall = containment.install()
    // An abandoned scenario's leftover: a timer it set, firing after its scope ended.
    let fired
    const leftover = new Promise(resolve => (fired = resolve))
    await containment.within('gone', async () => {
      setTimeout(
        () => fired(proc.emit('unhandledRejection', new Error('leftover'))),
        1
      )
    })
    await leftover
    assert.deepEqual(said, [
      'an unhandled rejection during the scenario: leftover (from gone, which has ended; ignored)'
    ])
    await assert.rejects(
      containment.within('twice', async () => {
        proc.emit('unhandledRejection', new Error('first'))
        proc.emit('unhandledRejection', new Error('second'))
        containment.check()
      }),
      /: first$/
    )
    // Outside any scope there is nothing to check, and guard just awaits.
    containment.check()
    assert.equal(await containment.guard(Promise.resolve(7)), 7)
    uninstall()
  })

  it('shares one listener between nested installs, until the last is undone', () => {
    const proc = new EventEmitter()
    const containment = new Containment({ proc })
    const outer = containment.install()
    const inner = containment.install()
    assert.equal(proc.listenerCount('unhandledRejection'), 1)
    inner()
    inner()
    assert.equal(proc.listenerCount('uncaughtException'), 1)
    outer()
    assert.equal(proc.listenerCount('uncaughtException'), 0)
  })

  it('keeps a real process alive through an unawaited rejection and a timer throw', async () => {
    const module = fileURLToPath(new URL('./contain.mjs', import.meta.url))
    const script = `
      import { Containment } from ${JSON.stringify(module)}
      const containment = new Containment({ say: line => console.log('said', line) })
      containment.install()
      const run = label => containment.within(label, async () => {
        const background = (async () => { await new Promise(resolve => setTimeout(resolve, 5)); throw new Error(label + ' background failed') })()
        await containment.guard(new Promise(resolve => setTimeout(resolve, 50)))
        return await background
      }).then(() => 'passed', error => error.message)
      const timer = containment.within('timer', async () => {
        setTimeout(() => { throw new Error('timer threw') }, 5)
        return await containment.guard(new Promise(() => {}))
      }).then(() => 'passed', error => error.message)
      const ok = containment.within('ok', async () => 'passed')
      console.log(JSON.stringify(await Promise.all([run('rec'), timer, ok])))
      setTimeout(() => { throw new Error('outside') }, 1)
      setTimeout(() => console.log('alive'), 20)
    `
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--input-type=module',
      '-e',
      script
    ])
    const lines = stdout.trim().split('\n')
    assert.deepEqual(JSON.parse(lines[0]), [
      'an unhandled rejection during the scenario: rec background failed',
      'an uncaught exception during the scenario: timer threw',
      'passed'
    ])
    assert.deepEqual(lines.slice(1), [
      'said an uncaught exception with no scenario running: outside (the sweep carries on)',
      'alive'
    ])
  })
})
