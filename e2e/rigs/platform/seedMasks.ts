import type { WebSession } from '../../core/spec'
import type { GoldenOptions } from '../../core/visual'
import { scriptLiteral } from '../pageScript'
import { phoneScreen } from './existingPlayerNative'

/**
 * Golden masks for what differs between two seeds of the same world: every
 * name carrying the world's nonce, the initials tiles a team's name makes
 * (their tint is drawn from the team's id), the people's emblems (tinted
 * from theirs) and the texts that follow the run's clock, such as a time
 * stamp. Read off the screen as it is just before the checkpoint, so a mask
 * is asked for only when what it covers is drawn, and once for each place it
 * is drawn.
 */

/** The attribute a browser page's varying elements are marked with. */
export const SEED_VARYING = 'data-e2e-seed-varying'

/**
 * The slug on a hero card (`HeroSlug`), whose last characters are drawn at
 * random as the team or person is made. Every golden helper masks it wherever
 * it is drawn; the line's height and its button are still compared.
 */
export const HERO_SLUG = 'hero-slug'

/** What varies from seed to seed, as maestro-d selectors' terms. */
export interface Varying {
  /** The world's nonce. */
  nonce: string
  /** Exact texts that vary too, such as a team's initials tile. */
  texts?: string[]
  /** Element ids whose drawing varies, such as `emblem`. */
  ids?: string[]
  /**
   * Texts that vary by their shape, such as a date and time the run's clock
   * makes: each pattern is matched against the whole of a node's text, as
   * maestro-d matches a selector's text, so it carries no anchors or flags,
   * and only what Go's, Java's and JavaScript's regular expressions all read
   * (`\d`, classes, groups; no `\u` escapes).
   */
  patterns?: RegExp[]
}

interface Node {
  text?: string
  accessibilityText?: string
  id?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

const flat = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** How much of a node has to be on the screen for Mason to find it. */
const FOUND_FROM = 0.1

/**
 * Whether Mason finds `node` on `screen`: it drops a node with less than a
 * tenth of its area on the screen, or with none, before it counts what a
 * selector matches (its `VisiblePercentage`). A tree without bounds says
 * nothing of where a node is, so the node is taken as found.
 */
function found(node: Node, screen: Node['bounds']): boolean {
  if (node.bounds == null || screen == null) return true
  const { x, y, width, height } = node.bounds
  if (width === 0 || height === 0) return false
  // An Android window may begin under the status bar; the phone's screen, which
  // Mason measures by, begins at 0 and reaches to the window's far edges.
  const right = screen.x + screen.width
  const bottom = screen.y + screen.height
  if (x <= 0 && y <= 0 && x + width >= right && y + height >= bottom)
    return true
  const across = Math.min(x + width, right) - Math.max(x, 0)
  const down = Math.min(y + height, bottom) - Math.max(y, 0)
  return (
    (Math.max(0, across) * Math.max(0, down)) / (width * height) >= FOUND_FROM
  )
}

/**
 * A phone's masks, from its hierarchy: one selector for each node on the
 * screen that names the nonce, reads one of `texts`, matches one of
 * `patterns`, has one of `ids` or is a hero card's slug, by its index among
 * those Mason finds, so every place it shows is covered and none is asked for
 * that is scrolled out of sight.
 */
export function phoneMasks(
  root: Node,
  varying: Varying
): Array<Record<string, string>> {
  const screen = phoneScreen(root)
  const nodes = flat(root).filter(node => found(node, screen))
  const masks: Array<Record<string, string>> = []
  const byText = (pattern: string): void => {
    const whole = new RegExp(`^(?:${pattern})$`, 's')
    const count = nodes.filter(node =>
      [node.text, node.accessibilityText].some(
        said => said != null && whole.test(said)
      )
    ).length
    for (let index = 0; index < count; index++)
      masks.push({ text: pattern, index: String(index) })
  }
  byText(`.*${escaped(varying.nonce)}.*`)
  for (const text of varying.texts ?? []) byText(escaped(text))
  for (const pattern of varying.patterns ?? []) byText(pattern.source)
  for (const id of [...(varying.ids ?? []), HERO_SLUG]) {
    const count = nodes.filter(node => node.id === id).length
    for (let index = 0; index < count; index++)
      masks.push({ id, index: String(index) })
  }
  return masks
}

/**
 * A browser page's masks: its varying elements are marked with an
 * attribute, which draws nothing, and one CSS mask covers each drawn one
 * (`every`). A field whose value names the nonce is marked too, a tile
 * reading one of `texts` is marked whole, its tint with it, and a text one
 * of `patterns` matches whole is marked.
 */
async function browserMasks(
  web: WebSession,
  varying: Varying
): Promise<GoldenOptions> {
  await web.m.evalBrowserScript({
    // A block, so a second run on the same page declares its names afresh.
    script: `{ const nonce = ${scriptLiteral(varying.nonce)}
    const texts = ${scriptLiteral(varying.texts ?? [])}
    const ids = ${scriptLiteral([...(varying.ids ?? []), HERO_SLUG])}
    const patterns = ${scriptLiteral(
      (varying.patterns ?? []).map(pattern => pattern.source)
    )}.map(source => new RegExp('^(?:' + source + ')$', 's'))
    for (const node of document.querySelectorAll('body *')) {
      const value = 'value' in node ? String(node.value) : ''
      const text = node.children.length === 0 ? String(node.textContent) : ''
      if (text.includes(nonce) || value.includes(nonce))
        node.setAttribute('${SEED_VARYING}', '')
      else if (texts.includes(text.trim()))
        (node.parentElement ?? node).setAttribute('${SEED_VARYING}', '')
      else if (text !== '' && patterns.some(pattern => pattern.test(text.trim())))
        node.setAttribute('${SEED_VARYING}', '')
      else if (ids.includes(node.getAttribute('data-testid') ?? ''))
        node.setAttribute('${SEED_VARYING}', '')
    } }`
  })
  return { mask: [{ css: `[${SEED_VARYING}]`, every: true }] }
}

/**
 * The golden options for the screen on `device` now: a browser session's
 * page by CSS, any other device by its hierarchy.
 */
export async function seedGolden(
  device: any,
  varying: Varying,
  web?: WebSession
): Promise<GoldenOptions> {
  if (web != null) return await browserMasks(web, varying)
  return { mask: phoneMasks((await device.hierarchy()) as Node, varying) }
}
