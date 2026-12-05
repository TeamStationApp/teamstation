import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  InputAccessoryView,
  Keyboard,
  type LayoutRectangle,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View
} from 'react-native'

import {
  entryDefinition,
  numericRating,
  validReading
} from '../../common/assessmentRubric'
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
  const [menu, setMenu] = useState(false)
  const [hover, setHover] = useState(-1)
  const drag = useRef<{ startY: number; moved: boolean } | null>(null)
  const viewport = useRef<React.ComponentRef<typeof View>>(null)
  const bounds = useRef<LayoutRectangle | null>(null)
  const stationRows = useRef(new Map<string, LayoutRectangle>())
  const stationScroll = useRef(0)
  const measureMenu = (): void => {
    const node = viewport.current
    node?.measure((_left, _top, width, height, x, y) => {
      if (viewport.current !== node) return
      const page =
        Platform.OS === 'web'
          ? (globalThis as { window?: { scrollX: number; scrollY: number } })
              .window
          : undefined
      bounds.current = {
        x: x + (page?.scrollX ?? 0),
        y: y + (page?.scrollY ?? 0),
        width,
        height
      }
    })
  }
  useEffect(() => {
    if (!menu) {
      bounds.current = null
      stationRows.current.clear()
      stationScroll.current = 0
    }
  }, [menu])
  const stationAt = (pageX: number, pageY: number): number => {
    const frame = bounds.current
    if (
      frame == null ||
      pageX < frame.x ||
      pageX >= frame.x + frame.width ||
      pageY < frame.y ||
      pageY >= frame.y + frame.height
    )
      return -1
    const y = pageY - frame.y + stationScroll.current
    return stations.findIndex(r => {
      const row = stationRows.current.get(r.id)
      return row != null && y >= row.y && y < row.y + row.height
    })
  }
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
  const status = (cell: EntryCell | undefined): React.ReactNode =>
    cell == null ? null : cell.phase === 'error' ? (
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
              drag.current = { startY: e.nativeEvent.pageY, moved: false }
              if (menu) measureMenu()
              setHover(-1)
            }}
            onResponderMove={e => {
              const active = drag.current
              if (active == null) return
              const { pageX, pageY } = e.nativeEvent
              if (pageY - active.startY > 10) active.moved = true
              if (active.moved) {
                setMenu(true)
                setHover(stationAt(pageX, pageY))
              }
            }}
            onResponderRelease={e => {
              const active = drag.current
              drag.current = null
              if (active == null) return
              const { pageX, pageY } = e.nativeEvent
              if (!active.moved && Math.abs(pageY - active.startY) <= 10) {
                setMenu(v => !v)
                return
              }
              const index = stationAt(pageX, pageY)
              if (index >= 0) choose(stations[index].id)
              else {
                setMenu(false)
                setHover(-1)
              }
            }}
            onResponderTerminate={() => {
              drag.current = null
              setMenu(false)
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
            <View
              ref={viewport}
              collapsable={false}
              testID="assessment-station-viewport"
              style={{ maxHeight: '40%', flexShrink: 1 }}
              onLayout={measureMenu}
            >
              <ScrollView
                testID="assessment-station-options"
                style={{ flexGrow: 0 }}
                keyboardShouldPersistTaps="handled"
                scrollEventThrottle={16}
                onScroll={e => {
                  stationScroll.current = e.nativeEvent.contentOffset.y
                }}
              >
                {stations.map((r, i) => (
                  <Pressable
                    key={r.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: r.id === station.id }}
                    onLayout={e => {
                      stationRows.current.set(r.id, e.nativeEvent.layout)
                    }}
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
            </View>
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
                            mine?.versions[station.id] ?? 0,
                            entryDefinition(station)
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
