import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import { type ErrorCode, HttpError } from '../../common/errors'
import {
  DEFAULT_HARD_HIT_MPH,
  MAX_HARD_HIT_MPH,
  MIN_HARD_HIT_MPH
} from '../../common/hardHit'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { lstrings, sprintf } from '../locales/strings'
import { randomUuid } from '../stream/randomUuid'

/** How long after the last tap a figure is saved. */
const SAVE_AFTER_MS = 600

/**
 * This page, as long as it is loaded, and how many speeds have been sent from
 * it: the server drops one that arrives after a later one.
 */
const PAGE = randomUuid()
let choices = 0

const SAYS_WHAT_TO_DO = new Set<ErrorCode>([
  'offline',
  'unauthorized',
  'badRequest'
])

const STEPS = Array.from(
  { length: (MAX_HARD_HIT_MPH - MIN_HARD_HIT_MPH) / 5 + 1 },
  (_, index) => MIN_HARD_HIT_MPH + index * 5
)

/**
 * The exit velocity from which a division counts a ball a radar read as hard
 * hit. The figure changes with each tap and is saved a moment after the last,
 * or as the page closes. One save is out at a time, apart from the page's
 * other saves: a figure chosen meanwhile goes after it, and the row stays
 * live throughout, showing what was chosen until it is saved or refused. A
 * page that closes cannot wait, so its last figure goes beside the one that is
 * out, and whichever arrives first, the last one chosen is kept.
 */
export function HardHitSpeedRow(props: {
  client: TeamStationClient
  divisionId: string
  /** The division's own speed as last read; null is the default. */
  stored: number | null
  onSaved: (mph: number) => void
  /**
   * Told that the figure chosen last was refused, after the page has closed
   * too. One refused with a newer behind it says nothing: that one is kept, or
   * says so itself.
   */
  onRefused: (message: string) => void
}): React.ReactElement {
  const { client, divisionId, stored, onSaved, onRefused } = props
  // What the reader chose, until it is saved or refused.
  const [chosen, setChosen] = useState<number>()
  const saved = stored ?? DEFAULT_HARD_HIT_MPH
  const shown = chosen ?? saved
  const latest = { client, divisionId, onSaved, onRefused, saved }
  const now = useRef(latest)
  now.current = latest
  /** The figure to save next. */
  const waiting = useRef<number | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** How many saves are out, and the figure of the last to go. */
  const out = useRef(0)
  const sent = useRef<number | undefined>(undefined)
  /**
   * Which choice went last, which the saved figure is, and the last to fail:
   * answers cross.
   */
  const sentNth = useRef(0)
  const savedNth = useRef(0)
  const failedNth = useRef(0)

  const save = useCallback(async (mph: number): Promise<void> => {
    const { client, divisionId, onSaved, onRefused } = now.current
    out.current++
    sent.current = mph
    const nth = ++choices
    sentNth.current = nth
    try {
      await client.updateGroup(
        { kind: 'division', id: divisionId },
        { hardHitMph: mph, hardHitChoice: { page: PAGE, nth } },
        { keepalive: true }
      )
      if (nth > savedNth.current) {
        savedNth.current = nth
        now.current.saved = mph
        onSaved(mph)
      }
    } catch (error) {
      failedNth.current = Math.max(failedNth.current, nth)
      if (nth === sentNth.current && waiting.current == null)
        onRefused(
          sprintf(lstrings.hard_hit_not_saved_why, whatToDoAbout(error))
        )
    }
    out.current--
  }, [])
  const send = useCallback(
    async (closing = false): Promise<void> => {
      clearTimeout(timer.current)
      timer.current = undefined
      // A page that closes cannot wait for the save that is out (above).
      if (out.current > 0 && !closing) return
      // A figure chosen while one is out goes after it: at once when its own
      // wait is over, and otherwise when it is.
      while (waiting.current != null && timer.current == null) {
        const mph = waiting.current
        waiting.current = undefined
        // After a failure what is stored is not known, as only the answer may
        // have been lost: whatever is chosen next is sent, the old figure too.
        const known = savedNth.current >= failedNth.current
        const last =
          out.current > 0 ? sent.current : known ? now.current.saved : undefined
        if (mph !== last) await save(mph)
        if (waiting.current == null && out.current === 0) setChosen(undefined)
      }
    },
    [save]
  )
  useEffect(() => {
    // A reload or a closed tab unmounts nothing.
    const close = (): void => {
      send(true).catch(() => undefined)
    }
    globalThis.window?.addEventListener?.('pagehide', close)
    return () => {
      globalThis.window?.removeEventListener?.('pagehide', close)
      send(true).catch(() => undefined)
    }
  }, [send])

  return (
    <SettingStepperRow
      label={lstrings.hard_hit_speed}
      subtitle={lstrings.hard_hit_hint}
      steps={stepsWith(saved, shown)}
      value={shown}
      onChange={mph => {
        setChosen(mph)
        waiting.current = mph
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          send().catch(() => undefined)
        }, SAVE_AFTER_MS)
      }}
    />
  )
}

/**
 * What the reader can do about a refusal. No connection, a session that ended
 * and a figure out of range say it themselves; the rest name only what went
 * wrong, or nothing a reader can use.
 */
function whatToDoAbout(error: unknown): string {
  if (!(error instanceof HttpError)) return lstrings.hard_hit_not_saved_later
  if (SAYS_WHAT_TO_DO.has(error.code)) return error.message
  return error.code === 'forbidden'
    ? lstrings.hard_hit_not_saved_admin
    : lstrings.hard_hit_not_saved_later
}

/** The steps, with a speed set between two of them through the API. */
function stepsWith(...speeds: number[]): number[] {
  return [...new Set([...STEPS, ...speeds])].sort((a, b) => a - b)
}
