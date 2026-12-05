import React, { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'

import type { DraftPlayerRatings } from '../../common/draftRatings'
import { assessmentReadingText } from '../../common/leagueAssessments'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { PickerDialog } from '../components/PickerDialog'
import { UmpireCell, UmpireHeading, useUmpireStyles } from '../umpires/shared'

const contributors = (count = 0): string =>
  count + ' ' + (count === 1 ? 'contributor' : 'contributors')

const unrated = (player: DraftPlayerRatings): boolean =>
  Object.values(player.combined).every(cell => cell.value == null)

export function DraftSourceSummary({
  board
}: {
  board: DraftBoard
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
      <Text style={[s.text, s.tableHeading]}>Player sources</Text>
      <ListCard>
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
  const [available, setAvailable] = useState(true)
  const [sort, setSort] = useState({ id: 'name', descending: false })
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
  const rows = board.players.filter(
    p =>
      (!available ||
        (!picked.has(p.userId) &&
          (board.state === 'setup' || !unavailable.has(p.userId)))) &&
      (p.name.toLowerCase().includes(query.trim().toLowerCase()) ||
        p.sources.some(
          a => a.number != null && String(a.number).includes(query.trim())
        ))
  )
  const numeric = sort.id !== 'name'
  rows.sort((a, b) => {
    const av = a.combined[sort.id]?.value
    const bv = b.combined[sort.id]?.value
    if (numeric && (av == null || bv == null) && av !== bv)
      return av == null ? 1 : -1
    const diff = numeric ? (av ?? 0) - (bv ?? 0) : a.name.localeCompare(b.name)
    return diff === 0
      ? a.userId.localeCompare(b.userId)
      : sort.descending
        ? -diff
        : diff
  })
  const head = (id: string, label: string): React.ReactElement => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'Sort by ' + label}
      onPress={() => {
        setSort(old => ({
          id,
          descending: old.id === id ? !old.descending : id !== 'name'
        }))
      }}
    >
      <Text style={[s.tableText, s.tableHeading]}>
        {label}
        {sort.id === id ? (sort.descending ? ' ↓' : ' ↑') : ''}
      </Text>
    </Pressable>
  )
  const selected = board.players.find(p => p.userId === detail)
  const fields = board.metrics.flatMap(metric => metric.sources)
  return (
    <View style={{ gap: 6 }}>
      {(picked.size > 0 ||
        (unavailable.size > 0 && board.state !== 'setup')) && (
        <Button
          kind="text"
          compact
          label={
            available
              ? unavailable.size > 0
                ? 'Show all players'
                : 'Show picked players'
              : 'Show available only'
          }
          onPress={() => {
            setAvailable(v => !v)
          }}
        />
      )}
      <ScrollView horizontal keyboardShouldPersistTaps="handled">
        <View>
          <View style={s.tableRow}>
            <UmpireCell compact gray divided width={175}>
              {head('name', 'Player')}
            </UmpireCell>
            {board.metrics.map(m => (
              <UmpireCell key={m.id} compact gray divided width={120}>
                {head(m.id, m.name)}
              </UmpireCell>
            ))}
          </View>
          {rows.map(p => (
            <Pressable
              key={p.userId}
              accessibilityRole="button"
              accessibilityLabel={'Player details for ' + p.name}
              onPress={() => {
                setDetail(p.userId)
              }}
              style={s.tableRow}
            >
              <UmpireCell compact divided width={175}>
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
              </UmpireCell>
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
      {selected != null && (
        <PickerDialog
          scrollable={false}
          onClose={() => {
            setDetail(null)
          }}
        >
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
              onPress={() => {
                onRemove(selected)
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
                  onSelect(selected)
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
        </PickerDialog>
      )}
    </View>
  )
}
