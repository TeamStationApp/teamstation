import { REQUEST_DEADLINE_MS } from '../../../src/common/api'
import type { HeroReader, HeroStage } from './heroMotion'

/**
 * A page that a step's words drive (`HeroStage`), whatever browser shows it
 * and whatever holds its requests: `people/slugs/show#motion` puts a Mason
 * browser on a stack behind it (`heroStack.ts`), the motion job a page of its
 * own over a stand-in server (`e2e/motion/heroScreens.ts`). A function sent to
 * the page closes over nothing and uses no `??` or `?.`: the page lacks the
 * helpers they are built to.
 */

export interface Point {
  x: number
  y: number
}

/** The middle of the control on show that says `label`. */
function middleOf(
  label: string,
  role: string | null,
  scroll: boolean
): Point | null {
  // The account button also says when notifications wait.
  const says = (node: Element): boolean =>
    (node.hasAttribute('aria-label')
      ? node.getAttribute('aria-label')
      : node.textContent)!
      .trim()
      .replace(/, notifications waiting$/, '') === label &&
    (role === null
      ? node.hasAttribute('role') || node.childElementCount === 0
      : node.getAttribute('role') === role)
  const found = [...document.querySelectorAll('*')].filter(says).reverse()
  // A sheet's or the top screen's own before the shell's around it.
  const own = (node: Element): boolean =>
    node.closest('[data-scene-role="top"], [aria-modal="true"]') !== null
  for (const node of [
    ...found.filter(own),
    ...found.filter(node => !own(node))
  ]) {
    const box = node.getBoundingClientRect()
    if (box.width === 0 || node.closest('[aria-hidden="true"]') !== null)
      continue
    if (scroll) {
      // Sideways no further than it takes: centred, a button at the right of
      // a row would drag the page over with it.
      node.scrollIntoView({ block: 'center', inline: 'nearest' })
      return { x: 0, y: 0 }
    }
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2]
    const top = document.elementFromPoint(x, y)
    if (top !== null && (node.contains(top) || top.contains(node)))
      return { x, y }
  }
  return null
}

/** Puts `text` in a field, as a paste over what it holds: whether it is there. */
function put(label: string, text: string): boolean {
  const field = [
    ...document.querySelectorAll<HTMLInputElement>(
      `input[aria-label="${label}"], textarea[aria-label="${label}"]`
    )
  ].findLast(node => node.closest('[aria-hidden="true"]') === null)
  if (field === undefined) return false
  field.focus()
  field.select()
  document.execCommand('insertText', false, text)
  return field.value === text
}

/** Where a slider's track begins and ends. */
function trackOf(label: string): { from: Point; to: Point } | null {
  const track = document.querySelector(`[aria-label="${label}"]`)
  if (track === null) return null
  const box = track.getBoundingClientRect()
  const y = box.top + box.height / 2
  return { from: { x: box.left + 24, y }, to: { x: box.right - 4, y } }
}

function shows(text: string): boolean {
  return document.body.innerText.toLowerCase().includes(text.toLowerCase())
}

/** Has the page find a browser not yet asked, that allows notifications. */
function unasked(): void {
  const asked = {
    permission: 'default',
    requestPermission: async () => (asked.permission = 'granted')
  }
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: asked
  })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: undefined
  })
}

export abstract class HeroDriver implements HeroStage {
  /** The rule each kind of request is under, whether it will fail, and since when. */
  private readonly held = new Map<
    string,
    { id: string; fails: boolean; since: number }
  >()

  /**
   * The last hold let go had lasted as long as the app waits for a read, so
   * the app may have given it up and be showing the copy it had kept.
   */
  heldTooLong = false

  /** `waitMs` is how long a step waits for what it names. */
  constructor(private readonly waitMs: number) {}

  protected abstract evaluate<A extends unknown[], R>(
    fn: (...args: A) => R,
    ...args: A
  ): Promise<Awaited<R>>

  protected abstract press(at: Point): Promise<void>
  protected abstract drag(from: Point, to: Point): Promise<void>
  /** Puts one kind of request under a rule of the fault server's. */
  protected abstract install(
    kind: string,
    action: 'defer' | 'fail' | 'hold-then-fail'
  ): Promise<string>

