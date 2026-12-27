import { expect } from 'chai'
import { PNG } from 'pngjs'

import type { HarnessContext } from '../../core/spec'
import type { Web } from '../../core/webReads'
import { exactly, within } from '../search/searchRig'
import { motionPageOf } from './slugMotion'

/**
 * The slug on a hero card, as `people/slugs/show` reads and presses it: in a
 * browser from the page's own geometry, and on a phone from its hierarchy.
 */

export const SLUG = '[data-testid="hero-slug"]'
export const COPY = '[data-testid="hero-slug-copy"]'
export const PILL = '[data-testid="person-message"]'
/** What a copy says, to a screen reader. */
export const COPIED = 'Slug copied'
export const NOT_COPIED = 'The slug could not be copied'
/** The card's own padding, which the slug's icon lines up with. */
const INSET = 16
/** The copy button is this much wider than its icon at each side. */
const OVERHANG = 10

const WAIT = 15000

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}
export interface SlugCard {
  slug: string
  font: string
  /** Whether anything between the slug and its card cuts it. */
  cut: boolean
  card: Box
  /** The slug's drawn letters. */
  words: Box
  copy: Box
  /** The Message pill, where one is offered. */
  pill: Box | null
  /** How wide the page's content is, and its window. */
  page: { content: number; window: number }
}

/** The slug line of the page on top, or null with none. */
export async function slugCard(web: Web): Promise<SlugCard | null> {
  return await web.web.evaluate(() => {
    const drawn = (id: string): Element | undefined =>
      [...document.querySelectorAll(`[data-testid="${id}"]`)].find(
        node =>
          node.closest('[data-scene-role="covered"], [aria-hidden="true"]') ===
          null
      )
    const box = (rect: DOMRect): Box => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom
    })
    const slug = drawn('hero-slug')
    const copy = drawn('hero-slug-copy')
    if (slug === undefined || copy === undefined) return null
    const range = document.createRange()
    range.selectNodeContents(slug)
    const words = box(range.getBoundingClientRect())
    let card: Element = slug
    let cut = false
    for (;;) {
      card = card.parentElement!
      const style = getComputedStyle(card)
      const at = card.getBoundingClientRect()
      if (
        style.overflow !== 'visible' &&
        (words.left < at.left - 0.5 ||
          words.right > at.right + 0.5 ||
          words.top < at.top - 0.5 ||
          words.bottom > at.bottom + 0.5)
      )
        cut = true
      if (
        card === document.body ||
        (parseFloat(style.borderTopLeftRadius) > 0 &&
          style.backgroundColor !== 'rgba(0, 0, 0, 0)')
      )
        break
    }
    const pill = drawn('person-message')
    return {
      slug: String(slug.textContent),
      font: getComputedStyle(slug).fontFamily,
      cut,
      card: box(card.getBoundingClientRect()),
      words,
      copy: box(copy.getBoundingClientRect()),
      pill: pill === undefined ? null : box(pill.getBoundingClientRect()),
      page: {
        content: document.documentElement.scrollWidth,
        window: document.documentElement.clientWidth
      }
    }
  })
}

const apart = (a: Box, b: Box): boolean =>
  a.right <= b.left + 0.5 ||
  b.right <= a.left + 0.5 ||
  a.bottom <= b.top + 0.5 ||
  b.bottom <= a.top + 0.5

/**
 * Checks that the pill is level with the copy button, in whatever unit the
 * boxes are; the button is 40 points tall. Not where large text has put the
 * pill on the line above.
 */
function levelWith(pill: Box, copy: Box, where: string): void {
  const point = (copy.bottom - copy.top) / 40
  if (pill.bottom < copy.top + 10 * point) return
  const off = (pill.top + pill.bottom - copy.top - copy.bottom) / 2 / point
  expect(off, `${where}: the pill is level with the button`).closeTo(0, 2)
}

/**
 * Checks a card's last line: a group's slug ends at the right with its button
 * after it, a person's starts at the left with the button before it, whole,
 * in a fixed-width font, over nothing else.
 */
