import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  FlatList,
  InputAccessoryView,
  Keyboard,
  type ListRenderItemInfo,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  TextInput,
  View
} from 'react-native'
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import {
  numericRating,
  type RatingDefinition
} from '../../common/assessmentRubric'
import type { AssessmentResults } from '../../common/leagueAssessments'
import { compareIds, compareText } from '../../common/nameOrder'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { DragSheet } from '../components/DragSheet'
import { Expanding } from '../components/Expanding'
import { useFittedText } from '../components/fittedText'
import { useHorizontalWheelWidth } from '../components/HorizontalWheel'
import { PickerDialog } from '../components/PickerDialog'
import { RadioMark } from '../components/RadioMark'
import { SearchField } from '../components/SearchField'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  useHeld,
  useStateMotion
} from '../components/stateMotion'
import { type Theme, useTheme } from '../theme/ThemeContext'
import { useUmpireStyles } from '../umpires/shared'
import { fourDigitsWidth } from './AssessmentTable'
import { AssessmentWheel } from './AssessmentWheel'
import {
  type EntryCell,
  type EntryQueue,
  entryQueue,
  type EntryValue
} from './entryQueue'
import { useLeagueSearchField } from './useLeagueSearchField'

type Player = AssessmentResults['players'][number]
const playerKey = (player: Player): string => player.userId

/** The number column: four digits, or "#" and its sort arrow, on one line. */
const numberWidth = (theme: Theme): number => fourDigitsWidth(theme.rem(1))

/** What the list shows: it trails the controls by one fade. */
interface Listed {
  order: { column: string; descending: boolean }
  stationId: string | undefined
  query: string
}
const sameListed = (a: Listed, b: Listed): boolean =>
  a.order === b.order && a.stationId === b.stationId && a.query === b.query

