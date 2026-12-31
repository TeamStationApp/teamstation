import type { WebSession } from '../../core/spec'

/**
 * A section of people as the page draws it frame by frame while the list is
 * read again, and what is wrong with how it moved. `checkMotion` needs the
 * puppeteer page, which a Mason browser does not give; this records through
 * the page's own script. Each check answers a sentence, or `undefined`.
 */

/** A row's slide, as the browser plays it. */
export interface Slide {
  /** How much of it has played, from 0 to 1: it plays at a constant rate. */
  played: number
  /** How far from its place in the layout it draws the row, in px. */
  by: number
}

export interface SeenBadge {
  label: string
  /** Its place in its row. */
  left: number
  top: number
  opacity: number
  /** In the row as it was, fading out over the new one. */
  leaving: boolean
}

/** A person's photo as it is drawn, once for the row and once for its copy. */
export interface SeenPicture {
  /** The browser has the image: there is something to paint. */
  loaded: boolean
  opacity: number
  /** In the copy of the row's old look. */
  leaving: boolean
}

/** A line between two rows. */
export interface SeenLine {
  /** The line's own element, which keeps its place between the rows. */
  id: number
  top: number
  /** The row it stands under. */
  under: number
}

export interface SeenRow {
  /** The row's own element, whoever it shows. */
  id: number
  name: string
  top: number
  height: number
  /** The name's height as drawn, which a squashed row changes. */
  nameHeight: number
  slide: Slide | null
  badges: SeenBadge[]
  /** None for a person with no photo. */
  pictures: SeenPicture[]
}

export interface RowsFrame {
  /** Milliseconds on the page's clock. */
  t: number
  rows: SeenRow[]
  lines: SeenLine[]
  /** The section's header, and the top of the title in it. */
  header: { height: number; titleTop: number }
  /** The height of what holds the section's rows, 0 while it has nobody. */
  card: number
  /** The same of what holds the add under an empty section's header. */
  add: number
  /** The top of the heading under the section; none where nothing is asked for. */
  below: number | null
}

/**
 * Records the section headed `heading`, whoever is in it, with `below` the
 * heading after it (`null` for the last section), as each frame draws it,
 * until the function answered is called. Frames in which the list is not laid
 * out (another screen over it) are left out.
 */
