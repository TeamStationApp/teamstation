import { expect } from 'chai'

import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureManifest } from '../../core/fixtures'
import { eventually } from '../../core/readback'
import type { HarnessContext } from '../../core/spec'
import { insert, newId, stackSql } from '../umpires/seed'
import { until, type Web } from '../umpires/web'
import { programSeason } from './programSeason'

/**
 * Field entry's motion: the rating wheel, the save status beside it and the
 * rating sheet, on an open tryout of the `umpire-league` world whose two
 * stations, Hitting and Throwing, run 0 to 10. Uma Lee assesses Billy Lee
 * (#10) and Ryne Sandberg (#11), an invented player with no account.
 */
export interface MotionDay {
  id: string
  path: string
  billy: string
  sandberg: string
}

export const STATIONS = ['Hitting', 'Throwing'] as const

export async function motionDay(
  ctx: HarnessContext,
  world: FixtureManifest,
  name: string
): Promise<MotionDay> {
  const sql = stackSql(ctx)
  const id = newId('assessment')
  await insert(sql, 'league_assessments', {
    id,
    league_id: world.ids.league,
    season_id: await programSeason(ctx, world),
    name,
    state: 'open',
    rubric: JSON.stringify([
      {
        id: 'hit',
        letter: 'A',
        name: 'Hitting',
        description: 'Contact and power',
        type: 'integer',
        minimum: 0,
        maximum: 10
      },
      {
        id: 'arm',
        letter: 'B',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 10
      }
    ])
  })
  const sandberg = mintUserId()
  await insert(sql, 'users', {
    id: sandberg,
    first_name: 'Ryne',
    last_name: 'Sandberg',
    display_name: 'Ryne Sandberg',
    login_enabled: false
  })
  for (const [user, number] of [
    [world.accounts.billy.userId, 10],
    [sandberg, 11]
  ] as const)
    await insert(sql, 'assessment_players', {
      assessment_id: id,
      user_id: user,
      number
    })
  await insert(sql, 'assessment_assessors', {
    assessment_id: id,
    user_id: world.accounts.uma.userId
  })
  return {
    id,
    path: '/groups/league/' + world.ids.league + '/assessments/' + id,
    billy: world.accounts.billy.userId,
    sandberg
  }
}

/** Uma's saved readings of one station for one player. */
export async function readings(
  ctx: HarnessContext,
  day: MotionDay,
  rating: string,
  player: string
): Promise<Array<{ reading: number | null; version: number }>> {
  const { rows } = await stackSql(ctx)(
    'select reading, version from assessment_entries where assessment_id=$1 and rating_id=$2 and player_id=$3',
    [day.id, rating, player]
  )
  return rows.map(row => ({
    reading: row.reading == null ? null : Number(row.reading),
    version: Number(row.version)
  }))
}

/** Waits until Uma's one saved reading is `reading`, written `version` times. */
export async function savedAs(
  ctx: HarnessContext,
  day: MotionDay,
  rating: string,
  player: string,
  reading: number,
  version: number
): Promise<void> {
  await eventually(async () => {
    expect(await readings(ctx, day, rating, player)).deep.eq([
      { reading, version }
    ])
  }, 15000)
}

/** The wheel of `station` for `player`, by its accessible name. */
export function wheelOf(station: string, player: string): string {
  return `[aria-label="${station} for ${player}"]`
}

export const SHEET = '[data-testid="assessment-station-sheet"]'
export const HEADER = '[aria-label^="Rating station, "]'

/** What the page's recorder saw: read-only observers, in page time. */
export interface Motion {
  /** When a wheel number moved (its transform changed). */
  moves: number[]
  /** When the pointer last came up. */
  ups: number[]
  /** Each height the row and the list took, from their first. */
  rows: number[]
  lists: number[]
  /**
   * Each state the row's save status showed, and when: `saving` (its
   * spinner, once per value committed), `Saved` (its check), or `` (the
   * number alone).
   */
  status: Array<{ t: number; text: string }>
  /** The sheet's top while it was on the page, and when it left. */
  sheet: Array<{ t: number; top: number }>
  sheetGone: number[]
  /** Each name the station header took, and when. */
  header: Array<{ t: number; label: string }>
}

