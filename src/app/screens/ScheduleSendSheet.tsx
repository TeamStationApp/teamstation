import React, { useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { SetupDivision } from '../../common/divisionScheduling'
import { Button, ListCard, SectionHeader } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CheckRow } from '../components/CheckRow'
import { PickerDialog } from '../components/PickerDialog'
import { Reveal } from '../components/Reveal'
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

/** A division as the sheet lists it. */
export interface SendDivision {
  id: string
  /** Its name, with its league's in a run of several. */
  name: string
  /** Whether its schedule changed since it was last sent. */
  changed: boolean
  /** Ticked as the sheet opens. */
  checked: boolean
}

/**
 * Chooses the divisions whose teams are told of their schedules: the league's
 * own, or every one its run scheduled in each of its leagues.
 */
export function ScheduleSendSheet({
  client,
  leagueId,
  runLeagueIds = [],
  divisions,
  onClose,
  onSent
}: {
  client: TeamStationClient
  leagueId: string
  /** The leagues scheduled with it. */
  runLeagueIds?: string[]
  divisions: readonly SendDivision[]
  onClose: () => void
  onSent: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(divisions.flatMap(({ id, checked }) => (checked ? [id] : [])))
  )
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const begin = useLatestRequest()
  const pending = useRef(false)
  async function send(): Promise<void> {
    if (pending.current || selected.size === 0) return
    pending.current = true
    const current = begin()
    setBusy(true)
    setError('')
    try {
      await client.sendSchedules(
        leagueId,
        [...selected],
        runLeagueIds.length === 0 ? {} : { runLeagueIds }
      )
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
      holds={error}
    >
      <View style={styles.layout} testID="schedule-send-sheet">
        <SectionHeader title="Send notifications" />
        <Text style={styles.body}>
          Teams will receive their game and practice totals. Other leagues can
          respond to the waiting game requests.
        </Text>
        <ListCard>
          {divisions.map(({ id, name, changed }) => (
            <CheckRow
              key={id}
              label={name}
              checked={selected.has(id)}
              disabled={busy}
              detail={changed ? 'Changes not sent' : undefined}
              onToggle={() => {
                setSelected(ids => {
                  const next = new Set(ids)
                  if (!next.delete(id)) next.add(id)
                  return next
                })
              }}
            />
          ))}
        </ListCard>
        <Reveal shown={error !== ''} gapBefore={theme.rem(0.75)}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        </Reveal>
        <Button
          label="Send notifications"
          accessibilityLabel="Send divisional notifications"
          busy={busy}
          disabled={busy || selected.size === 0}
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