export function AssessmentEntry({
  data,
  userId,
  onWrite,
  queueOwner = onWrite
}: {
  data: AssessmentResults
  userId: string
  queueOwner?: object
  onWrite: (cell: EntryCell) => Promise<{ version: number }>
}): React.ReactElement {
  const { assessment, players } = data
  const s = useUmpireStyles()
  const theme = useTheme()
  const stations = assessment.rubric.filter(numericRating)
  const note = assessment.rubric.find(r => r.type === 'text')
  const motion = useStateMotion()
  const [stationId, setStation] = useState(
    assessment.lastRatingId ?? stations[0]?.id
  )
  /** The station the controls have chosen; the list may still show another. */
  const chosenStation = stations.find(r => r.id === stationId) ?? stations[0]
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
  /**
   * A sort, a station or a search fades the mounted list out, swaps what it
   * lists while it is unseen, in place, and fades it back in: one view
   * animates, whatever the number of players, and the list keeps its place.
   * A change that lands mid-fade is taken up when that fade ends.
   */
  const live = useMemo<Listed>(
    () => ({ order, stationId, query }),
    [order, stationId, query]
  )
  const [listed, setListed] = useState(live)
  const latest = useRef(live)
  latest.current = live
  /**
   * Whether the list is fading out or back in. A change made meanwhile
   * waits for that fade to end, so one fade never cuts into another.
   */
  const fading = useRef(false)
  /** Bumped when a fade ends, to take up a change made during it. */
  const [settled, settle] = useReducer((n: number) => n + 1, 0)
  const listOpacity = useSharedValue(1)
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const fadeFrame = useRef(0)
  useEffect(
    () => () => {
      clearTimeout(fadeTimer.current)
      cancelAnimationFrame(fadeFrame.current)
    },
    []
  )
  /** Set when the rows swapped under the faded list, to fade it back in. */
  const swapped = useRef(false)
  const stale = !sameListed(live, listed)
  useEffect(() => {
    if (!stale || fading.current) return
    fading.current = true
    const exitMs = motion.reducedMotion ? REDUCED_MS : EXIT_MS
    const fade = (to: number, duration: number): number =>
      withTiming(to, {
        duration,
        easing: easeOutCubic,
        // Reduce Motion is this fade's own short time, never a snap.
        reduceMotion: ReduceMotion.Never
      })
    // The opacity eases on the UI thread from the next frame; the rows swap
    // once it is out, and never while any of them still shows.
    fadeFrame.current = requestAnimationFrame(() => {
      listOpacity.value = fade(0, exitMs)
      fadeTimer.current = setTimeout(() => {
        cancelAnimation(listOpacity)
        listOpacity.value = 0
        swapped.current = true
        setListed({ ...latest.current })
      }, exitMs + 20)
    })
  }, [stale, settled, listOpacity, motion.reducedMotion])
  useEffect(() => {
    if (!swapped.current) return
    swapped.current = false
    const enterMs = motion.reducedMotion ? REDUCED_MS : ENTER_MS
    // On the frame after the new rows commit: a slow render of them does
    // not use up the fade before they are drawn.
    let begun = false
    const frame = requestAnimationFrame(() => {
      begun = true
      listOpacity.value = withTiming(1, {
        duration: enterMs,
        easing: easeOutCubic,
        reduceMotion: ReduceMotion.Never
      })
      fadeTimer.current = setTimeout(() => {
        fading.current = false
        settle()
      }, enterMs)
    })
    return () => {
      cancelAnimationFrame(frame)
      // Not begun: the next run of this effect fades it in instead.
      if (!begun) swapped.current = true
    }
  }, [listed, listOpacity, motion.reducedMotion])
  const listFade = useAnimatedStyle(() => ({ opacity: listOpacity.value }))
  const station = stations.find(r => r.id === listed.stationId) ?? stations[0]
  const [choosing, setChoosing] = useState(false)
  const wheelWidth = useHorizontalWheelWidth()
  const [noteDraft, setNote] = useState<{
    playerId: string
    initialValue: string
    value: string
    ratingId: string
    version: number
  } | null>(null)
  /** Counts the queue's changes, so the list redraws its rows on each. */
  const [changes, notify] = useReducer((i: number) => i + 1, 0)
  const queue = useMemo(
    () =>
      entryQueue(onWrite, {
        owner: queueOwner,
        assessmentId: assessment.id,
        userId
      }),
    [onWrite, queueOwner, assessment.id, userId]
  )
  useEffect(() => {
    const unsubscribe = queue.subscribe(notify)
    return () => {
      unsubscribe()
      queue.flushAll().catch(() => undefined)
    }
  }, [queue])
  const list = useRef<FlatList<Player>>(null)
  /** The player last rated, scrolled to once the list can find their row. */
  const resume = useRef(assessment.lastPlayerId)
  const missed = useRef(false)
  const shown = useMemo(() => {
    const { order, query } = listed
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
          ? compareText(a.name, b.name)
          : (a.number ?? 0) - (b.number ?? 0)
      return cmp === 0
        ? compareIds(a.userId, b.userId)
        : order.descending
          ? -cmp
          : cmp
    })
  }, [listed, players])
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
        (label === '#' ? 'Player number' : label) +
        (listed.order.column === column
          ? listed.order.descending
            ? ' descending'
            : ' ascending'
          : '')
      }
    >
      <Text numberOfLines={1} style={[s.tableText, s.tableHeading]}>
        {label}
        {listed.order.column === column
          ? listed.order.descending
            ? ' ↓'
            : ' ↑'
          : ''}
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
        noteDraft.version
      )
    Keyboard.dismiss()
    setNote(null)
  }
  // Kept drawn while its dialog scales away after Done or a tap outside.
  const shownNote = useHeld(noteDraft)
  const activePlayer = players.find(p => p.userId === shownNote?.playerId)
  // What a row does, kept between renders so a row redraws only when what
  // it shows changes.
  const actions = useMemo<EntryActions>(
    () => ({
      change: (playerId, ratingId, value, version) => {
        queue.change(playerId, ratingId, value, version)
      },
      retry: (playerId, ratingId) => {
        queue.retry(playerId, ratingId)
      },
      acceptSaved: (playerId, ratingId) => {
        queue.acceptSaved(playerId, ratingId)
      },
      editNote: (playerId, ratingId, value, version) => {
        setNote({ playerId, ratingId, initialValue: value, value, version })
      }
    }),
    [queue]
  )
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Player>): React.ReactElement | null =>
      station == null ? null : (
        <EntryRow
          {...entryRowProps(item, station, note, userId, queue)}
          actions={actions}
        />
      ),
    [station, note, userId, queue, actions]
  )
  const resumeList = (): void => {
    const id = resume.current
    if (id == null) return
    const index = shown.findIndex(p => p.userId === id)
    if (index < 0) return
    missed.current = false
    list.current?.scrollToIndex({ index, animated: false })
    // A row not yet measured: the list jumps near it, and tries again once
    // the rows there have laid out.
    if (!missed.current) resume.current = null
  }
  return (
    <View style={{ flex: 1, gap: theme.rem(0.4) }}>
      <View style={s.row}>
        <Text style={[s.text, s.tableHeading]}>{assessment.name}</Text>
      </View>
      {station == null || chosenStation == null ? (
        <Text style={s.hint}>No numeric ratings are defined.</Text>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            testID="assessment-station-card"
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
                            stations.indexOf(chosenStation) +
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
            {/* The station the rows show, cross-fading as they change. */}
            <Expanding open resize>
              <StateCrossFade id={station.id}>
                <Text style={[s.text, s.tableHeading]}>{station.name} ▾</Text>
                <Text style={s.hint}>{station.description}</Text>
              </StateCrossFade>
            </Expanding>
          </Pressable>
          {choosing && (
            <DragSheet
              title="Ratings"
              closeLabel="Close ratings"
              testID="assessment-station-sheet"
              onDismissed={() => {
                setChoosing(false)
              }}
            >
              {dismiss =>
                stations.map(r => (
                  <Pressable
                    key={r.id}
                    accessibilityRole="button"
                    accessibilityLabel={r.name}
                    accessibilityState={{
                      selected: r.id === chosenStation.id
                    }}
                    aria-selected={r.id === chosenStation.id}
                    onPress={() => {
                      // The list starts fading out under the leaving sheet;
                      // its rows swap once they are unseen.
                      setStation(r.id)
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
                    <RadioMark on={r.id === chosenStation.id} />
                  </Pressable>
                ))
              }
            </DragSheet>
          )}
          {search.inline}
          {/* The heading and the list fade as one view, never per row. */}
          <Animated.View
            testID="assessment-entry-list-fade"
            style={[{ flex: 1 }, listFade]}
          >
            <View style={[s.tableRow, { paddingVertical: 8 }]}>
              {heading('number', '#', {
                width: numberWidth(theme)
              })}
              {heading('name', 'Player name', { flex: 1 })}
              <Text
                style={[
                  s.tableText,
                  s.tableHeading,
                  { width: wheelWidth, textAlign: 'center' }
                ]}
              >
                Rating
              </Text>
            </View>
            <FlatList
              ref={list}
              data={shown}
              keyExtractor={playerKey}
              renderItem={renderItem}
              extraData={changes}
              // Each row holds a wheel: mount about a screen of them, and keep
              // two screens either side, as the pool search list does. A resume
              // to a row past them jumps by the rows' average height and tries
              // again once the rows there have laid out (`resumeList`).
              initialNumToRender={8}
              maxToRenderPerBatch={5}
              windowSize={5}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              onScrollBeginDrag={search.handleScrollBeginDrag}
              onContentSizeChange={resumeList}
              onScrollToIndexFailed={info => {
                missed.current = true
                list.current?.scrollToOffset({
                  offset: info.averageItemLength * info.index,
                  animated: false
                })
              }}
              ListEmptyComponent={
                <Text style={s.hint}>No matching players.</Text>
              }
              ListFooterComponent={search.clearance ?? undefined}
              style={{ flex: 1 }}
              testID="assessment-entry-list"
            />
          </Animated.View>
          {search.dock}
        </>
      )}
      {shownNote != null && note != null && (
        <PickerDialog
          visible={noteDraft != null}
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
            value={shownNote.value}
            onChangeText={value => {
              if (noteDraft != null) setNote({ ...noteDraft, value })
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

/** What a row asks of the page; the same functions on every render. */
interface EntryActions {
  change: (
    playerId: string,
    ratingId: string,
    value: number | null,
    version: number
  ) => void
  retry: (playerId: string, ratingId: string) => void
  acceptSaved: (playerId: string, ratingId: string) => void
  editNote: (
    playerId: string,
    ratingId: string,
    value: string,
    version: number
  ) => void
}

/** A failed save, as its row shows it; null while the cell is not failing. */
interface Failure {
  error: string | null
  serverValue: EntryValue | undefined
}
const failureOf = (cell: EntryCell | undefined): Failure =>
  cell?.phase === 'error'
    ? { error: cell.error ?? '', serverValue: cell.serverValue }
    : { error: null, serverValue: undefined }

type EntryRowProps = ReturnType<typeof entryRowProps> & {
  actions: EntryActions
}

/**
 * What a player's row shows, all of it plain values (the queue changes its
 * cells in place), so the memoized row redraws only when one of them does.
 */
function entryRowProps(
  player: Player,
  rating: RatingDefinition,
  note: RatingDefinition | undefined,
  userId: string,
  queue: EntryQueue
): {
  playerId: string
  number: number | null
  name: string
  rating: RatingDefinition
  value: number | null
  version: number
  noteId: string | null
  noteName: string
  noteValue: string
  noteVersion: number
  saveState: 'saving' | 'saved' | undefined
  ratingError: string | null
  ratingServerValue: EntryValue | undefined
  noteError: string | null
  noteServerValue: EntryValue | undefined
} {
  const mine = player.observations.find(o => o.assessorId === userId)
  const cell = queue.get(player.userId, rating.id)
  const observed = mine?.scores[rating.id]?.value ?? null
  const value = cell != null ? cell.value : observed
  const noteCell = note == null ? undefined : queue.get(player.userId, note.id)
  const phases = [cell?.phase, noteCell?.phase]
  const ratingFailure = failureOf(cell)
  const noteFailure = failureOf(noteCell)
  return {
    playerId: player.userId,
    number: player.number,
    name: player.name,
    rating,
    value: typeof value === 'number' ? value : null,
    version: mine?.versions[rating.id] ?? 0,
    noteId: note?.id ?? null,
    noteName: note?.name ?? '',
    noteValue:
      noteCell == null ? (mine?.note ?? '') : String(noteCell.value ?? ''),
    noteVersion: note == null ? 0 : (mine?.versions[note.id] ?? 0),
    saveState: phases.includes('saving')
      ? 'saving'
      : phases.includes('saved')
        ? 'saved'
        : undefined,
    ratingError: ratingFailure.error,
    ratingServerValue: ratingFailure.serverValue,
    noteError: noteFailure.error,
    noteServerValue: noteFailure.serverValue
  }
}

/**
 * One player: their number and name, note, save status and rating wheel. The
 * wheel sits at the row's right: the name takes what is left and ends in an
 * ellipsis when it does not fit.
 */
const EntryRow = memo(function EntryRow(
  props: EntryRowProps
): React.ReactElement {
  const { playerId, rating, noteId, actions } = props
  const s = useUmpireStyles()
  const theme = useTheme()
  // A long name shrinks to 80% first, on the web as on a phone, then ends
  // in an ellipsis.
  const fitted = useFittedText(0.8, props.name)
  return (
    <View
      style={{
        borderBottomWidth: 1,
        borderColor: theme.glassBorderColor
      }}
    >
      <View
        style={[
          s.tableRow,
          { minHeight: 55, borderBottomWidth: 0, alignItems: 'center' }
        ]}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center'
          }}
        >
          <NumberStatus
            key={rating.id}
            number={props.number}
            phase={props.saveState}
          />
          <View
            ref={fitted.box}
            onLayout={fitted.handleLayout}
            // The name no wider than its words, which the web's fit measures.
            style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}
          >
            <Text
              ref={fitted.text}
              numberOfLines={1}
              ellipsizeMode="tail"
              {...fitted.textProps}
              style={[
                s.text,
                fitted.scale < 1 && {
                  fontSize: s.text.fontSize * fitted.scale
                }
              ]}
            >
              {props.name}
            </Text>
          </View>
          {noteId != null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                'Edit ' + props.noteName + ' for ' + props.name
              }
              style={{ padding: 9 }}
              onPress={() => {
                actions.editNote(
                  playerId,
                  noteId,
                  props.noteValue,
                  props.noteVersion
                )
              }}
            >
              <ButtonIcon name="edit" size={1} color={theme.primaryTextColor} />
            </Pressable>
          )}
        </View>
        <View style={{ alignItems: 'center' }}>
          <AssessmentWheel
            key={rating.id}
            rating={rating}
            value={props.value}
            label={rating.name + ' for ' + props.name}
            onCommit={v => {
              actions.change(playerId, rating.id, v, props.version)
            }}
          />
        </View>
      </View>
      <SaveFailure
        playerId={playerId}
        ratingId={rating.id}
        error={props.ratingError}
        serverValue={props.ratingServerValue}
        actions={actions}
      />
      {noteId != null && (
        <SaveFailure
          playerId={playerId}
          ratingId={noteId}
          error={props.noteError}
          serverValue={props.noteServerValue}
          actions={actions}
        />
      )}
    </View>
  )
})

/** A failed save under its row, with a retry, or a choice on a conflict. */
function SaveFailure({
  playerId,
  ratingId,
  error,
  serverValue,
  actions
}: Failure & {
  playerId: string
  ratingId: string
  actions: EntryActions
}): React.ReactElement | null {
  const s = useUmpireStyles()
  // Mounted from a row's first failure on, so a row that never fails holds
  // no animation.
  const failed = useRef(false)
  if (error != null) failed.current = true
  if (!failed.current) return null
  // Grows under its row, and the rows below move with it; a retry or the
  // saved value collapses it the same way.
  return (
    <Expanding
      open={error != null}
      appear
      gentle
      testID="assessment-save-failure"
    >
      <Text style={s.error}>{error}</Text>
      {serverValue !== undefined && (
        <Text style={s.hint}>Current saved value · {serverValue ?? 'N/A'}</Text>
      )}
      <Button
        compact
        kind="text"
        label={serverValue === undefined ? 'Retry save' : 'Apply my edit'}
        onPress={() => {
          actions.retry(playerId, ratingId)
        }}
      />
      {serverValue !== undefined && (
        <Button
          compact
          kind="text"
          label="Use saved value"
          onPress={() => {
            actions.acceptSaved(playerId, ratingId)
          }}
        />
      )}
    </Expanding>
  )
}

/** How long "Saved" shows before it fades. */
const SAVED_MS = 2000
/** Only opacity moves, so it runs under Reduce Motion too, never a jump. */
const FADE = {
  duration: 300,
  easing: easeOutCubic,
  reduceMotion: ReduceMotion.Never
}

/**
 * The number column, which also shows the row's save: a spinner while
 * saving, then a green check that fades, and the player's number fading
 * back in its place. The column keeps its size, so the row never moves.
 * The fading mark is drawn only while it shows, keyed by the phase, so each
 * save starts afresh. A save that had ended before the row was drawn (it
 * scrolled away and came back, or its station did: key it by the station)
 * is not news: the number shows. At rest the number is a plain text, so no
 * settled row stays in Reanimated's registry and slows every later commit.
 */
function NumberStatus({
  number,
  phase
}: {
  number: number | null | undefined
  phase: 'saving' | 'saved' | undefined
}): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const [faded, setFaded] = useState(phase === 'saved')
  // Each change of phase shows its mark again.
  const [shownPhase, setShownPhase] = useState(phase)
  if (shownPhase !== phase) {
    setShownPhase(phase)
    setFaded(false)
  }
  const marked = phase != null && !faded
  const numberShown = useSharedValue(marked ? 0 : 1)
  /** Whether the number shows and holds still, its fade back over. */
  const [resting, setResting] = useState(!marked)
  if (resting && marked) setResting(false)
  useEffect(() => {
    if (resting) return
    numberShown.value = withTiming(marked ? 0 : 1, FADE, finished => {
      'worklet'
      if (finished === true && !marked) scheduleOnRN(setResting, true)
    })
  }, [marked, resting, numberShown])
  const numberFade = useAnimatedStyle(() => ({ opacity: numberShown.value }))
  // A mark taken away before it faded (a save that ended or failed) stays
  // drawn while it fades out, under the next mark or the number fading in,
  // rather than going in one frame.
  const mark = marked ? phase : undefined
  const [lastMark, setLastMark] = useState(mark)
  const [leavingMark, setLeavingMark] = useState<typeof mark>(undefined)
  if (lastMark !== mark) {
    setLastMark(mark)
    setLeavingMark(faded ? undefined : lastMark)
  }
  useEffect(() => {
    if (leavingMark == null) return
    const timer = setTimeout(() => {
      setLeavingMark(undefined)
    }, EXIT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [leavingMark])
  const drawnMarks = [leavingMark, mark].filter(drawn => drawn != null)
  return (
    <View
      accessibilityLiveRegion="polite"
      testID="assessment-save-status"
      style={{
        width: numberWidth(theme),
        minHeight: theme.rem(1.5),
        justifyContent: 'center'
      }}
    >
      {resting ? (
        <Text numberOfLines={1} style={s.text}>
          {number ?? '—'}
        </Text>
      ) : (
        <Animated.Text numberOfLines={1} style={[s.text, numberFade]}>
          {number ?? '—'}
        </Animated.Text>
      )}
      {drawnMarks.map(drawn => (
        <View
          key={drawn}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            right: 0
          }}
        >
          <SaveMark phase={drawn} leaving={drawn !== mark} onFaded={setFaded} />
        </View>
      ))}
    </View>
  )
}

function SaveMark({
  phase,
  leaving,
  onFaded
}: {
  phase: 'saving' | 'saved'
  /** Taken away before it faded: it fades out now. */
  leaving: boolean
  /** Called with true once "Saved" has faded out. */
  onFaded: (faded: boolean) => void
}): React.ReactElement {
  const theme = useTheme()
  const motion = useStateMotion()
  // Each mark fades in where the number faded out, never in one frame.
  const opacity = useSharedValue(0)
  // One that comes back while it leaves fades in again from where it is.
  useEffect(() => {
    const ms = leaving ? EXIT_MS : ENTER_MS
    opacity.value = withTiming(leaving ? 0 : 1, {
      duration: motion.reducedMotion ? REDUCED_MS : ms,
      easing: easeOutCubic,
      reduceMotion: ReduceMotion.Never
    })
  }, [leaving, opacity, motion.reducedMotion])
  useEffect(() => {
    if (phase !== 'saved' || leaving) return
    const timer = setTimeout(() => {
      opacity.value = withTiming(0, FADE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(onFaded, true)
      })
    }, SAVED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [phase, leaving, opacity, onFaded])
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      style={[
        {
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'flex-start'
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
      {phase === 'saved' && (
        <View accessible accessibilityLabel="Saved">
          <ButtonIcon name="check" size={1} color={theme.successColor} />
        </View>
      )}
    </Animated.View>
  )
}
