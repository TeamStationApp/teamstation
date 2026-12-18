import React, { useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type {
  ScheduleSetup,
  SetupDivision
} from '../../common/divisionScheduling'
import { Button, ListCard, SectionHeader } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CheckRow } from '../components/CheckRow'
import { PickerDialog } from '../components/PickerDialog'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** A division without a changed stamp has no new schedule to announce. */
export function changesNotSent(
  division: Pick<SetupDivision, 'changedAt' | 'sentAt'>
): boolean {
  return (
    division.changedAt != null &&
    (division.sentAt == null ||
      Date.parse(division.changedAt) > Date.parse(division.sentAt))
  )
}

export function ScheduleSendSheet({
  client,
  leagueId,
  setup,
  onClose,
  onSent
}: {
  client: TeamStationClient
  leagueId: string
  setup: ScheduleSetup
  onClose: () => void
  onSent: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [selected, setSelected] = useState(() =>
    setup.divisions.filter(s => setup.divisionIds.includes(s.id)).map(s => s.id)
  )
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const begin = useLatestRequest()
  const pending = useRef(false)
  async function send(): Promise<void> {
    if (pending.current || selected.length === 0) return
    pending.current = true
    const current = begin()
    setBusy(true)
    setError('')
    try {
      await client.sendSchedules(leagueId, selected)
      if (current()) onSent()
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not send the schedule notifications.'
        )
    } finally {
      if (current()) {
        pending.current = false
        setBusy(false)
      }
    }
  }
  return (
    <PickerDialog
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <View style={styles.layout} testID="schedule-send-sheet">
        <SectionHeader title="Send notifications" />
        <Text style={styles.body}>
          Teams will receive their game and practice totals. Other leagues can
          respond to the waiting game requests.
        </Text>
        <ListCard>
          {setup.divisions.map(division => (
            <CheckRow
              key={division.id}
              label={division.name}
              checked={selected.includes(division.id)}
              disabled={busy}
              detail={changesNotSent(division) ? 'Changes not sent' : undefined}
              onToggle={() => {
                setSelected(ids =>
                  ids.includes(division.id)
                    ? ids.filter(id => id !== division.id)
                    : [...ids, division.id]
                )
              }}
            />
          ))}
        </ListCard>
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <Button
          label="Send notifications"
          accessibilityLabel="Send divisional notifications"
          busy={busy}
          disabled={busy || selected.length === 0}
          onPress={() => {
            send().catch(() => undefined)
          }}
        />
        <CancelAction disabled={busy} onPress={onClose} />
      </View>
    </PickerDialog>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  layout: { gap: theme.rem(0.75) },
  body: { fontFamily: theme.regularTextFont, color: theme.primaryTextColor },
  error: { color: theme.dangerColor }
}))
