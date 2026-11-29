import { expect } from 'chai'
import { describe, it } from 'mocha'

import { runCleanups } from './cleanups'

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
})
