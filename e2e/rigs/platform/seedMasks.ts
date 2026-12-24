import type { WebSession } from '../../core/spec'
import type { GoldenOptions } from '../../core/visual'
import { scriptLiteral } from '../pageScript'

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

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

interface Node {
  text?: string
  accessibilityText?: string
  id?: string
  bounds?: Bounds
  children?: Node[]
}

/**
 * Whether `node` is drawn on `screen`: its centre inside it. With no screen
 * known (a root without bounds) every node counts, as before.
 */
const drawnOn = (node: Node, screen: Bounds | undefined): boolean => {
  if (screen == null || screen.width <= 0 || screen.height <= 0) return true
  const box = node.bounds
  if (box == null || box.width <= 0 || box.height <= 0) return false
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  return (
    cx >= screen.x &&
    cx <= screen.x + screen.width &&
    cy >= screen.y &&
    cy <= screen.y + screen.height
  )
}

const flat = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A phone's masks, from its hierarchy: one selector for each node that
 * names the nonce, reads one of `texts`, matches one of `patterns` or has
 * one of `ids`, by index, so every place it shows is covered and none is
 * asked for that is not drawn. A node off the screen is not drawn: the
 * tree also lists what a scroll view holds above or below it (Player
 * Settings on an iPhone listed a team name carrying the nonce above the
 * header, and its mask was not found).
 */
export function phoneMasks(
  root: Node,
  varying: Varying
): Array<Record<string, string>> {
  const nodes = flat(root).filter(node => drawnOn(node, root.bounds))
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
  for (const id of varying.ids ?? []) {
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
    const ids = ${scriptLiteral(varying.ids ?? [])}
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
