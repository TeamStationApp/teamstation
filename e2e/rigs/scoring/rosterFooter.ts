import { tapPoint } from '../tapPoint'

/**
 * The roster sheet's footer on a phone: Back beside Save Rosters while it
 * holds no change, which closes it; Cancel once it holds one, which drops the
 * change and leaves the sheet open.
 */

export interface FooterNode {
  text?: string
  accessibilityText?: string
  id?: string
  enabled?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  children?: FooterNode[]
}

type Bounds = NonNullable<FooterNode['bounds']>

const flat = (node: FooterNode): FooterNode[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

const reads = (node: FooterNode, label: string): boolean =>
  (node.text ?? node.accessibilityText) === label

const middle = (b: Bounds): number => b.y + b.height / 2

/**
 * Where the footer draws `label`: level with Save Rosters. Safari's own
 * toolbar has a Back too, which leaves the page, and so has a page's header.
 */
export function footerButton(
  tree: FooterNode,
  label: 'Back' | 'Cancel'
): Bounds | undefined {
  const nodes = flat(tree)
  const save = nodes.find(
    node => reads(node, 'Save Rosters') && node.bounds != null
  )?.bounds
  if (save == null) return undefined
  return nodes.find(
    node =>
      reads(node, label) &&
      node.enabled !== false &&
      node.id !== 'BackButton' &&
      node.bounds != null &&
      Math.abs(middle(node.bounds) - middle(save)) < save.height / 2
  )?.bounds
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const press = async (m: any, bounds: Bounds): Promise<void> => {
  await m.tapOnPoint(
    tapPoint({ x: bounds.x + bounds.width / 2, y: middle(bounds) })
  )
}

/** Waits for the footer to draw one of `labels`, and presses the first it finds. */
async function pressFooter(
  m: any,
  labels: ReadonlyArray<'Back' | 'Cancel'>,
  timeout: number
): Promise<'Back' | 'Cancel'> {
  const until = Date.now() + timeout
  for (;;) {
    const tree = (await m.hierarchy()) as FooterNode
    for (const label of labels) {
      const bounds = footerButton(tree, label)
      if (bounds == null) continue
      await press(m, bounds)
      return label
    }
    if (Date.now() > until)
      throw new Error(`The roster footer shows no ${labels.join(' or ')}`)
    await pause(300)
  }
}

async function closed(m: any, timeout: number): Promise<void> {
  const until = Date.now() + timeout
  while (
    flat((await m.hierarchy()) as FooterNode).some(node =>
      reads(node, 'Save Rosters')
    )
  ) {
    if (Date.now() > until)
      throw new Error('The roster sheet stayed open after Back')
    await pause(300)
  }
}

/** Closes a roster sheet that holds no change, with its Back. */
export async function backFromRosters(m: any, timeout = 15000): Promise<void> {
  await pressFooter(m, ['Back'], timeout)
  await closed(m, timeout)
}

/** Closes the roster sheet unsaved: an edited one's Cancel first, then Back. */
export async function leaveRosters(m: any, timeout = 15000): Promise<void> {
  if ((await pressFooter(m, ['Cancel', 'Back'], timeout)) === 'Cancel')
    // Cancel is on its way out as Back comes in, in the same place.
    await pressFooter(m, ['Back'], timeout)
  await closed(m, timeout)
}

/**
 * Makes an edit that changes nobody's place but the last two batters': the
 * last but one is taken out of the shown side's order and added back, at its
 * end. A roster with no edit has nothing to save.
 */
export async function swapLastBatters(
  page: { evaluate: (script: string) => Promise<unknown> },
  tap: (label: string) => Promise<void>
): Promise<void> {
  await tap('Lineup')
  const until = Date.now() + 15000
  let batter: string | undefined
  while (batter == null) {
    const labels = (await page.evaluate(
      `Array.from(document.querySelectorAll('[data-roster-target^="lineup-"] [aria-label^="Remove "]')).map(node => node.getAttribute('aria-label'))`
    )) as string[]
    batter = labels.at(-2)?.replace(/^Remove /, '')
    if (batter == null) {
      if (Date.now() > until)
        throw new Error('The Lineup tab lists fewer than two batters')
      await pause(100)
    }
  }
  await tap(`Remove ${batter}`)
  await tap(`Add ${batter} to Lineup`)
}

/**
 * Waits until the footer's microphone, which eases in once the server says it
 * dictates, stands at its full width: Save Rosters gives it the room.
 */
export async function micAtRest(page: {
  evaluate: (script: string) => Promise<unknown>
}): Promise<void> {
  const until = Date.now() + 15000
  for (;;) {
    const whole = await page.evaluate(`(() => {
      // The column's width is what eases; the microphone in it never changes.
      const mic = document.querySelector('[data-testid="Roster mic column"]')
      const save = document.querySelector('[aria-label="Save Rosters"]')
      if (mic === null || save === null) return false
      const { width } = mic.getBoundingClientRect()
      return Math.abs(width - save.getBoundingClientRect().height - 12) < 0.5
    })()`)
    if (whole === true) return
    if (Date.now() > until)
      throw new Error('The roster microphone never stood at its full width')
    await pause(100)
  }
}
