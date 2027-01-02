import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../core/spec'
import { motionWeb, MOVES } from '../app/motionPage.test'
import type { MeshSession } from '../umpires/web.test'
import { judged, motionPass } from './stateMotion'

/** A scenario's context, its artifacts in a directory of their own. */
function context(): { ctx: HarnessContext; motion: string } {
  const dir = mkdtempSync(join(tmpdir(), 'state-motion-'))
  const ctx = {
    artifact: (file: string) => join(dir, file)
  } as unknown as HarnessContext
  return { ctx, motion: join(dir, 'motion') }
}

const overlaid = (web: MeshSession & { dom: any }): boolean =>
  web.dom.window.document.getElementById('e2e-overlay-scrollbars') !== null

describe('state changes checked for motion', function () {
  this.timeout(20000)

  /** Judges a scenario of one change, which each run finds as `moves` says. */
  const judge = async (
    moves: number[][]
  ): Promise<{ motion: string; runs: number; error?: string }> => {
    const { ctx, motion } = context()
    let runs = 0
    const error = await judged(async given => {
      const web = motionWeb([moves[runs++]])
      const pass = motionPass(given, web)
      const report = await pass.moves('the card', async () => {
        expect(overlaid(web), 'scrollbars overlay the change').equals(true)
      })
      expect(overlaid(web), 'scrollbars after it').equals(false)
      expect(existsSync(report.strip!)).equals(true)
      pass.done()
    })(ctx).then(
      () => undefined,
      (caught: unknown) => String(caught)
    )
    return { motion, runs, error }
  }

  it('runs again what it finds, and fails on what it finds twice', async function () {
    const [clean, once, twice, unseen] = await Promise.all(
      [
        [MOVES.eased],
        [MOVES.snapped, MOVES.eased],
        [MOVES.snapped, MOVES.snapped],
        [MOVES.still, MOVES.still]
      ].map(judge)
    )
    expect(clean.runs).equals(1)
    expect(clean.error).equals(undefined)
    expect(existsSync(join(clean.motion, 'the-card.json'))).equals(true)
    expect(existsSync(join(clean.motion, 'again'))).equals(false)

    expect(once.runs).equals(2)
    expect(once.error).equals(undefined)
    for (const file of ['the-card-strip.html', 'again/the-card-strip.html'])
      expect(existsSync(join(once.motion, file)), file).equals(true)
    const { first, both } = JSON.parse(
      readFileSync(join(once.motion, 'findings.json'), 'utf8')
    ) as { first: unknown[]; both: unknown[] }
    expect([first.length, both.length]).deep.equals([1, 0])

    expect(twice.error).includes('motion flags, found twice')
    expect(unseen.error).includes('saw no change')
  })

  it('takes the overlaid scrollbars away after a change that throws', async function () {
    const web = motionWeb([])
    const error = await motionPass(context().ctx, web)
      .moves('the card', async () => {
        throw new Error('no such card')
      })
      .then(
        () => undefined,
        (caught: unknown) => String(caught)
      )
    expect(error).equals('Error: no such card')
    expect(overlaid(web)).equals(false)
  })
})