export function expectPlaced(
  found: SlugCard,
  of: 'group' | 'person',
  slug: string,
  where: string
): void {
  const { card, words, copy, pill } = found
  expect(found.slug, where).equals(slug)
  expect(found.font, `${where}: a fixed-width font`).matches(/mono|menlo/i)
  expect(found.cut, `${where}: the slug is whole`).equals(false)
  if (of === 'group') {
    expect(copy.right, `${where}: the button is at the right`).closeTo(
      card.right - INSET + OVERHANG,
      2
    )
    expect(words.right, `${where}: the slug is left of it`).most(copy.left + 1)
    expect(words.left, `${where}: in the card`).least(card.left + INSET - 1)
  } else {
    expect(copy.left, `${where}: the button is at the left`).closeTo(
      card.left + INSET - OVERHANG,
      2
    )
    expect(words.left, `${where}: the slug is right of it`).least(
      copy.right - 1
    )
    expect(words.right, `${where}: in the card`).most(card.right - INSET + 1)
  }
  // As far from the card's lower edge as from its side; the pill beside a
  // person's can be a little taller than the slug's line.
  expect(copy.bottom, `${where}: on the card's last line`).within(
    card.bottom - INSET + OVERHANG - (pill === null ? 2 : 6),
    card.bottom - INSET + OVERHANG + 2
  )
  expect(copy.bottom - copy.top, `${where}: 40 points to press`).least(39.5)
  if (pill !== null) {
    expect(
      apart(pill, copy),
      `${where}: the button is clear of the pill`
    ).equals(true)
    expect(
      apart(pill, words),
      `${where}: the slug is clear of the pill`
    ).equals(true)
    levelWith(pill, copy, where)
    expect(pill.right, `${where}: the pill is at the right`).closeTo(
      card.right - INSET,
      2
    )
  }
  expect(found.page.content, `${where}: nothing scrolls sideways`).most(
    found.page.window
  )
}

/** Waits for the page's card to show `slug`, in its place. */
export async function showsSlug(
  web: Web,
  of: 'group' | 'person',
  slug: string,
  where: string
): Promise<SlugCard> {
  await web.m.assertVisible({ css: SLUG, timeout: 30000 })
  return await within(WAIT, async () => {
    const found = await slugCard(web)
    expect(found, where).not.equals(null)
    expectPlaced(found!, of, slug, where)
    return found!
  })
}

/** The icon the copy button shows: one that is fading away is left out. */
export async function icon(web: Web): Promise<string> {
  return await web.web.evaluate(
    (css: string) =>
      [...document.querySelector(css)!.firstElementChild!.children]
        .filter(node => node.getAttribute('aria-hidden') !== 'true')
        // The check is drawn, the other two are letters of the icon font.
        .map(node =>
          node.querySelector('svg') === null ? node.textContent : 'check'
        )
        .join(''),
    COPY
  )
}

/** What the line has told a screen reader. */
export async function said(web: Web): Promise<string> {
  return await web.web.evaluate(() =>
    String(
      document.querySelector(
        '[data-testid="hero-slug-line"] [aria-live="polite"]'
      )!.textContent
    )
  )
}

/**
 * Copies, and answers the icon and the message that come. All of it is done
 * in the page: they stay for two seconds, and a slow browser's next call from
 * outside can come after that.
 */
export async function answersCopy(
  web: Web
): Promise<{ icon: string; said: string }> {
  return await web.web.evaluate(async (css: string) => {
    const button = document.querySelector<HTMLElement>(css)!
    const region = document.querySelector(
      '[data-testid="hero-slug-line"] [aria-live="polite"]'
    )!
    button.click()
    for (let frame = 0; frame < 600; frame++) {
      const icon = [...button.firstElementChild!.children]
        .filter(node => node.getAttribute('aria-hidden') !== 'true')
        .map(node =>
          node.querySelector('svg') === null ? node.textContent : 'check'
        )
        .join('')
      const said = String(region.textContent)
      if (said !== '' && icon !== 'content_copy') return { icon, said }
      await new Promise(requestAnimationFrame)
    }
    throw new Error('The copy was never answered')
  }, COPY)
}

