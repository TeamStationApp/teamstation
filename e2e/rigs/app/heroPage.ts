import { expect } from 'chai'

import type { Web } from '../../core/webReads'
import type { Box, HeroRow, Pill } from './heroPillsLogic'

/**
 * A League, Season, Division or Team hero card as a browser draws it: its
 * pills, its gear, its name and what it has inside its padding, read once it
 * has rested.
 */

export type Kind = 'League' | 'Season' | 'Division' | 'Team'

/** What a hero card is to end up with. */
export interface HeroCard {
  file: string
  name: string
  kind: Kind
  /** Where its place is: before the kind pill, or under it. */
  place?: 'beside' | 'under'
  /** Follow's words; none while its button waits for the server. */
  follow?: 'Follow' | 'Following' | 'waiting'
  /** The gear's label, for somebody who manages it. */
  gear?: string
  /** A gear the server is asked for, and refuses. */
  refused?: boolean
}

/** What the page draws of a hero card. */
export interface Drawn {
  name: Box[]
  inner: { top: number; right: number }
  kind: Pill
  place: Pill | null
  follow: Pill | null
  gear: { label: string; box: Box } | null
  /** Whether the server has answered who may manage the group. */
  asked: boolean
  sideways: number
}

/** Reads the hero card on top. Runs in the page. */
function readHero(name: string): Drawn | null {
  const top = document.querySelector('[data-scene-role="top"]')
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
  const root = top === null ? document.body : top
  const boxOf = (rect: DOMRect): Box => ({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height
  })
  const shown = (node: Element): boolean =>
    node.getClientRects().length > 0 && node.closest('[inert]') === null
  const holder = [
    ...root.querySelectorAll('[data-testid="hero-kind-pill"]')
  ].find(shown)
  if (holder === undefined) return null
  // The card: the first box round the pill with a border and a padding.
  let card: Element | null = holder.parentElement
  while (card !== null) {
    const style = getComputedStyle(card)
    if (
      parseFloat(style.borderTopWidth) > 0 &&
      parseFloat(style.paddingRight) >= 12
    )
      break
    card = card.parentElement
  }
  if (card === null) return null
  const frame = card.getBoundingClientRect()
  const style = getComputedStyle(card)
  const badges = [
    ...card.querySelectorAll('[data-testid="settings-pill-badge"]')
  ].filter(shown)
  const kind = badges.find(badge => holder.contains(badge))
  const words = [...card.querySelectorAll('*')].find(
    node =>
      node.childElementCount === 0 && node.textContent === name && shown(node)
  )
  if (kind === undefined || words === undefined) return null
  const place = badges.find(badge =>
    String(badge.textContent).endsWith(' Place')
  )
  const buttons = [...card.querySelectorAll('[role="button"]')].filter(shown)
  const labelOf = (node: Element): string =>
    String(node.getAttribute('aria-label'))
  const follow = buttons.find(node => /^(Unf|F)ollow /.test(labelOf(node)))
  const gear = buttons.find(node =>
    /^(Manage|.* settings)$/.test(labelOf(node))
  )
  const line = document.createRange()
  line.selectNodeContents(words)
  const pill = (node: Element): Pill => ({
    words: String(node.textContent),
    box: boxOf(node.getBoundingClientRect())
  })
  const page = document.scrollingElement
  return {
    name: [...line.getClientRects()].map(boxOf),
    inner: {
      top:
        frame.top +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.paddingTop),
      right:
        frame.right -
        parseFloat(style.borderRightWidth) -
        parseFloat(style.paddingRight)
    },
    kind: pill(kind),
    place: place === undefined ? null : pill(place),
    follow: follow === undefined ? null : pill(follow),
    gear:
      gear === undefined
        ? null
        : { label: labelOf(gear), box: boxOf(gear.getBoundingClientRect()) },
    asked: performance
      .getEntriesByType('resource')
      .some(entry => entry.name.includes('/invites?')),
    sideways: page === null ? 0 : page.scrollWidth - page.clientWidth
  }
}

/** Whether `drawn` has every part `card` ends with, and no other. */
function whole(card: HeroCard, drawn: Drawn): boolean {
  return (
    drawn.kind.words === card.kind &&
    (drawn.place != null) === (card.place != null) &&
    drawn.follow?.words === (card.follow === 'waiting' ? '' : card.follow) &&
    drawn.gear?.label === card.gear &&
    (card.refused !== true || drawn.asked)
  )
}

/** The card once it is whole and three reads 300 ms apart agree. */
export async function rested(web: Web, card: HeroCard): Promise<Drawn> {
  const until = Date.now() + 30000
  let last = ''
  let same = 0
  for (;;) {
    const drawn = await web.web.evaluate(readHero, card.name)
    const now = JSON.stringify(drawn)
    same = drawn != null && whole(card, drawn) && now === last ? same + 1 : 0
    last = now
    if (drawn != null && same >= 2) return drawn
    if (Date.now() > until)
      expect.fail(`${card.file} never came to rest whole: ${now}`)
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

/**
 * Waits until the team card on top is at rest: one name on it, beside the
 * controls or below them, and neither its box nor the tabs' changed for 300 ms.
 */
export async function teamHeroRests(web: Web): Promise<void> {
  const until = Date.now() + 15000
  let last = ''
  let since = Date.now()
  for (;;) {
    const now = await web.web.evaluate(() => {
      const top = document.querySelector('[data-scene-role="top"]')
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
      const scene = top === null ? document : top
      const names = [
        ...scene.querySelectorAll('[data-testid="team-hero-words"]')
      ]
      const tabs = scene.querySelector('[aria-label="Team sections"]')
      if (names.length !== 1 || tabs === null) return ''
      return [names[0], tabs]
        .map(node => {
          const { x, y, width, height } = node.getBoundingClientRect()
          return [x, y, width, height].join(' ')
        })
        .join(', ')
    })
    if (now === '' || now !== last) since = Date.now()
    else if (Date.now() - since >= 300) return
    last = now
    if (Date.now() > until)
      expect.fail(`the team card never came to rest: ${now}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** The card's row, as `rowProblems` takes it. */
export function rowOf(card: HeroCard, drawn: Drawn): HeroRow {
  const { kind, place, follow, gear, inner } = drawn
  return {
    row: card.place === 'beside' && place != null ? [place, kind] : [kind],
    under: [card.place === 'under' ? place : null, follow].filter(
      pill => pill != null
    ),
    target: gear?.box,
    inner
  }
}
