import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import { runCleanups, withCleanups } from './cleanups'

describe("a conversation scenario's cleanups", function () {
  it('runs every cleanup in order', async function () {
    const ran: string[] = []
    await runCleanups([
      () => ran.push('scenarios'),
      async () => {
        await Promise.resolve()
        ran.push('observations')
      },
      () => ran.push('session')
    ])
    expect(ran).to.deep.equal(['scenarios', 'observations', 'session'])
  })

  it('still closes the session when an earlier cleanup throws, then throws the first failure', async function () {
    const ran: string[] = []
    let failure: unknown
    try {
      await runCleanups([
        () => {
          throw new Error('observations not written')
        },
        () => {
          throw new Error('second')
        },
        () => ran.push('session')
      ])
    } catch (error) {
      failure = error
    }
    expect(ran).to.deep.equal(['session'])
    expect(String(failure)).to.include('observations not written')
  })

  it("keeps the scenario's own error when a cleanup also fails", async function () {
    const ran: string[] = []
    const logged: string[] = []
    const error = console.error
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    }
    let failure: unknown
    try {
      await withCleanups(async () => {
        throw new BlockedError('needs a capability')
      }, [
        () => {
          throw new Error('session would not close')
        },
        () => ran.push('engines')
      ])
    } catch (caught) {
      failure = caught
    } finally {
      console.error = error
    }
    expect(failure).to.be.instanceOf(BlockedError)
    expect(ran).to.deep.equal(['engines'])
    expect(logged.join('\n')).to.include('session would not close')
  })

  it('throws the first cleanup failure when the scenario itself passed', async function () {
    let failure: unknown
    try {
      await withCleanups(
        async () => 'done',
        [
          () => {
            throw new Error('observations not written')
          }
        ]
      )
    } catch (caught) {
      failure = caught
    }
    expect(String(failure)).to.include('observations not written')
  })

  it("answers the scenario's result when it and its cleanups pass", async function () {
    expect(await withCleanups(async () => 'done', [() => undefined])).to.equal(
      'done'
    )
  })
})
