import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  ActivityIndicator,
  InputAccessoryView,
  Keyboard,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import {
  entryDefinition,
  numericRating,
  validReading
} from '../../common/assessmentRubric'
import type { AssessmentResults } from '../../common/leagueAssessments'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { DragSheet } from '../components/DragSheet'
import { useHorizontalWheelWidth } from '../components/HorizontalWheel'
import { PickerDialog } from '../components/PickerDialog'
import { RadioMark } from '../components/RadioMark'
import { SearchField } from '../components/SearchField'
import { useTheme } from '../theme/ThemeContext'
import { useUmpireStyles } from '../umpires/shared'
import { AssessmentWheel } from './AssessmentWheel'
import { type EntryCell, entryQueue } from './entryQueue'
import { useLeagueSearchField } from './useLeagueSearchField'

export function AssessmentEntry({
  data,
  userId,
  onWrite,
  onDefinitionChange,
  queueOwner = onWrite,
  onBack
}: {
  data: AssessmentResults
  userId: string
  queueOwner?: object
  onDefinitionChange?: () => void
  onWrite: (cell: EntryCell) => Promise<{ version: number }>
  onBack: () => void
}): React.ReactElement {
  const { assessment, players } = data
  const s = useUmpireStyles()
  const theme = useTheme()
  const stations = assessment.rubric.filter(numericRating)
  const note = assessment.rubric.find(r => r.type === 'text')
  const [stationId, setStation] = useState(
    assessment.lastRatingId ?? stations[0]?.id
  )
  const station = stations.find(r => r.id === stationId) ?? stations[0]
  const [query, setQuery] = useState('')
  const search = useLeagueSearchField(
    <SearchField
      testID="assessment-field-search"
      placeholder="Find by number or name"
      value={query}
      onChangeText={setQuery}
    />
  )
  const [order, setOrder] = useState({ column: 'number', descending: false })
  const [choosing, setChoosing] = useState(false)
  /** The rating tapped in the sheet, switched to once the sheet has left. */
  const chosen = useRef<string | null>(null)
  const wheelWidth = useHorizontalWheelWidth()
  const screen = useWindowDimensions()
  /** Room for the player beside the wheel; otherwise the wheel goes beneath. */
  const inline = screen.width >= wheelWidth + theme.rem(20)
  const [noteDraft, setNote] = useState<{
    playerId: string
    initialValue: string
    value: string
    ratingId: string
    definition: string
    version: number
  } | null>(null)
  const [, notify] = useReducer((i: number) => i + 1, 0)
  const queue = useMemo(
    () =>
      entryQueue(onWrite, {
        owner: queueOwner,
        assessmentId: assessment.id,
        userId
      }),
    [onWrite, queueOwner, assessment.id, userId]
  )
  const refreshDefinition = useRef(onDefinitionChange)
  refreshDefinition.current = onDefinitionChange
  useEffect(() => {
    const unsubscribe = queue.subscribe(changed => {
      notify()
      if (changed === true) refreshDefinition.current?.()
    })
    return () => {
      unsubscribe()
      queue.flushAll().catch(() => undefined)
    }
  }, [queue])
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const resume = useRef(assessment.lastPlayerId)
  const shown = useMemo(() => {
    const lookup = query.toLowerCase().trim()
    const rows = players.filter(p =>
      [String(p.number ?? ''), p.name, p.firstName, p.lastName].some(v =>
        v.toLowerCase().includes(lookup)
      )
    )
    return rows.sort((a, b) => {
      if (
        order.column === 'number' &&
        (a.number == null || b.number == null) &&
        a.number !== b.number
      )
        return a.number == null ? 1 : -1
      const cmp =
        order.column === 'name'
          ? a.name.localeCompare(b.name)
          : (a.number ?? 0) - (b.number ?? 0)
      return cmp === 0
        ? a.userId.localeCompare(b.userId)
        : order.descending
          ? -cmp
          : cmp
    })
  }, [order, players, query])
  const sort = (column: string): void => {
    setOrder(o => ({
      column,
      descending: o.column === column && !o.descending
    }))
  }
  const heading = (
    column: string,
    label: string,
    style: object
  ): React.ReactElement => (
    <Pressable
      style={style}
      accessibilityRole="button"
      onPress={() => {
        sort(column)
      }}
      accessibilityLabel={
        label +
        (order.column === column
          ? order.descending
            ? ' descending'
            : ' ascending'
          : '')
      }
    >
      <Text style={[s.tableText, s.tableHeading]}>
        {label} {order.column === column ? (order.descending ? '↓' : '↑') : ''}
      </Text>
    </Pressable>
  )
  const doneNote = (): void => {
    if (noteDraft == null || note == null) return
    if (noteDraft.value !== noteDraft.initialValue)
      queue.change(
        noteDraft.playerId,
        noteDraft.ratingId,
        noteDraft.value === '' ? null : noteDraft.value,
        noteDraft.version,
        noteDraft.definition
      )
    Keyboard.dismiss()
    setNote(null)
  }
  const activePlayer = players.find(p => p.userId === noteDraft?.playerId)
  const failure = (cell: EntryCell | undefined): React.ReactNode =>
    cell?.phase === 'error' && (
      <View>
        <Text style={s.error}>{cell.error}</Text>
        {cell.changedRating != null && (
          <Text style={s.hint}>
            {cell.changedRating.name} · {cell.changedRating.type}
            {numericRating(cell.changedRating) &&
              ' · ' +
                cell.changedRating.minimum +
                '–' +
                cell.changedRating.maximum}{' '}
            {cell.changedRating.description}
          </Text>
        )}
        {cell.serverValue !== undefined && (
          <Text style={s.hint}>
            Current saved value · {cell.serverValue ?? 'N/A'}
          </Text>
        )}
        <Button
          compact
          kind="text"
          disabled={
            cell.changedRating != null &&
            (cell.changedRating.type === 'text'
              ? cell.value !== null && typeof cell.value !== 'string'
              : !numericRating(cell.changedRating) ||
                (cell.value !== null && typeof cell.value !== 'number') ||
                !validReading(cell.changedRating, cell.value))
          }
          label={
            cell.serverValue === undefined ? 'Retry save' : 'Apply my edit'
          }
          onPress={() => {
            queue.retry(cell.playerId, cell.ratingId)
          }}
        />
        {cell.serverValue !== undefined && (
          <Button
            compact
            kind="text"
            label="Use saved value"
            onPress={() => {
              queue.acceptSaved(cell.playerId, cell.ratingId)
            }}
          />
        )}
      </View>
    )
  return (
    <View style={{ flex: 1, gap: theme.rem(0.4) }}>
      <View style={s.row}>
        <Button kind="text" compact label="Back" onPress={onBack} />
        <Text style={[s.text, s.tableHeading]}>{assessment.name}</Text>
      </View>
      {station == null ? (
        <Text style={s.hint}>No numeric ratings are defined.</Text>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'Rating station, ' + station.name}
            accessibilityState={{ expanded: choosing }}
            aria-expanded={choosing}
            onPress={() => {
              setChoosing(true)
            }}
            {...(Platform.OS === 'web'
              ? {
                  onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
                    const e = event as unknown as {
                      key: string
                      preventDefault: () => void
                    }
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
                    e.preventDefault()
                    setStation(
                      stations[
                        Math.min(
                          stations.length - 1,
                          Math.max(
                            0,
                            stations.indexOf(station) +
                              (e.key === 'ArrowDown' ? 1 : -1)
                          )
                        )
                      ].id
                    )
                  }
                }
              : {})}
            style={{
              padding: theme.rem(0.7),
              backgroundColor: theme.cardBackgroundColor,
              borderRadius: theme.rem(theme.radiusRem)
            }}
          >
            <Text style={[s.text, s.tableHeading]}>{station.name} ▾</Text>
            <Text style={s.hint}>{station.description}</Text>
          </Pressable>
          {choosing && (
            <DragSheet
              title="Ratings"
              closeLabel="Close ratings"
              testID="assessment-station-sheet"
              onDismissed={() => {
                const next = chosen.current
                chosen.current = null
                setChoosing(false)
                if (next != null) setStation(next)
              }}
            >
              {dismiss =>
                stations.map(r => (
                  <Pressable
                    key={r.id}
                    accessibilityRole="button"
                    accessibilityLabel={r.name}
                    accessibilityState={{ selected: r.id === station.id }}
                    aria-selected={r.id === station.id}
                    onPress={() => {
                      chosen.current = r.id
                      dismiss()
                    }}
                    style={{
                      minHeight: 48,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: theme.rem(0.75),
                      paddingVertical: theme.rem(0.5),
                      borderTopWidth: 1,
                      borderColor: theme.glassBorderColor
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={s.text}>{r.name}</Text>
                      {r.description !== '' && (
                        <Text style={s.hint}>{r.description}</Text>
                      )}
                    </View>
                    <RadioMark on={r.id === station.id} />
                  </Pressable>
                ))
              }
            </DragSheet>
          )}
          {search.inline}
          <View style={[s.tableRow, { paddingVertical: 8 }]}>
            {heading('number', 'Player #', { width: theme.rem(3.5) })}
            {heading('name', 'Player name', { flex: 1 })}
            {inline && (
              <Text
                style={[
                  s.tableText,
                  s.tableHeading,
                  { width: wheelWidth, textAlign: 'center' }
                ]}
              >
                Rating
              </Text>
            )}
          </View>
          <ScrollView
            ref={scroll}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            onScrollBeginDrag={search.handleScrollBeginDrag}
            style={{ flex: 1 }}
          >
            {shown.map(player => {
              const mine = player.observations.find(
                o => o.assessorId === userId
              )
              const cell = queue.get(player.userId, station.id)
              const observed = mine?.scores[station.id]?.value ?? null
              const value = cell != null ? cell.value : observed
              const noteCell =
                note == null ? undefined : queue.get(player.userId, note.id)
              const phases = [cell?.phase, noteCell?.phase]
              const saveState = phases.includes('saving')
                ? 'saving'
                : phases.includes('saved')
                  ? 'saved'
                  : undefined
              return (
                <View
                  key={player.userId}
                  onLayout={e => {
                    if (resume.current === player.userId) {
                      resume.current = null
                      scroll.current?.scrollTo({
                        y: e.nativeEvent.layout.y,
                        animated: false
                      })
                    }
                  }}
                  style={{
                    borderBottomWidth: 1,
                    borderColor: theme.glassBorderColor
                  }}
                >
                  <View
                    style={[
                      s.tableRow,
                      {
                        minHeight: 55,
                        borderBottomWidth: 0,
                        flexDirection: inline ? 'row' : 'column',
                        alignItems: inline ? 'center' : 'stretch'
                      }
                    ]}
                  >
                    <View
                      style={{
                        flex: inline ? 1 : undefined,
                        minHeight: 44,
                        flexDirection: 'row',
                        alignItems: 'center'
                      }}
                    >
                      <Text style={[s.text, { width: theme.rem(3.5) }]}>
                        {player.number ?? '—'}
                      </Text>
                      <Text style={[s.text, { flex: 1 }]}>{player.name}</Text>
                      {note != null && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            'Edit ' + note.name + ' for ' + player.name
                          }
                          style={{ padding: 9 }}
                          onPress={() => {
                            const value =
                              noteCell == null
                                ? (mine?.note ?? '')
                                : String(noteCell.value ?? '')
                            setNote({
                              playerId: player.userId,
                              ratingId: note.id,
                              definition: entryDefinition(note),
                              initialValue: value,
                              value,
                              version: mine?.versions[note.id] ?? 0
                            })
                          }}
                        >
                          <ButtonIcon
                            name="edit"
                            size={1}
                            color={theme.primaryTextColor}
                          />
                        </Pressable>
                      )}
                      <SaveStatus key={saveState ?? 'idle'} phase={saveState} />
                    </View>
                    <View style={{ alignItems: 'center' }}>
                      <AssessmentWheel
                        key={station.id}
                        rating={station}
                        value={typeof value === 'number' ? value : null}
                        label={station.name + ' for ' + player.name}
                        onCommit={v => {
                          queue.change(
                            player.userId,
                            station.id,
                            v,
                            mine?.versions[station.id] ?? 0,
                            entryDefinition(station)
                          )
                        }}
                      />
                    </View>
                  </View>
                  {failure(cell)}
                  {failure(noteCell)}
                </View>
              )
            })}
            {shown.length === 0 && (
              <Text style={s.hint}>No matching players.</Text>
            )}
            {search.clearance}
          </ScrollView>
          {search.dock}
        </>
      )}
      {noteDraft != null && note != null && (
        <PickerDialog
          onClose={() => {
            setNote(null)
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}
          >
            <Text style={[s.text, s.tableHeading]}>{note.name}</Text>
            <Button compact kind="text" label="Done" onPress={doneNote} />
          </View>
          <Text style={s.text}>
            {activePlayer?.number == null
              ? ''
              : '#' + activePlayer.number + ' · '}
            {activePlayer?.name}
          </Text>
          <Text style={s.hint}>{note.description}</Text>
          <TextInput
            multiline
            numberOfLines={2}
            autoFocus
            submitBehavior="newline"
            returnKeyType="default"
            inputAccessoryViewID={
              Platform.OS === 'ios' ? 'assessment-note-keys' : undefined
            }
            accessibilityLabel={note.name + ' note'}
            testID="assessment-note"
            style={[
              s.text,
              {
                minHeight: 72,
                textAlignVertical: 'top',
                borderBottomWidth: 1,
                borderColor: theme.glassBorderColor
              }
            ]}
            value={noteDraft.value}
            onChangeText={value => {
              setNote({ ...noteDraft, value })
            }}
          />
          {Platform.OS === 'ios' && (
            <InputAccessoryView nativeID="assessment-note-keys">
              <View
                style={{
                  alignItems: 'flex-end',
                  backgroundColor: theme.cardBackgroundColor
                }}
              >
                <Button label="Done" compact kind="text" onPress={doneNote} />
              </View>
            </InputAccessoryView>
          )}
        </PickerDialog>
      )}
    </View>
  )
}

