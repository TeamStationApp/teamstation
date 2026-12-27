/**
 * A page script run as the page's own task: started, then left to run while
 * the scenario goes on. Mason carries out a session's steps one at a time,
 * so a page script that is still running holds every step sent after it: a
 * sampler that waits for a motion would hold the tap that starts it. A task
 * answers once it has drawn its first frame, in the same step that started
 * it, and goes on running; the spec acts, then waits for its answer.
 */

/** What a task needs of a page: its reads and waits, in page script. */
export interface TaskPage {
  evaluate: (script: string) => Promise<unknown>
  waitForFunction: (
    script: string,
    options?: { timeout?: number; polling?: number }
  ) => Promise<unknown>
}

/** Where the page keeps the task `name`. */
const slot = (name: string): string => `window.qaTasks[${JSON.stringify(name)}]`

/**
 * The page script that starts `expression` (a value, or a promise of one) as
 * the task `name`. The task counts as started from the first frame drawn
 * after the expression began, so its own first frame has come; it ends with
 * the expression's value, or its error. The script itself answers true once
 * the task has started.
 */
export function pageTaskScript(name: string, expression: string): string {
  return `(() => {
  window.qaTasks = window.qaTasks || {}
  const task = { started: false, done: false }
  ${slot(name)} = task
  let running
  try {
    running = Promise.resolve(${expression})
  } catch (error) {
    running = Promise.reject(error)
  }
  return new Promise(started => {
    requestAnimationFrame(() => { task.started = true; started(true) })
    running.then(
      value => { task.value = value; task.done = true },
      error => { task.error = String((error && error.stack) || error); task.started = true; task.done = true; started(true) }
    )
  })
})()`
}

/**
 * Starts the task `name` and returns once its first frame has been drawn: one
 * step, so the spec's next input follows the task's start closely.
 */
export async function startPageTask(
  page: TaskPage,
  name: string,
  expression: string
): Promise<void> {
  if ((await page.evaluate(pageTaskScript(name, expression))) !== true)
    throw new Error(`The page task ${name} did not start`)
}

/** The task `name`'s answer, once it has one; its error, if it threw. */
export async function pageTaskResult<T>(
  page: TaskPage,
  name: string,
  timeoutMs: number
): Promise<T> {
  await page.waitForFunction(`${slot(name)}.done === true`, {
    timeout: timeoutMs,
    polling: 50
  })
  const task = (await page.evaluate(
    `({ value: ${slot(name)}.value, error: ${slot(name)}.error })`
  )) as { value: T; error?: string }
  if (task.error != null)
    throw new Error(`The page task ${name} failed: ${task.error}`)
  return task.value
}
