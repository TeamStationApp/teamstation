import React, { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'

import type { DraftPlayerRatings } from '../../common/draftRatings'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button } from '../components/Button'
import { PickerDialog } from '../components/PickerDialog'
import { SearchField } from '../components/SearchField'
import { UmpireCell, UmpireHeading, useUmpireStyles } from '../umpires/shared'

const contributors = (count = 0): string =>
  count + ' ' + (count === 1 ? 'contributor' : 'contributors')

/** Pick confirmation binds the player and version that the person actually selected. */
export function DraftPool({
  board,
  onSelect,
  onRemove
}: {
  board: DraftBoard
  onRemove?: (player: DraftPlayerRatings) => void
  onSelect?: (player: DraftPlayerRatings) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const [query, setQuery] = useState('')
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
  const rows = board.players.filter(
    p =>
      (!available || !picked.has(p.userId)) &&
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
  return (
    <View style={{ gap: 6 }}>
      <SearchField
        testID="draft-player-search"
        placeholder="Find a player"
        value={query}
        onChangeText={setQuery}
      />
      {picked.size > 0 && (
        <Button
          kind="text"
          compact
          label={available ? 'Show picked players' : 'Show available only'}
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
                  {picked.get(p.userId) ??
                    (Object.values(p.combined).every(c => c.value == null)
                      ? 'Unrated'
                      : p.sources
                          .map(a =>
                            a.number == null ? a.assessmentName : '#' + a.number
                          )
                          .join(' · '))}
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
          onClose={() => {
            setDetail(null)
          }}
        >
          <UmpireHeading>{selected.name}</UmpireHeading>
          {selected.sources.length === 0 && (
            <Text style={s.hint}>Manually added · Unrated</Text>
          )}
          {selected.sources.map(a => (
            <Text key={a.assessmentId} style={s.hint}>
              {a.assessmentName}
              {a.number == null ? '' : ' · #' + a.number}
            </Text>
          ))}
          {board.metrics.map(m => (
            <Text key={m.id} style={s.text}>
              {m.name} ·{' '}
              {selected.combined[m.id]?.value == null
                ? 'N/A'
                : Number(selected.combined[m.id].value!.toFixed(3))}{' '}
              · {contributors(selected.combined[m.id]?.contributors)}
            </Text>
          ))}
          {selected.notes.map(n => (
            <View key={JSON.stringify([n.assessmentId, n.assessorId])}>
              <Text style={[s.text, s.tableHeading]}>
                {n.author} ·{' '}
                {
                  selected.sources.find(a => a.assessmentId === n.assessmentId)
                    ?.assessmentName
                }
                {n.included ? '' : ' · Excluded from combined ratings'}
              </Text>
              <Text style={s.text}>{n.text}</Text>
            </View>
          ))}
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
          {onSelect != null && !picked.has(selected.userId) && (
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
