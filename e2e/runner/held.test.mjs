import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  HeldReleases,
  RUN_RELEASE_GRACE_MS,
  SIGNAL_EXIT_CODES
} from './held.mjs'

describe('the held releases', () => {
  it('runs every registered release once, together, and marks itself stopped', async () => {
    const held = new HeldReleases()
    const order = []
    let letFirstGo
    held.add(async () => {
      order.push('first began')
      await new Promise(resolve => (letFirstGo = resolve))
      order.push('first ended')
    })
    held.add(async () => order.push('second ran'))
    assert.equal(held.stopped, false)
    const all = held.releaseAll()
    assert.equal(held.stopped, true)
    // The second ran while the first was still under way: together, not one after the other.
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(order, ['first began', 'second ran'])
    letFirstGo()
    await all
    assert.deepEqual(order, ['first began', 'second ran', 'first ended'])
    assert.equal(held.held.size, 0)
    // Each once: a second releaseAll has nothing left to run.
    await held.releaseAll()
    assert.equal(order.length, 3)
  })

  it('unregisters a release with the function add answers', async () => {
    const held = new HeldReleases()
    let ran = 0
    const remove = held.add(async () => ran++)
    held.add(async () => ran++)
    remove()
    assert.equal(held.held.size, 1)
    await held.releaseAll()
    assert.equal(ran, 1)
  })

  it('gives a stopped run 129 for SIGHUP, 130 for SIGINT and 143 for SIGTERM, and its runs a minute to let go', () => {
    assert.deepEqual(SIGNAL_EXIT_CODES, {
      SIGHUP: 129,
      SIGINT: 130,
      SIGTERM: 143
    })
    assert.equal(RUN_RELEASE_GRACE_MS, 60_000)
  })
})
