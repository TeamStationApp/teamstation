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

const LOOK_MS = 100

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
 * Where the Close of iOS's saved-password sheet is, or nothing when the sheet
 * is not on screen. `nodes` is the flattened tree, the screen first. The sheet
 * is known by its id and by holding both its buttons, and only its own Close
 * counts: a page can have an `xmark` too. A closed sheet may stay listed
 * below the screen, as iOS leaves a closed keyboard.
 */
export function savedPasswordSheet(nodes: FocusNode[]): Bounds | undefined {
  const screen = nodes[0]?.bounds
  for (const node of nodes) {
    if (node.id !== SHEET) continue
    const inside = descendants(node)
    if (!inside.some(({ id }) => id === FILL)) continue
    const close = inside.find(
      ({ id, bounds }) =>
        id === CLOSE && bounds != null && showing(screen, bounds)
    )
    if (close != null) return close.bounds
  }
  return undefined
}

const samePlace = (a: Bounds, b: Bounds): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * Closes the sheet when it is up, and waits until it has gone. Answers whether
 * it closed one. Close is tapped at its centre, once it is in the same place
 * in two looks: a tap at a sheet still rising could land on the button that
 * fills the saved password, and a bare id could reach another `xmark`. Each
 * wait gives up after `ms` and fails naming `field`, because a tap at a field
 * under the sheet could fill that password; one look slow to answer can take
 * all of `ms`, so one more is always taken after it. `look` reads the tree, an empty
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
  let close = savedPasswordSheet(seen ?? (await look()))
  if (close == null) return false

  let until = Date.now() + ms
  for (let late = 0; ;) {
    await wait(LOOK_MS)
    const nodes = await look()
    const now = savedPasswordSheet(nodes)
    // It went away by itself.
    if (now == null && nodes.length > 0) return false
    if (now != null && samePlace(now, close)) break
    if (Date.now() >= until && ++late > 1) throw stuck()
    close = now ?? close
  }

  const { x, y } = centreOf(close)
  await device.tapOn({ point: `${Math.round(x)},${Math.round(y)}` })

  until = Date.now() + ms
  for (let late = 0; ;) {
    const nodes = await look()
    if (nodes.length > 0 && savedPasswordSheet(nodes) == null) return true
    if (Date.now() >= until && ++late > 1) throw stuck()
    await wait(LOOK_MS)
  }
}
