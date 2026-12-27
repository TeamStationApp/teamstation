import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  pageTaskResult,
  pageTaskScript,
  startPageTask,
  type TaskPage
} from './pageTask'

/** A page that runs its scripts here, with frames drawn on a timer. */
function localPage(): { page: TaskPage; window: any; waits: string[] } {
  const window: any = {}
  const waits: string[] = []
  const run = (script: string): unknown =>
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
    new Function('window', 'requestAnimationFrame', `return (${script})`)(
      window,
      (done: () => void) => setTimeout(done, 5)
    )
  return {
    window,
    waits,
    page: {
      evaluate: async (script: string) => await run(script),
      waitForFunction: async (script, options = {}) => {
        waits.push(`${script} ${options.timeout}`)
        const end = Date.now() + (options.timeout ?? 1000)
        while (run(script) !== true) {
          if (Date.now() > end) throw new Error(`timed out: ${script}`)
          await new Promise(resolve => setTimeout(resolve, 2))
        }
        return true
      }
    }
  }
}

describe('page tasks', () => {
  it('starts a task, returns at once, and hands back its answer', async () => {
    const { page, window, waits } = localPage()
    await startPageTask(
      page,
      'count',
      'new Promise(resolve => setTimeout(() => resolve([1, 2]), 30))'
    )
    expect(window.qaTasks.count.started).equals(true)
    expect(window.qaTasks.count.done).equals(false)
    expect(await pageTaskResult<number[]>(page, 'count', 500)).deep.equals([
      1, 2
    ])
    expect(waits).deep.equals(['window.qaTasks["count"].done === true 500'])
  })

  it('fails with the error of a task that threw, at once or later', async () => {
    const { page } = localPage()
    await startPageTask(
      page,
      'now',
      '(() => { throw new Error("no scene") })()'
    )
    let error = await pageTaskResult(page, 'now', 500).catch((e: unknown) => e)
    expect(String(error)).contains('The page task now failed: Error: no scene')
    await startPageTask(page, 'later', 'Promise.reject(new Error("lost"))')
    error = await pageTaskResult(page, 'later', 500).catch((e: unknown) => e)
    expect(String(error)).contains('The page task later failed: Error: lost')
  })

  it('fails when the page does not answer that the task started', async () => {
    const { page } = localPage()
    const error = await startPageTask(
      { ...page, evaluate: async () => undefined },
      'gone',
      '1'
    ).catch((e: unknown) => e)
    expect(String(error)).contains('The page task gone did not start')
  })

  it('keeps each task by its own name', () => {
    expect(pageTaskScript('a"b', '1')).contains(
      'window.qaTasks["a\\"b"] = task'
    )
  })
})
