import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  DEFAULT_HARD_HIT_MPH,
  MAX_HARD_HIT_MPH,
  MIN_HARD_HIT_MPH
} from '../../common/hardHit'
import { settingRowStyles } from '../components/settings/settingRowStyles'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** How long after the last tap a figure is saved. */
const SAVE_AFTER_MS = 600

const STEPS = Array.from(
  { length: (MAX_HARD_HIT_MPH - MIN_HARD_HIT_MPH) / 5 + 1 },
  (_, index) => MIN_HARD_HIT_MPH + index * 5
)

/**
 * The exit velocity from which a division counts a ball a radar read as hard
 * hit. The figure changes with each tap and is saved a moment after the last,
 * or as the page closes. One save is out at a time, apart from the page's
 * other saves: a figure chosen meanwhile goes after it, and the row stays
 * live throughout, showing what was chosen until it is saved or refused.
 */
export function HardHitSpeedRow(props: {
  client: TeamStationClient
  divisionId: string
  /** The division's own speed as last read; null is the default. */
  stored: number | null
  onSaved: (mph: number) => void
  /** Told of a refused save, after the page has closed too. */
  onRefused: (message: string) => void
}): React.ReactElement {
  const { client, divisionId, stored, onSaved, onRefused } = props
  const theme = useTheme()
  const row = settingRowStyles(theme)
  const styles = getStyles(theme)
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
  const sending = useRef(false)

  const send = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (sending.current) return
    sending.current = true
    // A figure chosen while one is out goes after it: at once when its own
    // wait is over, and otherwise when it is.
    while (waiting.current != null && timer.current == null) {
      const mph = waiting.current
      waiting.current = undefined
      const { client, divisionId, onSaved, onRefused } = now.current
      try {
        if (mph !== now.current.saved) {
          await client.updateGroup(
            { kind: 'division', id: divisionId },
            { hardHitMph: mph }
          )
          now.current.saved = mph
          onSaved(mph)
        }
      } catch (error) {
        onRefused(
          error instanceof Error ? error.message : lstrings.hard_hit_not_saved
        )
      }
      if (waiting.current == null) setChosen(undefined)
    }
    sending.current = false
  }, [])
  useEffect(
    () => () => {
      send().catch(() => undefined)
    },
    [send]
  )

  return (
    <View>
      <SettingStepperRow
        label={lstrings.hard_hit_speed}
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
      <Text style={[row.subtitle, styles.hint]}>{lstrings.hard_hit_hint}</Text>
    </View>
  )
}

/** The steps, with a speed set between two of them through the API. */
function stepsWith(...speeds: number[]): number[] {
  return [...new Set([...STEPS, ...speeds])].sort((a, b) => a - b)
}

const getStyles = cacheStyles((theme: Theme) => ({
  hint: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(0.75)
  }
}))
