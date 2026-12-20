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
  Easing,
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
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { DragSheet } from '../components/DragSheet'
import { useHorizontalWheelWidth } from '../components/HorizontalWheel'
import { PickerDialog } from '../components/PickerDialog'
import { RadioMark } from '../components/RadioMark'
import { SearchField } from '../components/SearchField'
import { useHeld } from '../components/stateMotion'
import { useTheme } from '../theme/ThemeContext'
import { useUmpireStyles } from '../umpires/shared'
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

/** The number column: room for two large digits, such as 88, and its sort arrow. */
const NUMBER_WIDTH_REM = 2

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
  /**
   * The wheel always sits at the row's right, beside the player: the name
   * takes what is left and ends in an ellipsis when it does not fit.
   */
  const inline = true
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
        (label === '#' ? 'Player number' : label) +
        (order.column === column
          ? order.descending
            ? ' descending'
            : ' ascending'
          : '')
      }
    >
      <Text numberOfLines={1} style={[s.tableText, s.tableHeading]}>
        {label}
        {order.column === column ? (order.descending ? ' ↓' : ' ↑') : ''}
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
          inline={inline}
          actions={actions}
        />
      ),
    [station, note, userId, queue, inline, actions]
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
            {heading('number', '#', { width: NUMBER_WIDTH_REM * theme.rem(1) })}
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
          />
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
  inline: boolean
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

/** One player: their number and name, note, save status and rating wheel. */
const EntryRow = memo(function EntryRow(
  props: EntryRowProps
): React.ReactElement {
  const { playerId, rating, noteId, inline, actions } = props
  const s = useUmpireStyles()
  const theme = useTheme()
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
            minWidth: 0,
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center'
          }}
        >
          <NumberStatus number={props.number} phase={props.saveState} />
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            style={[s.text, { flex: 1, minWidth: 0 }]}
          >
            {props.name}
          </Text>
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
  if (error == null) return null
  return (
    <View>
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
    </View>
  )
}

/** How long "Saved" shows before it fades. */
const SAVED_MS = 2000
const FADE = { duration: 300, easing: Easing.out(Easing.cubic) }

/**
 * The number column, which also shows the row's save: a spinner while
 * saving, then a green check that fades, and the player's number fading
 * back in its place. The column keeps its size, so the row never moves.
 * The fading mark is drawn only while it shows, keyed by the phase, so each
 * save starts afresh.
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
  const [faded, setFaded] = useState(false)
  // Each change of phase shows its mark again.
  const [shownPhase, setShownPhase] = useState(phase)
  if (shownPhase !== phase) {
    setShownPhase(phase)
    setFaded(false)
  }
  const marked = phase != null && !faded
  const numberShown = useSharedValue(marked ? 0 : 1)
  useEffect(() => {
    numberShown.value = withTiming(marked ? 0 : 1, FADE)
  }, [marked, numberShown])
  const numberFade = useAnimatedStyle(() => ({ opacity: numberShown.value }))
  return (
    <View
      accessibilityLiveRegion="polite"
      testID="assessment-save-status"
      style={{
        width: NUMBER_WIDTH_REM * theme.rem(1),
        minHeight: theme.rem(1.5),
        justifyContent: 'center'
      }}
    >
      <Animated.Text numberOfLines={1} style={[s.text, numberFade]}>
        {number ?? '—'}
      </Animated.Text>
      {marked && phase != null && (
        <View
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            right: 0
          }}
        >
          <SaveMark key={phase} phase={phase} onFaded={setFaded} />
        </View>
      )}
    </View>
  )
}

function SaveMark({
  phase,
  onFaded
}: {
  phase: 'saving' | 'saved'
  /** Called with true once "Saved" has faded out. */
  onFaded: (faded: boolean) => void
}): React.ReactElement {
  const theme = useTheme()
  const opacity = useSharedValue(1)
  useEffect(() => {
    if (phase !== 'saved') return
    const timer = setTimeout(() => {
      opacity.value = withTiming(0, FADE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(onFaded, true)
      })
    }, SAVED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [phase, opacity, onFaded])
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