/** Lets the page write its clipboard and the scenario read it. */
export async function mayCopy(ctx: HarnessContext, web: Web): Promise<void> {
  await web.m.grantPermissions({
    origin: ctx.stack.origin.replace(/\/+$/, ''),
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
  })
}

/** Presses the copy button, and answers what is then on the clipboard. */
export async function copied(web: Web): Promise<string> {
  await web.m.tapOn({ css: COPY })
  await within(WAIT, async () => {
    expect(await said(web)).equals(COPIED)
  })
  return await web.web.evaluate(
    async () => await navigator.clipboard.readText()
  )
}

/**
 * Takes the page's ways to copy away: the clipboard alone, or a selection's
 * too. What a selection copied is kept, for `selected`.
 */
export async function refuseCopies(
  web: Web,
  which: 'the clipboard' | 'both'
): Promise<void> {
  await web.m.evalBrowserScript({
    script: `navigator.clipboard.writeText = async () => { throw new Error('Denied') }
      window.__selected = []
      document.execCommand = command => {
        if (${JSON.stringify(which)} === 'both') return false
        window.__selected.push(document.activeElement.value)
        return command === 'copy'
      }`
  })
}
export async function selected(web: Web): Promise<string[]> {
  return await web.web.evaluate(
    () => (window as unknown as { __selected: string[] }).__selected
  )
}

/** One frame of a slug: how far it stands from its card's left and lower edges. */
interface Corner {
  left: number
  bottom: number
  cut: boolean
}

/**
 * Runs `act`, and fails unless the slug keeps its place in the card's corner,
 * whole, in every frame of it. Mason runs scripts between the frames, so the
 * page writes them down itself.
 */
export async function keepsItsCorner(
  web: Web,
  label: string,
  act: () => Promise<unknown>
): Promise<void> {
  const page = motionPageOf(web.m)
  await page.evaluate(`(() => {
    window.__corner = []
    window.__cornerOn = true
    const read = () => {
      if (!window.__cornerOn) return
      const slug = [...document.querySelectorAll('${SLUG}')].find(node =>
        node.closest('[data-scene-role="covered"], [aria-hidden="true"]') === null)
      if (slug !== undefined) {
        const at = slug.getBoundingClientRect()
        let card = slug
        let cut = false
        for (;;) {
          card = card.parentElement
          const box = card.getBoundingClientRect()
          const style = getComputedStyle(card)
          if (style.overflow !== 'visible' &&
            (at.top < box.top - 0.5 || at.bottom > box.bottom + 0.5 ||
              at.left < box.left - 0.5 || at.right > box.right + 0.5)) cut = true
          if (card === document.body || (parseFloat(style.borderTopLeftRadius) > 0 &&
            style.backgroundColor !== 'rgba(0, 0, 0, 0)')) break
        }
        const box = card.getBoundingClientRect()
        window.__corner.push({ left: at.left - box.left, bottom: box.bottom - at.bottom, cut })
      }
      requestAnimationFrame(read)
    }
    requestAnimationFrame(read)
  })()`)
  await act()
  const frames = (await page.evaluate(
    '(() => { window.__cornerOn = false; return window.__corner })()'
  )) as Corner[]
  expect(frames.length, `${label}: frames were read`).greaterThan(10)
  const [first] = frames
  for (const [at, frame] of frames.entries()) {
    expect(frame.cut, `${label}, frame ${at}: whole`).equals(false)
    for (const edge of ['left', 'bottom'] as const)
      expect(frame[edge], `${label}, frame ${at}: ${edge}`).closeTo(
        first[edge],
        0.75
      )
  }
}