/** How long "Saved" shows before it fades. */
const SAVED_MS = 2000
const FADE = { duration: 300, easing: Easing.out(Easing.cubic) }

/**
 * A row's save status in a slot of its own fixed size, so the row never
 * changes height: a spinner while saving, then a check and "Saved" that
 * fades after two seconds. Keyed by the phase, so each save starts afresh.
 */
function SaveStatus({
  phase
}: {
  phase: 'saving' | 'saved' | undefined
}): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const [faded, setFaded] = useState(false)
  const opacity = useSharedValue(1)
  useEffect(() => {
    if (phase !== 'saved') return
    const timer = setTimeout(() => {
      opacity.value = withTiming(0, FADE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(setFaded, true)
      })
    }, SAVED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [phase, opacity])
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      testID="assessment-save-status"
      style={[
        {
          width: theme.rem(3.75),
          height: theme.rem(1.5),
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: theme.rem(0.25)
        },
        fading
      ]}
    >
      {phase === 'saving' && (
        <ActivityIndicator
          size="small"
          accessibilityLabel="Saving"
          color={theme.secondaryTextColor}
        />
      )}
      {phase === 'saved' && !faded && (
        <>
          <ButtonIcon name="check" size={0.8} color={theme.successColor} />
          <Text style={s.tableHint}>Saved</Text>
        </>
      )}
    </Animated.View>
  )
}