/**
 * Starts the page's recorder on `player`'s wheel of `station`: observers
 * that only read (a MutationObserver, a ResizeObserver and a pointerup
 * listener), so the scenario can say afterwards what moved, when, and how
 * often the row began saving: once per value the wheel committed. (The web
 * build draws no `aria-valuenow`: react-native-web takes no
 * `accessibilityValue`.) The row is the list's child holding the
 * wheel; the list holds every player's row.
 */
export async function recordMotion(
  web: Web,
  station: string,
  player: string
): Promise<void> {
  const ok = await web.web.evaluate(
    (wheelCss: string, sheetCss: string, headerCss: string) => {
      const w = window as unknown as Record<string, unknown>
      const old = w.__e2eMotionStop as (() => void) | undefined
      if (old !== undefined) old()
      const wheel = document.querySelector(wheelCss)
      if (wheel === null) return false
      // The list: the nearest parent of this wheel holding a second wheel
      // of the same station.
      const label = String(wheel.getAttribute('aria-label'))
      const prefix = label.slice(0, label.indexOf(' for ') + 5)
      const all = [...document.querySelectorAll('[aria-label]')].filter(n =>
        String(n.getAttribute('aria-label')).startsWith(prefix)
      )
      let list: Element | null = wheel.parentElement
      while (
        list !== null &&
        !all.some(other => other !== wheel && list!.contains(other))
      )
        list = list.parentElement
      if (list === null) return false
      let row: Element = wheel
      while (row.parentElement !== list) row = row.parentElement!
      // The status is drawn afresh for each phase, so it is looked up each
      // time. It sits in the number column: the player's number shows
      // there at rest, under a spinner while saving and a green check
      // labelled "Saved" after, so only the marks are read.
      const statusText = (): string => {
        const status = row.querySelector(
          '[data-testid="assessment-save-status"]'
        )
        if (status === null) return ''
        if (status.querySelector('[role="progressbar"]') !== null)
          return 'saving'
        if (status.querySelector('[aria-label="Saved"]') !== null)
          return 'Saved'
        return ''
      }
      const m: Record<string, unknown[]> = {
        moves: [],
        ups: [],
        rows: [],
        lists: [],
        status: [],
        sheet: [],
        sheetGone: [],
        header: []
      }
      w.__e2eMotion = m
      const now = (): number => performance.now()
      const header = document.querySelector(headerCss)
      if (header !== null)
        m.header.push({ t: now(), label: header.getAttribute('aria-label') })
      let shown = statusText()
      m.status.push({ t: now(), text: shown })
      const sizes = new ResizeObserver(entries => {
        for (const entry of entries)
          (entry.target === row ? m.rows : m.lists).push(
            entry.target.getBoundingClientRect().height
          )
      })
      sizes.observe(row)
      sizes.observe(list)
      const changes = new MutationObserver(records => {
        const t = now()
        for (const record of records) {
          const target = record.target as Element
          if (record.type === 'attributes') {
            if (wheel.contains(target) && record.attributeName === 'style')
              m.moves.push(t)
            else if (target.matches(sheetCss))
              m.sheet.push({ t, top: target.getBoundingClientRect().top })
            else if (
              target.matches(headerCss) &&
              record.attributeName === 'aria-label'
            )
              m.header.push({ t, label: target.getAttribute('aria-label') })
          }
          if (record.type === 'childList')
            for (const gone of record.removedNodes)
              if (
                gone instanceof Element &&
                (gone.matches(sheetCss) ||
                  gone.querySelector(sheetCss) !== null)
              )
                m.sheetGone.push(t)
        }
        const text = statusText()
        if (text !== shown) {
          shown = text
          m.status.push({ t, text })
        }
      })
      changes.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
        attributeFilter: ['style', 'aria-label']
      })
      const up = (): void => {
        m.ups.push(now())
      }
      window.addEventListener('pointerup', up, true)
      w.__e2eMotionStop = () => {
        sizes.disconnect()
        changes.disconnect()
        window.removeEventListener('pointerup', up, true)
      }
      return true
    },
    wheelOf(station, player),
    SHEET,
    HEADER
  )
  if (!ok) throw new Error(`No ${station} wheel for ${player} in a list`)
}

