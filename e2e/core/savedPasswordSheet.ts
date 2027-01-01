import type { Bounds, FocusNode } from './typeInto'

/**
 * iOS's own sheet that offers a password saved for the site. Safari shows it
 * where the keyboard would be, so a field never gets a keyboard while it is
 * up. It is closed by its Close button and the saved password is left alone:
 * a test types its own. Its sentence is never read, being translated and
 * naming an account and a site.
 */
const SHEET = 'SFAutoFillInputView'
const CLOSE = 'xmark'
/** The button that fills the saved password, which no tap may reach. */
const FILL = 'FillPasswordButton'
/**
 * The bubble iOS 26 lays over a form instead, the keyboard up: a saved
 * account, and a Dismiss holding the same `xmark`. It covers the field after
 * the one it is for, whose taps are then lost.
 */
const BUBBLE = 'Suggested'

const LOOK_MS = 100
/** How long the sheet may take to come up once the bubble has gone. */
const SHEET_AFTER_MS = 1000

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const centreOf = (box: Bounds): { x: number; y: number } => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2
})

/** Whether `box` has a size and its centre is on `screen` (yes where the screen is unknown). */
function showing(screen: Bounds | undefined, box: Bounds): boolean {
  if (box.width <= 0 || box.height <= 0) return false
  if (screen == null) return true
  const { x, y } = centreOf(box)
  return (
    x >= screen.x &&
    x < screen.x + screen.width &&
    y >= screen.y &&
    y < screen.y + screen.height
  )
}

const descendants = (node: FocusNode): FocusNode[] =>
  (node.children ?? []).flatMap(child => [child, ...descendants(child)])

/**
 * Where the Close of iOS's saved-password sheet, or of its bubble, is, or
 * nothing when neither is on screen. `nodes` is the flattened tree, the screen
 * first. The sheet is known by its id and by holding both its buttons, the
 * bubble by its id outside a page, and only their own Close counts: a page can
 * have an `xmark` too. A closed sheet may stay listed below the screen, as iOS
 * leaves a closed keyboard.
 */
export function savedPasswordSheet(nodes: FocusNode[]): Bounds | undefined {
  return offerUp(nodes)?.close
}

/** Which of the two is up, the sheet or its bubble, and where its Close is. */
interface Offer {
  id: string
  close: Bounds
}

function offerUp(nodes: FocusNode[]): Offer | undefined {
  const screen = nodes[0]?.bounds
  for (const node of nodes) {
    const bubble = node.id === BUBBLE && node.inPage !== true
    if (node.id !== SHEET && !bubble) continue
    const inside = descendants(node)
    if (!bubble && !inside.some(({ id }) => id === FILL)) continue
    const close = inside.find(
      ({ id, bounds }) =>
        id === CLOSE && bounds != null && showing(screen, bounds)
    )
    if (close?.bounds != null)
      return { id: bubble ? BUBBLE : SHEET, close: close.bounds }
  }
  return undefined
}

const samePlace = (a: Bounds, b: Bounds): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * Closes the sheet when it is up, and waits until it has gone. Answers whether
 * it closed one. iOS 26 can answer the bubble's Close with the sheet, so the
 * other of the two, up once one was closed, is closed as well, each once, and
 * the sheet is still looked for `SHEET_AFTER_MS` after the bubble has gone.
 * Close is tapped at its centre, once it is in the same place in two looks: a
 * tap at a sheet still rising could land on the button that fills the saved
 * password, and a bare id could reach another `xmark`. Each wait gives up
 * after `ms` and fails naming `field`, because a tap at a field under the
 * sheet could fill that password; one look slow to answer can take all of
 * `ms`, so one more is always taken after it. `look` reads the tree, an empty
 * one being a tree that could not be read, which says nothing of the sheet;
 * `seen` is a tree just read, looked at first.
 */
export async function closeSavedPasswordSheet(
  device: any,
  field: string,
  look: () => Promise<FocusNode[]>,
  ms: number,
  seen?: FocusNode[]
): Promise<boolean> {
  const stuck = (): Error =>
    new Error(
      `${field} never took focus: iOS's saved-password sheet did not close`
    )
  let offer = offerUp(seen ?? (await look()))
  if (offer == null) return false

  const closed: string[] = []
  for (;;) {
    let until = Date.now() + ms
    for (let late = 0; ;) {
      await wait(LOOK_MS)
      const nodes = await look()
      const now = offerUp(nodes)
      // It went away by itself.
      if (now == null && nodes.length > 0) return closed.length > 0
      if (now?.id === offer.id && samePlace(now.close, offer.close)) break
      if (Date.now() >= until && ++late > 1) throw stuck()
      offer = now ?? offer
    }

    const { x, y } = centreOf(offer.close)
    await device.tapOn({ point: `${Math.round(x)},${Math.round(y)}` })
    closed.push(offer.id)

    until = Date.now() + ms
    let goneAt: number | undefined
    for (let late = 0; ;) {
      const nodes = await look()
      const now = offerUp(nodes)
      if (now == null && nodes.length > 0) {
        if (offer.id !== BUBBLE || closed.includes(SHEET)) return true
        // Clear in two looks at least, so one slow look cannot end the wait.
        if (goneAt != null && Date.now() - goneAt >= SHEET_AFTER_MS) return true
        goneAt ??= Date.now()
        await wait(LOOK_MS)
        continue
      }
      if (now != null && !closed.includes(now.id)) {
        offer = now
        break
      }
      if (Date.now() >= until && ++late > 1) throw stuck()
      await wait(LOOK_MS)
    }
  }
}

/** How long the sheet may take to rest, and again to go, where no field is typed in. */
const AWAY_MS = 5000

/**
 * Closes the sheet when it is up over something a test is about to tap,
 * `what`, as `closeSavedPasswordSheet` does before a field is typed in.
 * Answers whether it closed one.
 */
export async function putAwaySavedPasswordSheet(
  device: any,
  what: string
): Promise<boolean> {
  if (typeof device.hierarchy !== 'function') return false
  const flat = (node: FocusNode): FocusNode[] => [
    node,
    ...(node.children ?? []).flatMap(flat)
  ]
  return await closeSavedPasswordSheet(
    device,
    what,
    async () => {
      try {
        return flat(await device.hierarchy())
      } catch {
        return []
      }
    },
    AWAY_MS
  )
}
