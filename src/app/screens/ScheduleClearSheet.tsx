import React, { useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { ScheduleSetup } from '../../common/divisionScheduling'
import { HttpError } from '../../common/errors'
import type {
  ClearCounts,
  ClearReview,
  ClearSelection
} from '../../common/scheduleClearing'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { Button, ListCard, ListRow, SectionHeader } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CheckRow } from '../components/CheckRow'
import { DateRangeCalendar, DateRangeRow } from '../components/DateRangeRow'
import { InPlaceFade } from '../components/InPlaceFade'
import { PickerDialog } from '../components/PickerDialog'
import { Reveal } from '../components/Reveal'
import { useOpening } from '../components/SpreadsheetTable'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

function initialChoice(setup: ScheduleSetup): ClearSelection {
  const chosen = setup.divisions.filter(division =>
    setup.divisionIds.includes(division.id)
  )
  const candidates = chosen.length === 0 ? setup.divisions : chosen
  const ranges = candidates.map(
    division => division.divisionDates ?? division.settings
  )
  const today = new Date().toISOString().slice(0, 10)
  return {
    divisionIds: chosen.map(s => s.id),
    from: ranges.map(s => s.startsOn).sort()[0] ?? today,
    until:
      ranges
        .map(s => s.endsOn)
        .sort()
        .at(-1) ?? today,
    games: true,
    practices: true
  }
}