export async function watchRows(
  web: Pick<WebSession, 'web'>,
  heading: string,
  below: string | null
): Promise<() => Promise<RowsFrame[]>> {
  // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
  await web.web.evaluate(
    (own: string, next: string | null) => {
      const page = window as unknown as { __rowFrames: RowsFrame[] | null }
      const frames: RowsFrame[] = []
      page.__rowFrames = frames
      const person = '[data-testid="person-row"]'
      const ids = new Map<Element, number>()
      const idOf = (node: Element): number => {
        if (!ids.has(node)) ids.set(node, ids.size + 1)
        return ids.get(node)!
      }
      const topOf = (node: Element): number => node.getBoundingClientRect().top
      const leafOf = (text: string): HTMLElement | undefined =>
        [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
          node => node.textContent === text && node.offsetParent !== null
        )
      /** The height of the section's part that holds `css`, but its header. */
      const partHeight = (header: Element, css: string): number => {
        const part = [...header.parentElement!.children].find(
          each => each !== header && each.querySelector(css) !== null
        )
        return part === undefined ? 0 : part.getBoundingClientRect().height
      }
      const seen = (row: Element): SeenRow => {
        const box = row.getBoundingClientRect()
        // What the row shows now, and over it, as it changes, its old look.
        const content = row.children[0]
        const leaving = (node: Element): boolean =>
          !content.contains(node) || row.getAttribute('aria-hidden') === 'true'
        const strength = (from: Element | null): number => {
          let opacity = 1
          let node = from
          while (node !== null && node !== row.parentElement) {
            opacity *= Number(getComputedStyle(node).opacity)
            node = node.parentElement
          }
          return opacity
        }
        const name = [...content.querySelectorAll('[dir="auto"]')].find(
          node =>
            node.closest('[data-testid="emblem"]') === null &&
            node.textContent !== ''
        )!
        const slide = row
          .getAnimations()
          .find(each =>
            String(
              (each as unknown as { animationName?: string }).animationName
            ).startsWith('REA-LAYOUT')
          )
        const played =
          slide === undefined
            ? null
            : slide.effect!.getComputedTiming().progress
        return {
          id: idOf(row),
          name: String(name.textContent),
          top: box.top,
          height: box.height,
          nameHeight: name.getBoundingClientRect().height,
          slide:
            typeof played !== 'number'
              ? null
              : {
                  played,
                  by: new DOMMatrix(getComputedStyle(row).transform).m42
                },
          badges: [
            ...row.querySelectorAll('[data-testid="settings-pill-badge"]')
          ].map(badge => {
            const at = badge.getBoundingClientRect()
            return {
              label: String(badge.textContent),
              left: at.left - box.left,
              top: at.top - box.top,
              opacity: strength(badge),
              leaving: leaving(badge)
            }
          }),
          // The `img` itself is always transparent: its parent paints it.
          pictures: [...row.querySelectorAll('img')].map(img => ({
            loaded: img.complete && img.naturalWidth > 0,
            opacity: strength(img.parentElement),
            leaving: leaving(img)
          }))
        }
      }
      // Read once the frame is painted, past whatever else ran in it.
      const painted = new MessageChannel()
      painted.port1.onmessage = () => {
        const title = leafOf(own)
        const after = next === null ? null : leafOf(next)
        if (title === undefined || after === undefined) return
        const header = title.parentElement!
        const section = header.parentElement!
        frames.push({
          t: performance.now(),
          rows: [...section.querySelectorAll(person)].map(seen),
          lines: [
            ...section.querySelectorAll('[data-testid="person-line"]')
          ].map(line => ({
            id: idOf(line),
            top: topOf(line),
            under: idOf(line.previousElementSibling!)
          })),
          header: {
            height: header.getBoundingClientRect().height,
            titleTop: topOf(title)
          },
          card: partHeight(header, person),
          add: partHeight(header, '[data-testid^="people-add-"]'),
          below: after === null ? null : topOf(after)
        })
      }
      const look = (): void => {
        if (page.__rowFrames !== frames) return
        painted.port2.postMessage(null)
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    },
    heading,
    below
  )
  return async () =>
    await web.web.evaluate(() => {
      const page = window as unknown as { __rowFrames: RowsFrame[] | null }
      const frames = page.__rowFrames
      page.__rowFrames = null
      if (frames === null) return []
      return frames
    })
}

/** A browser scrolls, and rounds, by whole pixels. */
const ROUNDING_PX = 1

/** A change of one line of text or more; less is rounding. */
const CHANGE_PX = 2

const px = (n: number): string => `${n.toFixed(1)}px`

/**
 * What went wrong as `values`, one a frame, went from the first to the last:
 * nothing changed, no frame drew it between the two, or it passed an end.
 */
export function easeProblem(
  label: string,
  values: readonly number[]
): string | undefined {
  if (values.length === 0) return `${label} was never drawn`
  const from = values[0]
  const to = values[values.length - 1]
  const way = `${px(from)} to ${px(to)}`
  if (Math.abs(to - from) < CHANGE_PX)
    return `${label} did not change (${way}, ${values.length} frames)`
  const [low, high] = [Math.min(from, to), Math.max(from, to)]
  const past = Math.max(low - Math.min(...values), Math.max(...values) - high)
  if (past > ROUNDING_PX)
    return `${label} went ${px(past)} past its end, from ${way}`
  const between = values.filter(
    value => value > low + ROUNDING_PX && value < high - ROUNDING_PX
  )
  if (between.length === 0)
    return `${label} jumped from ${way} with no frame between`
  return undefined
}

/** What went wrong with a value that must stay as it was in every frame. */
export function steadyProblem(
  label: string,
  values: readonly number[],
  within = 0.5
): string | undefined {
  if (values.length === 0) return `${label} was never drawn`
  const [low, high] = [Math.min(...values), Math.max(...values)]
  return high - low > within
    ? `${label} went between ${px(low)} and ${px(high)}`
    : undefined
}

/**
 * One row's `field` in each frame. The row is the one that shows `name` in
 * the last frame, or in the first for one that goes; before it is drawn, and
 * after, its height is nothing.
 */
export function rowSeries(
  frames: readonly RowsFrame[],
  name: string,
  field: 'top' | 'height'
): number[] {
  const id = rowId(frames, name)
  const found = frames.map(frame => frame.rows.find(row => row.id === id))
  if (field === 'height') return found.map(row => row?.height ?? 0)
  return found.flatMap(row => (row == null ? [] : [row.top]))
}

/** How far a row may be moved before a browser has begun its slide. */
const LEAD_PX = 3

/**
 * A sliding row's top in each frame, but for those in which the browser had
 * not begun the slide. A browser can begin it a frame or two after the height
 * of a row above has begun to ease, which then moves the row a little the
 * other way. Only so far: one that is elsewhere by then has jumped.
 */
export function slidTops(frames: readonly RowsFrame[], name: string): number[] {
  const id = rowId(frames, name)
  const rows = frames.flatMap(frame => frame.rows.filter(row => row.id === id))
  const stood = rows[0]?.top
  return rows
    .filter(
      ({ slide, top }) =>
        slide == null ||
        slide.played > 0 ||
        top === stood ||
        Math.abs(top - stood) > LEAD_PX
    )
    .map(({ top }) => top)
}

function rowId(frames: readonly RowsFrame[], name: string): number | undefined {
  for (const frame of [frames.at(-1), frames.at(0)]) {
    const row = frame?.rows.find(each => each.name === name)
    if (row != null) return row.id
  }
  return undefined
}

/** Where a row's slide began, by its own clock, against where the row stood. */
export interface SlideStart {
  stood: number
  began: number
  /** How much of the slide had played in the first frame that drew it. */
  played: number
}

/**
 * Works out where a row's slide began. In the first frame that draws it, the
 * slide's clock and what it still moves the row by give all it moves it by;
 * the row's place in the layout then is less what the rows above it have
 * grown by meanwhile.
 */
export function slideStart(
  frames: readonly RowsFrame[],
  name: string
): SlideStart | undefined {
  const id = rowId(frames, name)
  const at = frames.findIndex(frame =>
    frame.rows.some(
      row => row.id === id && row.slide != null && row.slide.played < 1
    )
  )
  if (at < 1) return undefined
  const [before, first] = [frames[at - 1], frames[at]]
  const row = first.rows.find(each => each.id === id)!
  const stood = before.rows.find(each => each.id === id)
  if (row.slide == null || stood == null) return undefined
  const { by, played } = row.slide
  const grown = first.rows
    .slice(0, first.rows.indexOf(row))
    .reduce((sum, above) => {
      const was = before.rows.find(each => each.id === above.id)
      return sum + above.height - (was?.height ?? 0)
    }, 0)
  return {
    stood: stood.top,
    began: row.top - by + by / (1 - played) - grown,
    played
  }
}

/** What went wrong with where a row's slide began. */
export function slideProblem(
  frames: readonly RowsFrame[],
  name: string
): string | undefined {
  const start = slideStart(frames, name)
  if (start == null) return `${name}'s row did not slide`
  const off = Math.abs(start.began - start.stood)
  return off > ROUNDING_PX
    ? `${name}'s row began its slide ${px(off)} from where it stood (${px(start.began)}, not ${px(start.stood)})`
    : undefined
}

/** At this much a badge reads as whole. */
const WHOLE = 0.95

/**
 * What went wrong as a row's badge went from one place in it to another: the
 * old one moved as it faded, or the new one was whole in the frame after the
 * old one was, with none between.
 */
export function badgeProblem(
  frames: readonly RowsFrame[],
  name: string
): string | undefined {
  const id = rowId(frames, name)
  const rows = frames.flatMap(frame => frame.rows.filter(row => row.id === id))
  const first = rows.findIndex(row => row.badges.some(badge => badge.leaving))
  if (first < 1) return `${name}'s old badge was not seen to leave`
  const [was] = rows[first - 1].badges
  let crossed = false
  for (const row of rows.slice(first)) {
    for (const badge of row.badges) {
      if (!badge.leaving) {
        if (badge.opacity < WHOLE) crossed = true
        continue
      }
      const moved = Math.max(
        Math.abs(badge.left - was.left),
        Math.abs(badge.top - was.top)
      )
      if (moved > ROUNDING_PX)
        return `${name}'s old badge moved ${px(moved)} as it faded`
    }
  }
  return crossed
    ? undefined
    : `${name}'s new badge was whole at once, in no frame faint`
}

/** A cross-fade in the app's own times never falls under this. */
const SEEN = 0.5

/**
 * What went wrong with the photo of the row that shows `name`: in some frame
 * the row and its copy together drew less of a loaded picture than a
 * cross-fade does.
 */
export function pictureProblem(
  frames: readonly RowsFrame[],
  name: string
): string | undefined {
  const id = rowId(frames, name)
  const drawn = frames.flatMap(frame =>
    frame.rows
      .filter(row => row.id === id)
      .map(row =>
        row.pictures.reduce(
          (sum, { loaded, opacity }) => sum + (loaded ? opacity : 0),
          0
        )
      )
  )
  if (drawn.length === 0) return `${name}'s photo was never drawn`
  const least = Math.min(...drawn)
  return least < SEEN
    ? `${name}'s photo was at ${least.toFixed(2)} in frame ${drawn.indexOf(least)}`
    : undefined
}

/**
 * What went wrong with the lines between the rows: one moved further in a
 * frame than both rows beside it. A line is followed by its element, or, as
 * people join or leave, by the row it stands under (`by`): the lines are keyed
 * by their place, so there the element of one goes to another row at once.
 */
export function lineProblem(
  frames: readonly RowsFrame[],
  by: 'id' | 'under'
): string | undefined {
  for (const [at, frame] of frames.entries()) {
    const before = frames[at - 1]
    if (before == null) continue
    const step = (row: SeenRow | undefined): number => {
      const was = before.rows.find(each => each.id === row?.id)
      return row == null || was == null ? 0 : Math.abs(row.top - was.top)
    }
    /** How far a row's foot went, which is where its line stands. */
    const footStep = (row: SeenRow | undefined): number => {
      const was = before.rows.find(each => each.id === row?.id)
      return row == null || was == null
        ? 0
        : Math.abs(row.top + row.height - was.top - was.height)
    }
    for (const line of frame.lines) {
      const was = before.lines.find(each => each[by] === line[by])
      if (was == null) continue
      const above = frame.rows.findIndex(row => row.id === line.under)
      const [upper, lower] = [frame.rows[above], frame.rows[above + 1]]
      const most = Math.max(step(upper), footStep(upper), step(lower))
      const went = Math.abs(line.top - was.top)
      if (went > most + ROUNDING_PX)
        return `a line went ${px(went)} in frame ${at}, the rows beside it ${px(most)}`
    }
  }
  return undefined
}