  /** How many requests a rule holds. */
  protected abstract holds(rule: string): Promise<number>
  protected abstract clearRule(rule: string): Promise<void>

  abstract open(path: string, reader: HeroReader | null): Promise<void>
  abstract codeFor(address: string): Promise<string>

  private async until(
    what: string,
    met: () => Promise<boolean>
  ): Promise<void> {
    const from = Date.now()
    while (!(await met())) {
      if (Date.now() - from > this.waitMs)
        throw new Error(
          `${what}: never; on show: ${JSON.stringify(await this.evaluate(() => document.body.innerText)).slice(0, 2500)}`
        )
      await new Promise(resolve => setTimeout(resolve, 30))
    }
  }

  private async under(
    kind: string,
    action: 'defer' | 'fail' | 'hold-then-fail'
  ): Promise<void> {
    await this.release(kind)
    this.heldTooLong = false
    this.held.set(kind, {
      id: await this.install(kind, action),
      fails: action === 'hold-then-fail',
      since: Date.now()
    })
  }

  async hold(kind: string, then: 'answer' | 'fail' = 'answer'): Promise<void> {
    await this.under(kind, then === 'fail' ? 'hold-then-fail' : 'defer')
  }

  async refuse(kind: string): Promise<void> {
    await this.under(kind, 'fail')
  }

  async waits(kind: string): Promise<void> {
    const rule = this.held.get(kind)
    if (rule === undefined) throw new Error(`${kind} is not held`)
    await this.until(
      `a held ${kind}`,
      async () => (await this.holds(rule.id)) > 0
    )
  }

  async release(kind: string): Promise<void> {
    const rule = this.held.get(kind)
    if (rule === undefined) return
    this.held.delete(kind)
    // What a held read asks again fails too, until it is released once more.
    if (rule.fails) await this.refuse(kind)
    await this.clearRule(rule.id)
    this.heldTooLong = Date.now() - rule.since >= REQUEST_DEADLINE_MS
  }

  /** Lets every request go. */
  async clear(): Promise<void> {
    const rules = [...this.held.values()]
    this.held.clear()
    for (const { id } of rules) await this.clearRule(id)
  }

  /** Where a control stands, once two looks in a row find it there. */
  private async still(label: string, role?: string): Promise<Point | null> {
    const at = await this.evaluate(middleOf, label, role ?? null, false)
    if (at == null) return null
    await new Promise(resolve => setTimeout(resolve, 60))
    const now = await this.evaluate(middleOf, label, role ?? null, false)
    return now != null &&
      Math.abs(now.x - at.x) < 1 &&
      Math.abs(now.y - at.y) < 1
      ? now
      : null
  }

  async tap(label: string, role?: string): Promise<void> {
    let at: Point | null = null
    await this.until(`pressing "${label}"`, async () => {
      at = await this.still(label, role)
      return at != null
    })
    await this.press(at!)
  }

  async tapUnless(label: string, text: string): Promise<void> {
    let at: Point | null = null
    await this.until(`pressing "${label}"`, async () => {
      at = await this.still(label)
      return at != null || (await this.evaluate(shows, text))
    })
    if (at != null) await this.press(at)
  }

  async near(label: string, role?: string): Promise<void> {
    await this.until(`finding "${label}"`, async () => {
      // What is still to come above it may move it on: look again until not.
      if ((await this.evaluate(middleOf, label, role ?? null, true)) == null)
        return false
      return (await this.still(label, role)) != null
    })
  }

  async fill(label: string, text: string): Promise<void> {
    await this.until(
      `filling "${label}"`,
      async () => await this.evaluate(put, label, text)
    )
  }

  async slide(label: string): Promise<void> {
    let track: { from: Point; to: Point } | null = null
    await this.until(`sliding "${label}"`, async () => {
      track = await this.evaluate(trackOf, label)
      return track != null
    })
    const { from, to } = track!
    await this.drag(from, to)
  }

  async asksForNotifications(): Promise<void> {
    await this.evaluate(unasked)
  }

  async sees(text: string): Promise<void> {
    await this.until(
      `showing "${text}"`,
      async () => await this.evaluate(shows, text)
    )
  }

  async gone(text: string): Promise<void> {
    await this.until(
      `"${text}" going`,
      async () => !(await this.evaluate(shows, text))
    )
  }
}
