import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  filmed,
  normalMotion,
  SLOWER,
  slowMotion,
  startFilm
} from './motionSteps'

describe('a scenario’s motion steps', function () {
  it('slows the page’s clock and lets it run on at its own pace', async function () {
    let real = 1000
    const frames: Array<(t: number) => void> = []
    const style = { id: '', textContent: '' }
    let added = false
    const performance = { now: () => real }
    const window: Record<string, any> = {
      requestAnimationFrame: (run: (t: number) => void) => frames.push(run)
    }
    const document = {
      getElementById: () => (added ? style : null),
      createElement: () => style,
      head: {
        append: () => {
          added = true
        }
      }
    }
    const page = {
      evaluate: async (script: string) =>
        // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
        new Function('performance', 'window', 'document', `return ${script}`)(
          performance,
          window,
          document
        )
    }
    await slowMotion(page)
    real += 300
    expect(performance.now()).equals(1000 + 300 / SLOWER)
    expect(style.textContent).includes('animation-duration')
    let given = 0
    window.requestAnimationFrame((t: number) => {
      given = t
    })
    frames[0](real)
    expect(given).equals(1100)
    await slowMotion(page, 6)
    real += 300
    expect(performance.now()).equals(1150)
    await normalMotion(page)
    expect(style.textContent).equals('')
    real += 50
    expect(performance.now()).equals(1200)
  })

  it('keeps the film a session made in the run’s directory, and when the step fails too', async function () {
    const run = mkdtempSync(join(tmpdir(), 'filmed-'))
    const calls: string[] = []
    const m = {
      startRecording: async ({ path }: { path: string }) => {
        calls.push(`start ${path}`)
      },
      stopRecording: async ({ path }: { path: string }) => {
        calls.push(`stop ${path}`)
        return { data: `recordings/${path}-2.mp4` }
      },
      artifact: async (file: string) => {
        calls.push(file)
        return Buffer.from('film')
      }
    }
    try {
      const failed = await filmed(
        { artifact: name => join(run, name) },
        m,
        'a.mp4',
        async () => {
          throw new Error('no')
        }
      ).then(
        () => false,
        () => true
      )
      expect(failed).equals(true)
      expect(calls).deep.equals(['start a', 'stop a', 'recordings/a-2.mp4'])
      expect(readFileSync(join(run, 'a.mp4'), 'utf8')).equals('film')
    } finally {
      rmSync(run, { recursive: true })
    }
  })

  it('films from where a walk says to its end, and fails where no film starts', async function () {
    const run = mkdtempSync(join(tmpdir(), 'filmed-'))
    const calls: string[] = []
    const m = {
      startRecording: async ({ path }: { path: string }) => {
        calls.push(`start ${path}`)
      },
      stopRecording: async ({ path }: { path: string }) => {
        calls.push(`stop ${path}`)
        return {}
      },
      artifact: async () => Buffer.from('film')
    }
    const ctx = { artifact: (name: string) => join(run, name) }
    try {
      const stop = await startFilm(ctx, m, 'b.mp4')
      calls.push('the walk')
      await stop()
      expect(calls).deep.equals(['start b', 'the walk', 'stop b'])
      expect(readFileSync(join(run, 'b.mp4'), 'utf8')).equals('film')
      const error = await startFilm(
        ctx,
        {
          startRecording: async () => {
            throw new Error('no camera')
          }
        },
        'c.mp4'
      ).then(
        () => undefined,
        (e: unknown) => e
      )
      expect(String(error)).includes('no camera')
    } finally {
      rmSync(run, { recursive: true })
    }
  })
})