/** What the recorder has seen so far. */
export async function motion(web: Web): Promise<Motion> {
  return await web.web.evaluate(
    () =>
      JSON.parse(
        JSON.stringify(
          (window as unknown as Record<string, unknown>).__e2eMotion
        )
      ) as Motion
  )
}

/**
 * The wheel's box, and the number nearest its middle: its index (N/A is 0)
 * and text, and how far its centre is from the wheel's, in CSS pixels.
 */
export async function wheelNow(
  web: Web,
  station: string,
  player: string
): Promise<{
  x: number
  y: number
  width: number
  now: number
  text: string
  off: number
}> {
  const shown = await web.web.evaluate(
    (css: string) => {
      const wheel = document.querySelector(css)
      if (wheel === null) return null
      const box = wheel.getBoundingClientRect()
      const middle = box.left + box.width / 2
      let best: { now: number; text: string; off: number } | null = null
      for (const number of wheel.querySelectorAll(
        '[data-testid^="wheel-number-"]'
      )) {
        const inner = number.getBoundingClientRect()
        const off = inner.left + inner.width / 2 - middle
        if (best === null || Math.abs(off) < Math.abs(best.off))
          best = {
            now: Number(
              String(number.getAttribute('data-testid')).slice(
                'wheel-number-'.length
              )
            ),
            text: String(number.textContent).trim(),
            off
          }
      }
      return best === null
        ? null
        : {
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
            width: box.width,
            ...best
          }
    },
    wheelOf(station, player)
  )
  if (shown == null) throw new Error(`No ${station} wheel for ${player}`)
  return shown
}

/**
 * Waits until the wheel rests: the same number sits in its middle, to the
 * pixel, for three checks running.
 */
export async function atRest(
  web: Web,
  station: string,
  player: string
): Promise<void> {
  await until(
    web,
    (css: string) => {
      const w = window as unknown as Record<string, number>
      const wheel = document.querySelector(css)
      if (wheel === null) return false
      const box = wheel.getBoundingClientRect()
      const middle = box.left + box.width / 2
      let found = -1
      for (const number of wheel.querySelectorAll(
        '[data-testid^="wheel-number-"]'
      )) {
        const inner = number.getBoundingClientRect()
        if (Math.abs(inner.left + inner.width / 2 - middle) < 1)
          found = Number(
            String(number.getAttribute('data-testid')).slice(
              'wheel-number-'.length
            )
          )
      }
      const same = found >= 0 && found === w.__e2eRestAt
      w.__e2eRestAt = found
      w.__e2eRest = same
        ? (Number.isFinite(w.__e2eRest) ? w.__e2eRest : 0) + 1
        : 0
      return w.__e2eRest >= 3
    },
    wheelOf(station, player)
  )
}

/** Waits until the sheet rests at the foot of the window, three checks running. */
export async function sheetSettled(web: Web): Promise<void> {
  await until(
    web,
    (css: string) => {
      const w = window as unknown as Record<string, number>
      const sheet = document.querySelector(css)
      if (sheet === null) return false
      const top = sheet.getBoundingClientRect().top
      const still = w.__e2eSheetTop === top
      w.__e2eSheetTop = top
      w.__e2eSheetStill = still
        ? (Number.isFinite(w.__e2eSheetStill) ? w.__e2eSheetStill : 0) + 1
        : 0
      return (
        w.__e2eSheetStill >= 3 &&
        sheet.getBoundingClientRect().bottom <= innerHeight + 1
      )
    },
    SHEET
  )
}

/** Waits until the sheet has left the page. */
export async function sheetGone(web: Web): Promise<void> {
  await until(web, (css: string) => document.querySelector(css) === null, SHEET)
}

/** The centre of the first element `css` names, in CSS pixels. */
export async function centreOf(
  web: Web,
  css: string
): Promise<{ x: number; y: number; height: number }> {
  return await web.web.evaluate((selector: string) => {
    const box = document.querySelector(selector)!.getBoundingClientRect()
    return {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      height: box.height
    }
  }, css)
}