/** Holds or fails one kind of request of one person, until it is cleared. */
export async function rule(
  ctx: HarnessContext,
  person: string,
  kind:
    'player' | 'dm-reach' | 'dm-start' | 'group-read' | 'follow' | 'unfollow',
  action: 'defer' | 'fail',
  /** The one group whose reads it takes, for `group-read`. */
  group?: string
): Promise<{ held: () => Promise<number>; clear: () => Promise<void> }> {
  const control = ctx.stack.control!
  const { rule: made } = (await control.call('PUT', 'rules', {
    class: kind,
    person,
    action,
    ...(group === undefined ? {} : { conversation: group })
  })) as { rule: { id: string } }
  let on = true
  return {
    held: async () => {
      const { rules } = (await control.call('GET', 'rules')) as {
        rules: Array<{ id: string; held: number }>
      }
      return rules.find(one => one.id === made.id)?.held ?? 0
    },
    clear: async () => {
      if (!on) return
      on = false
      await control.call('DELETE', `rules/${made.id}`)
    }
  }
}

/** Runs `act` with rules that are cleared whatever comes of it. */
export async function withRules(
  rules: Array<{ clear: () => Promise<void> }>,
  act: () => Promise<void>
): Promise<void> {
  try {
    await act()
  } finally {
    for (const one of rules) await one.clear()
  }
}

