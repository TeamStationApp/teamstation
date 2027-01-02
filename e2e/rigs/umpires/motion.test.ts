import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../core/spec'
import { motionWeb, MOVES } from '../app/motionPage.test'
import { type Motion, stateChanges } from './motion'

/** Makes one change of `move` in a browser, and answers what was made of it. */
async function changed(
  motion: Motion,
  move: number[]
): Promise<{ acted: number; dir: string; calls: string[]; error?: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'umpire-motion-'))
  const web = motionWeb([move])
  web.m.waitForAnimationToEnd = async () => {
    web.calls.push(['waitForAnimationToEnd', undefined])
  }
  const ctx = {
    artifact: (file: string) => join(dir, file)
  } as unknown as HarnessContext
  const { change, clean } = stateChanges(ctx, web, motion)
  let acted = 0
  await change('the card', async () => {
    acted++
  })
  const made = { acted, dir, calls: web.calls.map(([name]) => name) }
  try {
    clean()
  } catch (error) {
    return { ...made, error: String(error) }
  }
  return made
}

describe('umpire state changes', function () {
  this.timeout(20000)

  it('only makes the change and waits for its end when motion is off', async function () {
    const { acted, dir, calls, error } = await changed('off', MOVES.snapped)
    expect(acted).equals(1)
    expect(calls).deep.equals(['waitForAnimationToEnd'])
    expect(existsSync(join(dir, 'motion'))).equals(false)
    expect(error).equals(undefined)
  })

  it('checks each change, and is clean only when it was seen to ease', async function () {
    const [eased, snapped, still] = await Promise.all(
      [MOVES.eased, MOVES.snapped, MOVES.still].map(
        async move => await changed('normal', move)
      )
    )
    for (const { acted, dir } of [eased, snapped, still]) {
      expect(acted).equals(1)
      expect(existsSync(join(dir, 'motion', 'the-card-strip.html'))).equals(
        true
      )
    }
    expect(eased.error).equals(undefined)
    expect(snapped.error).includes('motion flags')
    expect(still.error).includes('motion checks that saw no change')
  })
})
