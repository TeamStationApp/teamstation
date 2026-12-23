import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { addDays, monthDay } from '../../common/calendarDates'
import { eventLocalRange, zoneName } from '../../common/eventTime'
import { weekdayOf } from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import type {
  PracticeBookedOver,
  PracticePreview
} from '../../common/practicePreviews'
import { Button, ListCard, ListRow, Screen, SectionHeader } from '../components'
import { CardSwap } from '../components/CardSwap'
import { InPlaceFade } from '../components/InPlaceFade'
import { NameLine } from '../components/NameLine'
import { Reveal } from '../components/Reveal'
import { usePaneWidth } from '../components/useBreakpoint'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

const reasons = {
  blackout: 'all dates blacked out',
  teamBusy: 'team or head coach busy',
  noFieldTime: 'no field time'
}
const STOPPED = 'stopped at the build’s time limit'

/** A practice of the preview, with the names of the teams that share its slot. */
type SharedPractice = PracticePreview['practices'][number] & {
  sharedWith: string[]
}

/**
 * The names of the other teams in each practice's slot, by its key: the
 * preview's practices of the same division, field and start, and the published
 * ones it joins. Grouped once, so each row and the slot it names agree.
 */
function sharedNames(preview: PracticePreview): Map<string, string[]> {
  const slots = new Map<string, string[]>()
  const slotOf = (practice: PracticePreview['practices'][number]): string =>
    JSON.stringify([practice.divisionId, practice.fieldId, practice.startAt])
  for (const practice of preview.practices) {
    const slot = slotOf(practice)
    const teams = slots.get(slot)
    if (teams === undefined) slots.set(slot, [practice.teamId])
    else teams.push(practice.teamId)
  }
  const names = new Map<string, string[]>()
  for (const practice of preview.practices) {
    const others = [
      ...slots.get(slotOf(practice))!,
      ...(preview.joinedTeamIds?.[practice.key] ?? [])
    ].filter(team => team !== practice.teamId)
    names.set(
      practice.key,
      [...new Set(others)]
        .flatMap(team => {
          const name = preview.teamNames[team]
          return name === undefined ? [] : [name]
        })
        .sort((a, b) => a.localeCompare(b))
    )
  }
  return names
}

/**
 * Why a practice sits on another league's booking: none was free or shared
 * then. Empty for a practice on free or shared time.
 */
function bookedOverText(booking: PracticeBookedOver | undefined): string {
  return booking == null
    ? ''
    : ` · Booked over ${booking.league}’s ${booking.kind}: no free time was left`
}

