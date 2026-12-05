import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  InputAccessoryView,
  Keyboard,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View
} from 'react-native'

import { numericRating } from '../../common/assessmentRubric'
import type { AssessmentResults } from '../../common/leagueAssessments'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { PickerDialog } from '../components/PickerDialog'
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
  queueOwner = onWrite,
  onBack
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
  const [menu, setMenu] = useState(false)
  const [hover, setHover] = useState(-1)
  const origin = useRef<number | null>(null)
  const [noteDraft, setNote] = useState<{
    playerId: string
    value: string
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
  useEffect(() => {
    const unsubscribe = queue.subscribe(notify)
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
    flex: number
  ): React.ReactElement => (
    <Pressable
      style={{ flex }}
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
  const choose = (id: string): void => {
    setStation(id)
    setMenu(false)
    setHover(-1)
  }
  const doneNote = (): void => {
    if (noteDraft == null || note == null) return
    queue.change(
      noteDraft.playerId,
      note.id,
      noteDraft.value === '' ? null : noteDraft.value,
      noteDraft.version
    )
    Keyboard.dismiss()
    setNote(null)
  }
  const activePlayer = players.find(p => p.userId === noteDraft?.playerId)
  const status = (cell: EntryCell | undefined): React.ReactNode =>
    cell == null ? null : cell.phase === 'error' ? (
      <View>
        <Text style={s.error}>{cell.error}</Text>
        {cell.serverValue !== undefined && (
          <Text style={s.hint}>
            Current saved value · {cell.serverValue ?? 'N/A'}
          </Text>
        )}
        <Button
          compact
          kind="text"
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
    ) : (
      <Text accessibilityLiveRegion="polite" style={s.tableHint}>
        {cell.phase === 'saving' ? 'Saving…' : 'Saved'}
      </Text>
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
          <View
            accessibilityRole="button"
            accessible
            focusable
            accessibilityLabel={'Rating station, ' + station.name}
            accessibilityState={{ expanded: menu }}
            onAccessibilityTap={() => {
              setMenu(v => !v)
            }}
            onStartShouldSetResponder={() => true}
            onResponderGrant={e => {
              origin.current = e.nativeEvent.pageY
              setHover(-1)
            }}
            onResponderMove={e => {
              if (origin.current == null) return
              const delta = e.nativeEvent.pageY - origin.current
              if (delta > 10) {
                setMenu(true)
                setHover(
                  Math.min(
                    stations.length - 1,
                    Math.max(0, Math.floor((delta - 10) / 44))
                  )
                )
              }
            }}
            onResponderRelease={e => {
              const dy =
                e.nativeEvent.pageY - (origin.current ?? e.nativeEvent.pageY)
              origin.current = null
              if (dy > 10) {
                choose(
                  stations[
                    Math.min(
                      stations.length - 1,
                      Math.max(0, Math.floor((dy - 10) / 44))
                    )
                  ].id
                )
              } else setMenu(v => !v)
            }}
            onResponderTerminate={() => {
              origin.current = null
              setHover(-1)
            }}
            {...(Platform.OS === 'web'
              ? {
                  onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
                    const e = event as unknown as {
                      key: string
                      preventDefault: () => void
                    }
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setMenu(v => !v)
                    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      choose(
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
                    } else if (e.key === 'Escape') setMenu(false)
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
          </View>
          {menu && (
            <ScrollView
              testID="assessment-station-options"
              style={{ maxHeight: '40%', flexGrow: 0 }}
              keyboardShouldPersistTaps="handled"
            >
              {stations.map((r, i) => (
                <Pressable
                  key={r.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: r.id === station.id }}
                  onPress={() => {
                    choose(r.id)
                  }}
                  style={{
                    minHeight: 44,
                    justifyContent: 'center',
                    backgroundColor:
                      hover === i ? theme.cardBackgroundColor : undefined
                  }}
                >
                  <Text style={s.text}>{r.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
          {search.inline}
          <View style={[s.tableRow, { paddingVertical: 8 }]}>
            {heading('number', 'Player #', 0.65)}
            {heading('name', 'Player name', 1.7)}
            <Text
              style={[
                s.tableText,
                s.tableHeading,
                { flex: 1.9, textAlign: 'center' }
              ]}
            >
              Rating
            </Text>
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
                      { minHeight: 55, borderBottomWidth: 0 }
                    ]}
                  >
                    <Text style={[s.text, { flex: 0.65 }]}>
                      {player.number ?? '—'}
                    </Text>
                    <View
                      style={{
                        flex: 1.7,
                        flexDirection: 'row',
                        alignItems: 'center'
                      }}
                    >
                      <Text style={[s.text, { flex: 1 }]}>{player.name}</Text>
                      {note != null && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            'Edit ' + note.name + ' for ' + player.name
                          }
                          style={{ padding: 9 }}
                          onPress={() => {
                            setNote({
                              playerId: player.userId,
                              value:
                                noteCell == null
                                  ? (mine?.note ?? '')
                                  : String(noteCell.value ?? ''),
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
                    </View>
                    <View style={{ flex: 1.9 }}>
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
                            mine?.versions[station.id] ?? 0
                          )
                        }}
                      />
                    </View>
                  </View>
                  {status(cell)}
                  {status(noteCell)}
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