/** Scrolls the page on top, and answers where its pills then stand. */
export async function scrolledTo(
  web: Web,
  label: string,
  top: number
): Promise<{ pills: number; slug: number }> {
  return await web.web.evaluate(
    async (name: string, to: number) => {
      const strip = [
        ...document.querySelectorAll(`[aria-label="${name}"]`)
      ].find(node => node.closest('[data-scene-role="covered"]') === null)!
      let scroller: Element = strip
      while (
        scroller !== document.documentElement &&
        !(
          scroller.scrollHeight > scroller.clientHeight + 1 &&
          ['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)
        )
      )
        scroller = scroller.parentElement!
      scroller.scrollTop = to
      await new Promise(resolve => setTimeout(resolve, 700))
      return {
        pills: strip.getBoundingClientRect().top,
        slug: document
          .querySelector('[data-testid="hero-slug"]')!
          .getBoundingClientRect().bottom
      }
    },
    label,
    top
  )
}

// ---------------------------------------------------------------------------
// Phones
// ---------------------------------------------------------------------------

interface PhoneNode {
  id?: string
  text?: string
  accessibilityText?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: PhoneNode[]
}
const flat = (node: PhoneNode): PhoneNode[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

/** Where a phone draws the first element of each id, in its own units. */
export async function phoneBoxes(
  m: any
): Promise<(id: string) => (Box & { text: string }) | null> {
  const nodes = flat((await m.hierarchy()) as PhoneNode)
  return id => {
    const at = nodes.find(
      node => node.id === id && (node.bounds?.height ?? 0) > 0
    )
    if (at?.bounds == null) return null
    const { x, y, width, height } = at.bounds
    return {
      left: x,
      top: y,
      right: x + width,
      bottom: y + height,
      text: at.text ?? at.accessibilityText ?? ''
    }
  }
}

/** How tall a phone draws `text`, in its own units: the tallest of them. */
export async function phoneTextHeight(m: any, text: string): Promise<number> {
  const nodes = flat((await m.hierarchy()) as PhoneNode)
  return Math.max(
    0,
    ...nodes
      .filter(node => (node.text ?? node.accessibilityText) === text)
      .map(node => node.bounds?.height ?? 0)
  )
}

/** Waits for the card on a phone to show `slug` in its place. */
export async function phoneShows(
  m: any,
  of: 'group' | 'person',
  slug: string,
  where: string
): Promise<{ words: Box; copy: Box; pill: Box | null }> {
  await m.assertVisible({ id: 'hero-slug', timeout: 30000 })
  return await within(WAIT, async () => {
    const box = await phoneBoxes(m)
    const [words, copy] = [box('hero-slug'), box('hero-slug-copy')]
    expect(words?.text, where).equals(slug)
    expect(copy, `${where}: the button`).not.equals(null)
    // It is square. Android cuts its box off at the end of the slug's line,
    // where it is drawn and takes a press all the same.
    copy!.bottom = copy!.top + copy!.right - copy!.left
    if (of === 'group')
      expect(words!.right, `${where}: before its button`).most(copy!.left + 2)
    else
      expect(words!.left, `${where}: after its button`).least(copy!.right - 2)
    const pill = box('person-message')
    if (pill !== null) {
      levelWith(pill, copy!, where)
      for (const [what, other] of [
        ['slug', words!],
        ['button', copy!]
      ] as const)
        expect(
          apart(pill, other),
          `${where}: the ${what} is clear of the pill`
        ).equals(true)
    }
    return { words: words!, copy: copy!, pill }
  })
}

/** The middle brightness, 0 to 255, of what `png` shows in part of itself. */
export function middleLight(
  png: Buffer,
  part: { left: number; top: number; right: number; bottom: number }
): number {
  const { data, width } = PNG.sync.read(png)
  const seen: number[] = []
  for (let y = Math.round(part.top); y < part.bottom; y++)
    for (let x = Math.round(part.left); x < part.right; x++) {
      const at = (y * width + x) * 4
      seen.push((data[at] + data[at + 1] + data[at + 2]) / 3)
    }
  return seen.sort((a, b) => a - b)[Math.floor(seen.length / 2)]
}

/**
 * Waits for the chosen tab `label`, the highest of that name on the phone, to
 * stand on its dark pill. An iPhone never draws glass made under a transparent
 * parent, and the tab's white words are then lost on the page: only its
 * screen's own pixels tell.
 */
export async function pillDrawn(
  m: any,
  label: string,
  where: string
): Promise<void> {
  await within(WAIT, async () => {
    const nodes = flat((await m.hierarchy()) as PhoneNode)
    const [tab] = nodes
      .filter(
        node =>
          [node.text, node.accessibilityText].includes(label) &&
          (node.bounds?.height ?? 0) > 0
      )
      .map(node => node.bounds!)
      .sort((a, b) => a.y - b.y)
    expect(tab, `${where}: the ${label} tab`).not.equals(undefined)
    const png: Buffer = await m.screenshot()
    // An iPhone's hierarchy is in points, its picture in pixels. The first
    // box is the screen's: what scrolls sideways in it can be wider.
    const screen = nodes.find(node => (node.bounds?.width ?? 0) > 0)
    const scale = PNG.sync.read(png).width / screen!.bounds!.width
    const light = middleLight(png, {
      left: tab.x * scale,
      top: tab.y * scale,
      right: (tab.x + tab.width) * scale,
      bottom: (tab.y + tab.height) * scale
    })
    expect(light, `${where}: the pill under ${label}`).lessThan(200)
  })
}

/**
 * Pastes what a phone holds in the Search tab, emptied first, and waits for
 * the row of `name`: only a whole slug finds one by it. An iPhone's hierarchy gives a
 * field's label, never what is in it.
 */
export async function phoneFinds(m: any, name: string): Promise<void> {
  const row = exactly(`Open ${name}`)
  await m.assertVisible({ id: 'search-field-input', timeout: 30000 })
  try {
    await m.tapOn({ text: 'Clear search', timeout: 2000 })
  } catch {
    // Nothing is in it.
  }
  await m.assertNotVisible({ text: row, timeout: WAIT })
  await m.tapOn({ id: 'search-field-input', timeout: 15000 })
  await m.pasteText()
  await m.assertVisible({ text: row, timeout: WAIT })
}

/** Presses a phone's screen, and one element at its middle or off it. */
export async function pressAt(
  m: any,
  box: Box,
  off: { x?: number; y?: number } = {}
): Promise<void> {
  const x = Math.round((box.left + box.right) / 2 + (off.x ?? 0))
  const y = Math.round((box.top + box.bottom) / 2 + (off.y ?? 0))
  await m.tapOn({ point: `${x},${y}`, retryTapIfNoChange: false })
}