function practicesByWeek(
  preview: PracticePreview
): Array<[string, SharedPractice[]]> {
  const shared = sharedNames(preview)
  const groups = new Map<string, SharedPractice[]>()
  for (const practice of preview.practices) {
    const day = gameCalendarDay(
      practice.startAt,
      preview.timezones[practice.divisionId]
    )
    const monday = addDays(day, -((weekdayOf(day) + 6) % 7))
    let week = groups.get(monday)
    if (week === undefined) {
      week = []
      groups.set(monday, week)
    }
    week.push({ ...practice, sharedWith: shared.get(practice.key)! })
  }
  for (const week of groups.values()) {
    week.sort((a, b) => {
      const teamOrder = preview.teamNames[a.teamId].localeCompare(
        preview.teamNames[b.teamId]
      )
      return teamOrder === 0 ? a.startAt.localeCompare(b.startAt) : teamOrder
    })
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
}

export function PracticePreviewScreen({
  client,
  previewId,
  onDiscarded
}: {
  client: TeamStationClient
  previewId: string
  onDiscarded: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const wide = usePaneWidth() >= theme.rem(48)
  const handoff = useTitleHandoff('Practice preview')
  const begin = useLatestRequest()
  const [preview, setPreview] = useState<PracticePreview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const pending = useRef(false)
  useEffect(() => {
    const current = begin()
    pending.current = false
    setBusy(false)
    setPreview(undefined)
    setError('')
    client
      .practicePreview(previewId)
      .then(result => {
        if (current()) setPreview(result)
      })
      .catch((cause: unknown) => {
        if (current())
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load the practice preview.'
          )
      })
  }, [begin, client, previewId, revision])
  const weeks = useMemo(
    () => (preview === undefined ? [] : practicesByWeek(preview)),
    [preview]
  )
  async function save(publish: boolean): Promise<void> {
    if (pending.current || preview?.status !== 'open') return
    pending.current = true
    const current = begin()
    setBusy(true)
    setError('')
    try {
      if (publish) {
        const result = await client.publishPracticePreview(previewId)
        if (current()) setPreview(result)
      } else {
        await client.discardPracticePreview(previewId)
        if (current()) onDiscarded()
      }
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not update this practice preview.'
        )
    } finally {
      if (current()) {
        pending.current = false
        setBusy(false)
      }
    }
  }
  const failure = (
    <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text>
  )
  return (
    <Screen wide={wide} onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Practice preview
          </Text>
          <NameLine
            name={
              preview == null
                ? ''
                : `${preview.practices.length} ${
                    preview.practices.length === 1 ? 'practice' : 'practices'
                  }${preview.status === 'published' ? ' published' : ''}`
            }
            style={styles.secondary}
          />
        </View>
        <InPlaceFade
          id={preview != null ? 'loaded' : error === '' ? 'loading' : 'error'}
        >
          {preview == null ? (
            error === '' ? (
              <ActivityIndicator accessibilityLabel="Loading practice preview" />
            ) : (
              <View style={styles.part}>
                {failure}
                <Button
                  label="Retry"
                  onPress={() => {
                    setRevision(value => value + 1)
                  }}
                />
              </View>
            )
          ) : (
            // With Reduce Motion on, a line or the buttons that come or go fade
            // what is under them to its new place.
            <CardSwap holds={[error, preview.status].join('|')} stays>
              <View style={styles.part}>
                <Reveal resizes shown={error !== ''} gapAfter={theme.rem(1)}>
                  {failure}
                </Reveal>
                <Reveal
                  shown={preview.status === 'open'}
                  gapAfter={theme.rem(1)}
                >
                  <View style={styles.actions}>
                    <Button
                      label="Publish practices"
                      disabled={busy}
                      onPress={() => {
                        save(true).catch(() => undefined)
                      }}
                    />
                    <Button
                      label="Discard preview"
                      kind="text"
                      disabled={busy}
                      onPress={() => {
                        save(false).catch(() => undefined)
                      }}
                    />
                  </View>
                </Reveal>
                <View style={wide ? styles.columns : styles.week}>
                  {preview.shortfalls.length > 0 && (
                    <View style={[styles.week, wide && styles.column]}>
                      <SectionHeader title="Shortfalls" />
                      <ListCard>
                        {preview.shortfalls.map((line, index) => (
                          <ListRow
                            key={JSON.stringify([
                              line.divisionId,
                              line.teamId,
                              line.weekOf,
                              line.part,
                              index
                            ])}
                            title={
                              'Week of ' +
                              monthDay(line.weekOf) +
                              ' · ' +
                              preview.teamNames[line.teamId]
                            }
                            subtitle={
                              preview.divisionNames[line.divisionId] +
                              ' · ' +
                              line.placed +
                              ' of ' +
                              line.wanted +
                              (line.part === 'weekdays'
                                ? ' weekday'
                                : ' weekend') +
                              (line.wanted === 1 ? ' practice' : ' practices') +
                              ' (' +
                              (line.timeLimit === true
                                ? STOPPED
                                : reasons[line.cause]) +
                              ')'
                            }
                            subtitleNumberOfLines={0}
                          />
                        ))}
                      </ListCard>
                    </View>
                  )}
                  <View style={[styles.week, wide && styles.column]}>
                    {weeks.map(([monday, practices]) => (
                      <View key={monday} style={styles.week}>
                        <SectionHeader title={'Week of ' + monthDay(monday)} />
                        <ListCard>
                          {practices.map(p => (
                            <ListRow
                              key={p.key}
                              title={preview.teamNames[p.teamId]}
                              subtitle={
                                eventLocalRange(
                                  p.startAt,
                                  p.endAt,
                                  preview.timezones[p.divisionId]
                                ) +
                                ' ' +
                                zoneName(
                                  p.startAt,
                                  preview.timezones[p.divisionId]
                                ) +
                                ' · ' +
                                preview.fieldNames[p.fieldId] +
                                (p.sharedWith.length === 0
                                  ? ''
                                  : ' · Shared with ' +
                                    p.sharedWith.join(', ')) +
                                bookedOverText(preview.bookedOver?.[p.key])
                              }
                              subtitleNumberOfLines={0}
                              detail={preview.divisionNames[p.divisionId]}
                            />
                          ))}
                        </ListCard>
                      </View>
                    ))}
                  </View>
                </View>
              </View>
            </CardSwap>
          )}
        </InPlaceFade>
      </View>
    </Screen>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  page: {
    width: '100%',
    maxWidth: theme.rem(74),
    alignSelf: 'center',
    gap: theme.rem(1)
  },
  columns: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(1)
  },
  column: { flex: 1, minWidth: 0 },
  week: { gap: theme.rem(0.5) },
  part: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  secondary: {
    fontFamily: theme.regularTextFont,
    color: theme.secondaryTextColor
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.rem(0.5) },
  error: { color: theme.dangerColor }
}))