export function ScheduleClearSheet({
  client,
  leagueId,
  setup,
  onClose,
  onCleared
}: {
  client: TeamStationClient
  leagueId: string
  setup: ScheduleSetup
  onClose: () => void
  onCleared: (result: ClearCounts) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [choice, setChoice] = useState(() => initialChoice(setup))
  const [dates, setDates] = useState(false)
  const [counts, setCounts] = useState<ClearReview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Each opening of the calendar is one of its own: opened again as the last
  // one fades, it starts from the dates chosen, not from that one's taps.
  const calendar = useOpening(dates)
  const pending = useRef(false)
  const begin = useLatestRequest()
  const toggle = (id: string): void => {
    setChoice(value => ({
      ...value,
      divisionIds: value.divisionIds.includes(id)
        ? value.divisionIds.filter(s => s !== id)
        : [...value.divisionIds, id]
    }))
  }
  async function submit(): Promise<void> {
    if (pending.current) return
    pending.current = true
    const current = begin()
    setBusy(true)
    setError('')
    try {
      const result = await client.clearSchedule(
        leagueId,
        choice,
        counts?.reviewToken
      )
      if (current()) {
        if (counts === undefined) setCounts(result)
        else onCleared(result)
      }
    } catch (cause) {
      if (current()) {
        if (cause instanceof HttpError && cause.code === 'conflict')
          setCounts(undefined)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not clear the selected schedule.'
        )
      }
    } finally {
      if (current()) {
        pending.current = false
        setBusy(false)
      }
    }
  }
  const range = {
    startsOn: choice.from,
    endsOn: choice.until,
    onChoose: (next: { startsOn: string; endsOn: string }): void => {
      setChoice(value => ({
        ...value,
        from: next.startsOn,
        until: next.endsOn
      }))
    }
  }
  const closeDates = (): void => {
    setDates(false)
  }
  const gap = theme.rem(0.75)
  const { games: left, leagueNames } = counts?.interleagueLeft ?? NONE_LEFT
  const page = dates ? calendar : counts === undefined ? 'choose' : 'review'
  const failed = error !== '' && !dates
  // One dialog, whose content the calendar takes in the sheet's place: one
  // scrim shows, and iOS is never asked to present a modal while another is
  // still going away.
  return (
    <PickerDialog
      onClose={() => {
        if (dates) closeDates()
        else if (!busy) onClose()
      }}
      holds={`${page} ${String(failed)}`}
    >
      <View style={styles.layout}>
        <Reveal resizes>
          <InPlaceFade id={page}>
            {dates ? (
              <DateRangeCalendar {...range} onClose={closeDates} />
            ) : counts === undefined ? (
              <View style={styles.layout} testID="schedule-clear-sheet">
                <SectionHeader title="Clear games and practices" />
                <SectionHeader title="Divisions" />
                <ListCard>
                  {setup.divisions.map(division => (
                    <CheckRow
                      key={division.id}
                      label={division.name}
                      checked={choice.divisionIds.includes(division.id)}
                      disabled={busy}
                      onToggle={() => {
                        toggle(division.id)
                      }}
                    />
                  ))}
                </ListCard>
                <ListCard>
                  <DateRangeRow
                    {...range}
                    title="Dates"
                    emptyText="Not set"
                    accessibilityLabel="Clear date range"
                    busy={busy}
                    onOpen={() => {
                      setDates(true)
                    }}
                  />
                  {(['games', 'practices'] as const).map(kind => (
                    <CheckRow
                      key={kind}
                      label={kind === 'games' ? 'Games' : 'Practices'}
                      checked={choice[kind]}
                      disabled={busy}
                      onToggle={() => {
                        setChoice(value => ({ ...value, [kind]: !value[kind] }))
                      }}
                    />
                  ))}
                </ListCard>
                <Button
                  label="Review clearing"
                  busy={busy}
                  disabled={
                    busy ||
                    choice.divisionIds.length === 0 ||
                    (!choice.games && !choice.practices)
                  }
                  onPress={() => {
                    submit().catch(() => undefined)
                  }}
                />
              </View>
            ) : (
              <View style={styles.layout} testID="schedule-clear-review">
                <SectionHeader title="Clear games and practices" />
                <Text style={styles.body}>
                  {setup.divisions
                    .filter(s => choice.divisionIds.includes(s.id))
                    .map(s => s.name)
                    .join(', ')}
                </Text>
                <Text style={styles.body}>
                  {formatDateRange(choice.from, choice.until)}
                </Text>
                <ListCard>
                  {choice.games && (
                    <ListRow
                      title="Games to clear"
                      trailing={String(counts.games.cleared)}
                    />
                  )}
                  {choice.games && (
                    <ListRow
                      title="Games kept"
                      trailing={String(counts.games.kept)}
                    />
                  )}
                  {choice.games && left > 0 && (
                    <ListRow
                      title="Interleague games left"
                      subtitle={`You are not an admin of ${leagueNames.join(', ')}`}
                      subtitleNumberOfLines={3}
                      trailing={String(left)}
                    />
                  )}
                  {choice.games && (
                    <ListRow
                      title="Pending game requests to withdraw"
                      titleNumberOfLines={2}
                      subtitle={
                        counts.pendingRequests > 0
                          ? 'Requests your side sent or already accepted'
                          : undefined
                      }
                      subtitleNumberOfLines={3}
                      trailing={String(counts.pendingRequests)}
                    />
                  )}
                  {choice.practices && (
                    <ListRow
                      title="Practices to delete"
                      trailing={String(counts.practices.deleted)}
                    />
                  )}
                </ListCard>
                <Button
                  label="Clear"
                  accessibilityLabel="Confirm clearing"
                  color={theme.dangerColor}
                  busy={busy}
                  disabled={busy}
                  onPress={() => {
                    submit().catch(() => undefined)
                  }}
                />
                <Button
                  label="Edit selection"
                  kind="text"
                  disabled={busy}
                  onPress={() => {
                    setError('')
                    setCounts(undefined)
                  }}
                />
              </View>
            )}
          </InPlaceFade>
        </Reveal>
        <Reveal shown={failed} gapBefore={gap}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        </Reveal>
        <Reveal shown={!dates} gapBefore={gap}>
          <CancelAction
            destructivePrimary={counts != null}
            disabled={busy}
            onPress={onClose}
          />
        </Reveal>
      </View>
    </PickerDialog>
  )
}

const NONE_LEFT: ClearReview['interleagueLeft'] = { games: 0, leagueNames: [] }

const getStyles = cacheStyles((theme: Theme) => ({
  layout: { gap: theme.rem(0.75) },
  body: { fontFamily: theme.regularTextFont, color: theme.primaryTextColor },
  error: { color: theme.dangerColor }
}))
