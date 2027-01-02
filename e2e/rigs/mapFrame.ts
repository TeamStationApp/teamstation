import type { Web } from '../core/webReads'

/**
 * The web maps' frame, read and tapped through Mason. A map draws in
 * `/mapFrame.html` under a sandbox that leaves it an opaque origin, so no
 * script of the page can enter it: Mason's `switchFrame` selects it, the step
 * runs in it, and the page is selected again after, whatever the step did.
 * Scripts sent here are expressions, given as strings.
 */

/** Every map frame of the page. */
export const MAP_FRAMES = 'iframe[src$="/mapFrame.html"]'

const POLL_MS = 250

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Runs `step` with the map frame on show selected. A screen covered by the
 * top of the stack stays mounted, hidden, with its own map frame in it.
 */
async function inside<T>(
  web: Web,
  step: () => Promise<T>,
  timeout: number
): Promise<T> {
  const index = await web.web.evaluate(
    (css: string) =>
      [...document.querySelectorAll(css)].findIndex(
        node => getComputedStyle(node).visibility === 'visible'
      ),
    MAP_FRAMES
  )
  if (index < 0) throw new Error('No map frame is on show')
  await web.m.command('switchFrame', {
    selector: { css: MAP_FRAMES },
    index,
    timeout: Math.max(1, Math.ceil(timeout))
  })
  try {
    return await step()
  } finally {
    await web.m.command('switchFrame', { top: true })
  }
}

/** One read of the frame on show, by way of JSON: null for undefined. */
async function read<T>(
  web: Web,
  expression: string,
  timeout: number
): Promise<T> {
  const reply = (await inside(
    web,
    async () =>
      await web.m.evalBrowserScript({
        script: `return JSON.stringify((${expression}) ?? null)`
      }),
    timeout
  )) as { data?: unknown }
  return JSON.parse(String(reply.data)) as T
}

/**
 * Tries `attempt`, given the time left, until it answers something but
 * undefined. A frame between documents refuses a read, or is gone before its
 * answer, so one that throws is tried again and the last error is in what
 * running out throws.
 */
async function retried<T>(
  what: string,
  timeout: number,
  attempt: (left: number) => Promise<T | undefined>
): Promise<T> {
  const deadline = Date.now() + timeout
  let last: Error | undefined
  for (;;) {
    try {
      const found = await attempt(Math.max(1000, deadline - Date.now()))
      if (found !== undefined) return found
      last = undefined
    } catch (error) {
      last = error as Error
    }
    if (Date.now() >= deadline)
      throw new Error(last === undefined ? what : `${what} (${last.message})`)
    await sleep(POLL_MS)
  }
}

/** An expression's value inside the map frame on show, once there is one. */
export async function inMapFrame<T>(
  web: Web,
  expression: string,
  timeout = 25000
): Promise<T> {
  const { value } = await retried(
    `The map frame never answered ${expression}`,
    timeout,
    async left => ({ value: await read<T>(web, expression, left) })
  )
  return value
}

/** Waits up to `timeout` for an expression to hold inside the map frame. */
export async function waitInMapFrame(
  web: Web,
  expression: string,
  timeout = 30000
): Promise<void> {
  await retried(
    `Never held in the map frame: ${expression}`,
    timeout,
    async left =>
      (await read<boolean>(web, `!!(${expression})`, left)) ? true : undefined
  )
}

/** Taps an element inside the map frame on show. */
export async function tapInMapFrame(
  web: Web,
  selector: string,
  timeout = 25000
): Promise<void> {
  await inside(
    web,
    async () => await web.m.tapOn({ css: selector, timeout }),
    timeout
  )
}

/** The middle of an element in the map frame, in the page's coordinates. */
export async function pointInMapFrame(
  web: Web,
  selector: string
): Promise<{ x: number; y: number }> {
  const inner = await inMapFrame<{ x: number; y: number }>(
    web,
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`
  )
  const outer = await web.web.evaluate((css: string) => {
    const shown = [...document.querySelectorAll(css)].find(
      node => getComputedStyle(node).visibility === 'visible'
    )
    if (shown === undefined) throw new Error('No map frame is on show')
    const box = shown.getBoundingClientRect()
    return { x: box.x + shown.clientLeft, y: box.y + shown.clientTop }
  }, MAP_FRAMES)
  return { x: outer.x + inner.x, y: outer.y + inner.y }
}
