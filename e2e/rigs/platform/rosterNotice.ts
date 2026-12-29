import { NOTICE_TEXT_AREA } from '../../../src/app/scoring/scoringControlStyle'
import { label, type Node, OFFLINE_LINE, type Rect } from './offlineScreens'

/**
 * What roster-notice-overlay reads of Set Team Rosters around its offline
 * notice, and what is wrong with it. Pure, so a unit test can hand it the
 * readings of a broken sheet.
 */

/** What lies under the notice on every tab. */
export const UNDER_NOTICE: Record<string, RegExp> = {
  sheet: /^Scoring sheet$/,
  bar: /^Roster footer bar$/,
  back: /^Back$/,
  save: /^Save Rosters$/,
  mic: /^Roster mic$/
}

/**
 * And what each tab must show besides. Nine a side start on the field, so
 * Defense's grid is empty and in no hierarchy: there the field's highest and
 * lowest cards are read, which a field of another height moves. The grid's own
 * height shows only in the sheet and the footer bar, read on every tab.
 */
export const TAB_PARTS: Record<string, Record<string, RegExp>> = {
  Roster: { list: /^Edit roster players$/ },
  Lineup: { lineup: /^Batting lineup$/, column: /^Roster players$/ },
  Defense: {
    centre: /^(Defense CF card|(Clear|Assign) CF(, .*)?)$/,
    catcher: /^(Defense C card|(Clear|Assign) C(, .*)?)$/
  }
}

/** The footer's parts, whose lowest edge must clear the notice strip. */
const FOOTER_PARTS = ['bar', 'back', 'save', 'mic']

export type Bounds = Record<string, Rect>

export interface Strip {
  top: number
  from: string
}

/**
 * One tab's reads: the sheet online, then, opened over a dropped link,
 * before the notice, with it, and once it has gone.
 */
export interface NoticeReads {
  tab: string
  online?: Bounds
  /** Whether the offline line already showed when `before` was read. */
  early?: boolean
  before: Bounds
  showing?: Bounds
  strip?: Strip
  /** Whether the offline line left once the link was back. */
  left?: boolean
  after?: Bounds
}

/**
 * The offline strip's top, from a hierarchy that shows its line: that of the
 * shortest full-width node around the line that reaches the sheet's bottom,
 * as the strip does. An iPhone's hierarchy holds only the line's own text,
 * whose top is lower than the strip's, so there it is the sheet's bottom
 * less the band the strip fills. Undefined where neither can be read.
 */
export function noticeStrip(
  nodes: Node[],
  sheet: Rect | undefined,
  platform: 'ios' | 'android'
): Strip | undefined {
  const line = nodes.find(n => label(n) === OFFLINE_LINE)?.bounds
  if (line == null || sheet == null) return undefined
  const end = sheet.y + sheet.height
  const strip = nodes
    .flatMap(n => (n.bounds == null ? [] : [{ n, b: n.bounds }]))
    .filter(
      ({ b }) =>
        b.width >= sheet.width * 0.9 &&
        b.height < sheet.height * 0.2 &&
        b.y <= line.y &&
        b.y + b.height >= end - 1
    )
    .sort((a, b) => a.b.height - b.b.height)[0]
  if (strip != null)
    return { top: strip.b.y, from: strip.n.id ?? strip.n.type ?? 'strip' }
  return platform === 'ios'
    ? { top: end - NOTICE_TEXT_AREA, from: 'the sheet’s bottom' }
    : undefined
}

/** Where `read` differs from `before` by more than a pixel, by name. */
export function moved(before: Bounds, read: Bounds): string[] {
  return Object.entries(before)
    .filter(([key, was]) => {
      const now = read[key]
      return (
        now == null ||
        (['x', 'y', 'width', 'height'] as const).some(
          edge => Math.abs(now[edge] - was[edge]) > 1
        )
      )
    })
    .map(([key]) => key)
}

/**
 * What is wrong with a tab's reads, a line each: nothing under the notice may
 * move or resize as it comes or once it has gone, and the footer ends at or
 * above the strip, its buttons clear of it.
 */
export function noticeProblems(read: NoticeReads): string[] {
  const { tab, online, before, showing, strip, after } = read
  const wrong: string[] = []
  const must = ['sheet', 'back', 'save', ...Object.keys(TAB_PARTS[tab] ?? {})]
  const unread = must.filter(key => before[key] == null)
  if (unread.length > 0) wrong.push(`not read before: ${unread.join(', ')}`)
  if (read.early !== false)
    wrong.push('the notice showed before the sheet was read')
  if (showing == null) wrong.push('the offline notice never showed')
  else {
    const keys = moved(before, showing)
    if (keys.length > 0) wrong.push(`moved as it came: ${keys.join(', ')}`)
    if (strip == null) wrong.push('the strip was not read')
    else {
      const ends = (key: string): number | undefined => {
        const b = showing[key]
        return b == null ? undefined : b.y + b.height
      }
      for (const key of FOOTER_PARTS)
        if ((ends(key) ?? -Infinity) > strip.top + 1)
          wrong.push(`${key} runs under the strip (${strip.from})`)
      for (const key of ['back', 'save'])
        if ((ends(key) ?? -Infinity) >= strip.top - 1)
          wrong.push(`${key} touches the strip (${strip.from})`)
    }
  }
  if (read.left !== true) wrong.push('the notice never left')
  if (after == null) wrong.push('not read once it had gone')
  else {
    // The microphone comes back when dictation's health check answers, not
    // with the notice. With it the sheet is the one drawn online; without
    // it, the one under the notice.
    const rest = after.mic == null ? before : online
    const keys = rest == null ? ['online'] : moved(rest, after)
    if (keys.length > 0) wrong.push(`not as it was after: ${keys.join(', ')}`)
  }
  return wrong.map(one => `${tab}: ${one}`)
}
