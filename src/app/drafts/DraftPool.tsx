import React, { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'

import type { DraftPlayerRatings } from '../../common/draftRatings'
import { assessmentReadingText } from '../../common/leagueAssessments'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { useModalsOpen } from '../components/modalPresence'
import { PickerDialog } from '../components/PickerDialog'
import { SegmentedPill } from '../components/SegmentedPill'
import { useHeld } from '../components/stateMotion'
import { useTheme } from '../theme/ThemeContext'
import { UmpireCell, UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { ageField, DraftSort, sortedPlayers, sortField } from './DraftSort'

const contributors = (count = 0): string =>
  count + ' ' + (count === 1 ? 'contributor' : 'contributors')

const unrated = (player: DraftPlayerRatings): boolean =>
  Object.values(player.combined).every(cell => cell.value == null)

export function DraftSourceSummary({
  board,
  actions,
  leading
}: {
  board: DraftBoard
  /** Rows that add players, drawn first in the sources' card. */
  actions?: React.ReactNode
  /** Rows drawn above everything, such as a started draft's settings. */
  leading?: React.ReactNode
}): React.ReactElement {
  const s = useUmpireStyles()
  const days = new Map<
    string,
    { name: string; state?: string; count: number }
  >()
  for (const player of board.players) {
    const seen = new Set<string>()
    for (const source of player.sources) {
      if (seen.has(source.assessmentId)) continue
      seen.add(source.assessmentId)
      const day = days.get(source.assessmentId) ?? {
        name: source.assessmentName,
        state: source.state,
        count: 0
      }
      day.count++
      days.set(source.assessmentId, day)
    }
  }
  const playerCount = (count: number): string =>
    count + (count === 1 ? ' player' : ' players')
  const manual = board.players.filter(p => p.sources.length === 0).length
  return (
    <View style={{ gap: 6 }}>
      <ListCard>
        {leading}
        {actions}
        {[...days].map(([id, day]) => (
          <ListRow
            key={id}
            title={day.name}
            subtitle={day.state}
            detail={playerCount(day.count)}
          />
        ))}
        <ListRow title="Manual additions" detail={playerCount(manual)} />
      </ListCard>
      <Text style={s.hint}>
        {days.size} {days.size === 1 ? 'assessment' : 'assessments'} ·{' '}
        {board.players.length} distinct{' '}
        {board.players.length === 1 ? 'player' : 'players'} ·{' '}
        {board.players.filter(unrated).length} unrated
      </Text>
    </View>
  )
}

/** Pick confirmation binds the player and version that the person actually selected. */
export function DraftPool({
  board,
  query,
  onSelect,
  onRemove
}: {
  board: DraftBoard
  query: string
  onRemove?: (player: DraftPlayerRatings) => void
  onSelect?: (player: DraftPlayerRatings) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [showAvailable, setAvailable] = useState(true)
  const [savedSort, setSort] = useState([sortField(ageField)])
  const [showAge, setShowAge] = useState(true)
  // Live source edits can remove ratings while this room is open.
  const currentFields = new Set([
    ageField,
    'name',
    ...board.metrics.map(m => m.id)
  ])
  const currentSort = savedSort.filter(field => currentFields.has(field.id))
  const sort = currentSort.length === 0 ? [sortField(ageField)] : currentSort
  const [detail, setDetail] = useState<string | null>(null)
  const picked = new Map(
    board.picks
      .filter(p => p.undoneAt == null)
      .map(p => [
        p.playerId,
        board.teams.find(t => t.teamId === p.teamId)?.name
      ])
  )
  const unavailable = new Set(board.unavailablePlayerIds)
  // The slide shows only once a player is picked or out; without it, as
  // after the only pick is undone, the pool lists who is available.
  const sliding =
    picked.size > 0 || (unavailable.size > 0 && board.state !== 'setup')
  const available = showAvailable || !sliding
  // And it starts at Show available again when it comes back.
  useEffect(() => {
    if (!sliding) setAvailable(true)
  }, [sliding])
  // Available, by default, or the players already picked.
  const rows = board.players.filter(
    p =>
      (available
        ? !picked.has(p.userId) &&
          (board.state === 'setup' || !unavailable.has(p.userId))
        : picked.has(p.userId)) &&
      (p.name.toLowerCase().includes(query.trim().toLowerCase()) ||
        p.sources.some(
          a => a.number != null && String(a.number).includes(query.trim())
        ))
  )
  sortedPlayers(
    rows,
    sort,
    board.players.every(p => p.leagueAge == null)
  )
  const head = (id: string, label: string): React.ReactElement => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'Sort by ' + label}
      onPress={() => {
        const first =
          sort[0].id === id
            ? { ...sort[0], descending: !sort[0].descending }
            : sortField(id)
        setSort([first, ...sort.filter(f => f.id !== id)].slice(0, 3))
      }}
    >
      <Text style={[s.tableText, s.tableHeading]}>
        {label}
        {sort[0].id === id ? (sort[0].descending ? ' ↓' : ' ↑') : ''}
      </Text>
    </Pressable>
  )
  const chosen = board.players.find(p => p.userId === detail)
  // Kept drawn while its dialog scales away after it closes.
  const selected = useHeld(chosen)
  // What a button in the details asked for, once the details have gone:
  // iOS drops a modal presented while another is still being dismissed,
  // and the confirmation would never show.
  const [after, setAfter] = useState<(() => void) | null>(null)
  const modalsOpen = useModalsOpen()
  useEffect(() => {
    if (after == null || modalsOpen > 0 || selected != null) return
    setAfter(null)
    after()
  }, [after, modalsOpen, selected])
  const fields = board.metrics.flatMap(metric => metric.sources)
  return (
    <View style={{ gap: 6 }}>
      <DraftSort
        metrics={board.metrics}
        sort={sort}
        onSort={setSort}
        showAge={showAge}
        onToggleAge={() => {
          setShowAge(v => !v)
        }}
        trailing={
          sliding ? (
            <SegmentedPill
              accessibilityLabel="Players shown"
              fit="content"
              size="button"
              options={[
                { id: 'available', label: 'Show available' },
                { id: 'picked', label: 'Show picked' }
              ]}
              selected={available ? 'available' : 'picked'}
              onSelect={id => {
                setAvailable(id === 'available')
              }}
            />
          ) : undefined
        }
      />
      <ScrollView horizontal keyboardShouldPersistTaps="handled">
        <View>
          <View style={s.tableRow}>
            <UmpireCell compact gray divided width={175}>
              {head('name', 'Player')}
            </UmpireCell>
            {showAge && (
              <UmpireCell compact gray divided width={98}>
                {head(ageField, 'League age')}
              </UmpireCell>
            )}
            {board.metrics.map(m => (
              <UmpireCell key={m.id} compact gray divided width={120}>
                {head(m.id, m.name)}
              </UmpireCell>
            ))}
          </View>
          {rows.map(p => (
            <Pressable
              key={p.userId}
              testID={'draft-pool-row-' + p.userId}
              accessibilityRole="button"
              accessibilityLabel={
                'Player details for ' +
                p.name +
                (showAge
                  ? ', League age ' + (p.leagueAge ?? 'unavailable')
                  : '')
              }
              onPress={() => {
                setDetail(p.userId)
              }}
              style={s.tableRow}
            >
              <UmpireCell compact divided width={175}>
                {/* As far from the rules as the one-value cells' words. */}
                <View style={{ paddingVertical: theme.rem(0.5) }}>
                  <Text style={s.text}>{p.name}</Text>
                  <Text style={s.tableHint}>
                    {picked.has(p.userId)
                      ? 'Picked by ' + picked.get(p.userId)
                      : unavailable.has(p.userId)
                        ? 'Unavailable'
                        : 'Available'}
                    {unrated(p) ? ' · Unrated' : ''}
                  </Text>
                  <Text style={s.tableHint}>
                    {p.sources
                      .map(a =>
                        a.number == null ? a.assessmentName : '#' + a.number
                      )
                      .join(' · ')}
                  </Text>
                </View>
              </UmpireCell>
              {showAge && (
                <UmpireCell compact divided width={98}>
                  <Text testID={'draft-age-' + p.userId} style={s.text}>
                    {p.leagueAge ?? ''}
                  </Text>
                </UmpireCell>
              )}
              {board.metrics.map(m => {
                const v = p.combined[m.id]
                return (
                  <UmpireCell compact divided key={m.id} width={120}>
                    <Text style={s.text}>
                      {v?.value == null
                        ? 'N/A'
                        : String(Number(v.value.toFixed(3)))}
                    </Text>
                    <Text style={s.tableHint}>
                      {contributors(v?.contributors)}
                    </Text>
                  </UmpireCell>
                )
              })}
            </Pressable>
          ))}
        </View>
      </ScrollView>
      {rows.length === 0 && <Text style={s.hint}>No matching players.</Text>}
      {/* Always mounted, closing by `visible`: iOS leaves a modal
          unmounted while up on the screen, invisible over every touch. */}
      <PickerDialog
        visible={chosen != null}
        scrollable={false}
        onClose={() => {
          setDetail(null)
        }}
      >
        {selected != null && (
          <>
            <UmpireHeading>{selected.name}</UmpireHeading>
            <ScrollView
              testID="draft-player-readings"
              style={{ flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
            >
              {selected.sources.length === 0 && (
                <Text style={s.hint}>Manually added · Unrated</Text>
              )}
              {board.metrics.length > 0 && (
                <Text style={[s.text, s.tableHeading]}>Combined ratings</Text>
              )}
              {board.metrics.map(m => (
                <Text key={m.id} style={s.text}>
                  {m.name} ·{' '}
                  {selected.combined[m.id]?.value == null
                    ? 'N/A'
                    : Number(selected.combined[m.id].value!.toFixed(3))}{' '}
                  · {contributors(selected.combined[m.id]?.contributors)}
                </Text>
              ))}
              {selected.sources.map(source => (
                <View
                  key={JSON.stringify([
                    source.assessmentId,
                    source.sourcePlayerId
                  ])}
                  style={{ gap: 4 }}
                >
                  <Text style={[s.text, s.tableHeading]}>
                    {source.assessmentName}
                    {source.number == null ? '' : ' · #' + source.number} ·
                    Original readings
                  </Text>
                  {source.observations.map(o => (
                    <View key={o.assessorId}>
                      <Text style={s.text}>
                        {o.author} ·{' '}
                        {o.included
                          ? 'Included'
                          : 'Excluded from combined ratings'}
                      </Text>
                      {fields
                        .filter(
                          field => field.assessmentId === source.assessmentId
                        )
                        .map(({ rating }) => (
                          <Text key={rating.id} style={s.hint}>
                            {rating.name} ·{' '}
                            {assessmentReadingText(o.scores[rating.id])}
                          </Text>
                        ))}
                    </View>
                  ))}
                </View>
              ))}
              {selected.notes.length > 0 && (
                <Text style={[s.text, s.tableHeading]}>Shared notes</Text>
              )}
              {selected.notes.map(n => (
                <View
                  key={JSON.stringify([
                    n.assessmentId,
                    n.sourcePlayerId,
                    n.assessorId
                  ])}
                >
                  <Text style={[s.text, s.tableHeading]}>
                    {n.author} ·{' '}
                    {
                      selected.sources.find(
                        a => a.assessmentId === n.assessmentId
                      )?.assessmentName
                    }
                    {n.included ? '' : ' · Excluded from combined ratings'}
                  </Text>
                  <Text style={s.text}>{n.text}</Text>
                </View>
              ))}
            </ScrollView>
            {onRemove != null && (
              <Button
                kind="text"
                label="Remove from draft pool"
                textColor={theme.dangerColor}
                onPress={() => {
                  setAfter(() => () => {
                    onRemove(selected)
                  })
                  setDetail(null)
                }}
              />
            )}
            {onSelect != null &&
              !picked.has(selected.userId) &&
              !unavailable.has(selected.userId) && (
                <Button
                  label="Select player"
                  onPress={() => {
                    setAfter(() => () => {
                      onSelect(selected)
                    })
                    setDetail(null)
                  }}
                />
              )}
            <Button
              label="Done"
              kind="text"
              onPress={() => {
                setDetail(null)
              }}
            />
          </>
        )}
      </PickerDialog>
    </View>
  )
}
