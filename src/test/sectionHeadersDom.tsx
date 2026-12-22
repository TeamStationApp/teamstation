import { CardDivider } from '../app/components/Card'
import { SectionHeader } from '../app/components/SectionHeader'

/** The parts of a React fiber these helpers read. */
interface Fiber {
  elementType: unknown
  memoizedProps: unknown
  stateNode: unknown
  child: Fiber | null
  sibling: Fiber | null
}

/** Every fiber of each mounted React root, in page order. */
function fibers(): Fiber[] {
  const found: Fiber[] = []
  for (const host of document.body.children) {
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer')
    )
    if (key == null) continue
    const root = (host as unknown as Record<string, Fiber>)[key]
    const stack: Fiber[] = [
      (root.stateNode as { current: Fiber } | null)?.current ?? root
    ]
    while (stack.length > 0) {
      const fiber = stack.pop()!
      found.push(fiber)
      if (fiber.sibling != null) stack.push(fiber.sibling)
      if (fiber.child != null) stack.push(fiber.child)
    }
  }
  return found
}

/** The DOM node a component draws first: its first host fiber's. */
function hostNode(fiber: Fiber): unknown {
  let at: Fiber | null = fiber
  while (at != null && typeof at.elementType !== 'string') at = at.child
  return at?.stateNode
}

/**
 * The title of every section header on the page, in page order, as it is
 * drawn: a step's header as written, any other in capitals.
 */
export function sectionHeaders(): string[] {
  return fibers()
    .filter(fiber => fiber.elementType === SectionHeader)
    .map(fiber => {
      const { title, uppercase } = fiber.memoizedProps as {
        title: string
        uppercase?: boolean
      }
      return uppercase === false ? title : title.toUpperCase()
    })
}

/**
 * Whether the card holding `row` draws a divider between each two of its
 * rows: it lists them as its direct children, with a `CardDivider` between.
 */
export function dividedRows(row: Element): boolean {
  const card = row.parentElement!
  const children = [...card.children]
  const dividers = fibers()
    .filter(fiber => fiber.elementType === CardDivider)
    .map(hostNode)
  return (
    children.length >= 3 &&
    children.length % 2 === 1 &&
    children.every(
      (child, index) => dividers.includes(child) === (index % 2 === 1)
    )
  )
}

/** Each line of text reading exactly this, on the page or within one part of it. */
function lines(line: string, within: ParentNode): HTMLElement[] {
  return [...within.querySelectorAll<HTMLElement>('*')].filter(
    node => node.children.length === 0 && node.textContent === line
  )
}

/** Whether the page shows a line of text reading exactly this. */
export function showsLine(line: string): boolean {
  return lines(line, document).length > 0
}

/** The element of the first line of text reading exactly this. */
export function lineOf(
  line: string,
  within: ParentNode = document
): HTMLElement {
  const [first] = lines(line, within)
  if (first == null) throw new Error(`No line "${line}"`)
  return first
}

/**
 * The row of the section header reading exactly this: its title, its count and
 * its pills, however deep in it the title is drawn.
 */
export function headerRowOf(title: string): HTMLElement {
  const row = fibers()
    .filter(fiber => fiber.elementType === SectionHeader)
    .map(fiber => hostNode(fiber) as HTMLElement)
    .find(node => lines(title, node).length > 0)
  if (row == null) throw new Error(`No section header "${title}"`)
  return row
}

/** The colour of the first line of text reading exactly this. */
export function lineColor(line: string, within: ParentNode = document): string {
  return getComputedStyle(lineOf(line, within)).color
}

/** Whether `first` comes before `second` on the page. */
export function before(first: Node, second: Node): boolean {
  return (
    (first.compareDocumentPosition(second) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  )
}
