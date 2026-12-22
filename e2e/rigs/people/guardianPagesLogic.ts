import { scriptLiteral } from '../pageScript'

/**
 * The pure part of the guardians pages' rig (`guardianPages.ts`): values in,
 * values out, no page, device or stack.
 */

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `text` as a maestro-d text selector that matches it and nothing else. */
export function literal(text: string): string {
  return `^${escaped(text)}$`
}

/** A maestro-d text selector for anything that starts with `text`. */
export function startingWith(text: string): string {
  return `^${escaped(text)}.*`
}

/** A maestro-d text selector for anything with `text` in it. */
export function containing(text: string): string {
  return `.*${escaped(text)}.*`
}

/** The WCAG contrast ratio of two `rgb(…)` or `rgba(…)` colours. */
export function contrastRatio(a: string, b: string): number {
  const luminance = (color: string): number => {
    const channels = (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3)
    if (channels.length < 3) throw new Error(`Not a colour: ${color}`)
    const [r, g, bl] = channels.map(n => {
      const c = Number(n) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Where each of `words` is in `text`, each looked for after the one before
 * it: -1 for a word that is missing, or that only comes before.
 */
export function inOrder(text: string, words: string[]): number[] {
  const at: number[] = []
  let from = 0
  for (const word of words) {
    const found = from < 0 ? -1 : text.indexOf(word, from)
    at.push(found)
    from = found
  }
  return at
}

/** Whether every word of `inOrder` was found, in order. */
export function allInOrder(text: string, words: string[]): boolean {
  return inOrder(text, words).every(at => at >= 0)
}

const WEEK_MS = 7 * 24 * 3600 * 1000

/**
 * The day a block of a week from a third decline at `declinedAt` ends, as
 * the server writes it: `October 13, 2026`, in UTC.
 */
export function askAgainOn(declinedAt: Date): string {
  return new Date(declinedAt.getTime() + WEEK_MS).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

/**
 * The rows of a player's Teams tab, out of every button's text on the top
 * screen, in the order they are drawn: those that read a team's initials
 * and then one of `teams` (`DHDemo Hawks…`), as the legacy check kept them.
 * The Videos pane stays mounted beside the Teams tab, and its highlight
 * rows name the team too, but start with it (`Demo Hawks… Double, …`).
 */
export function teamRowsOf(texts: string[], teams: string[]): string[] {
  return texts.filter(text =>
    teams.some(team => {
      const at = text.indexOf(team)
      return at > 0 && /^[A-Z0-9]+$/.test(text.slice(0, at))
    })
  )
}

/**
 * What one Teams tab row reads after its initials: the team, then its
 * division (and the player's positions there), then the number and the
 * chevron. `initials` is left out, as the app works it out.
 */
export function teamRowText(row: {
  team: string
  division: string
  positions?: string[]
  jersey?: string
}): string {
  const where =
    row.positions == null || row.positions.length === 0
      ? row.division
      : `${row.division} · ${row.positions.join(' · ')}`
  return `${row.team}${where}${row.jersey == null ? '' : `#${row.jersey}`}chevron_right`
}

/** The API paths a non-member's page must never ask for. */
export function membersOnlyAsks(paths: string[]): string[] {
  return paths.filter(path =>
    /\/teams\/[^/]+\/stats|\/box-score|\/recap|\/playback|\/still\?|\/players\//.test(
      path
    )
  )
}

/**
 * The script that scrolls the first shown button named `text` (its
 * aria-label, else its text), the top screen's first, to the middle of the
 * window. A button beside the window (a hidden pane's) is passed over, so
 * no pager scrolls sideways.
 */
export function centreButtonScript(text: string): string {
  return `const wanted = ${scriptLiteral(text)}
    const named = [...document.querySelectorAll('[role="button"], button')]
      .filter(node => {
        const label = node.getAttribute('aria-label')
        const name = label != null ? label : String(node.textContent).trim()
        const box = node.getBoundingClientRect()
        const middle = box.left + box.width / 2
        return name === wanted && box.height > 0 &&
          middle >= 0 && middle <= window.innerWidth
      })
    const onTop = named.find(node => node.closest('[data-scene-role="top"]') != null)
    const target = onTop != null ? onTop : named[0]
    if (target != null) target.scrollIntoView({ block: 'center' })`
}
