import React, { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, Switch, Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { AssessmentSummary } from '../../common/leagueAssessments'
import type { DraftBoard, ImportPreview } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import type { ListRowProps } from '../components/ListRow'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

/**
 * A `ListRow` chosen with the app's switch where its badge would be, on when
 * chosen. Pressing the row or the switch flips it. Memoized on plain props
 * and one `onToggle` shared by every row, so a flip draws that row alone.
 */
const SwitchRow = memo(function SwitchRow({
  id,
  value,
  onToggle,
  switchLabel,
  disabled,
  ...row
}: Pick<ListRowProps, 'title' | 'subtitle' | 'detail'> & {
  id: string
  value: boolean
  onToggle: (id: string, on: boolean) => void
  /** The switch's own label, for a screen reader on the web. */
  switchLabel: string
  disabled: boolean
}): React.ReactElement {
  const theme = useTheme()
  const onValueChange = (on: boolean): void => {
    onToggle(id, on)
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        row.subtitle == null ? row.title : row.title + ', ' + row.subtitle
      }
      aria-selected={value}
      accessibilityState={{ disabled, selected: value }}
      disabled={disabled}
      onPress={() => {
        onValueChange(!value)
      }}
      style={({ pressed }) =>
        pressed && { backgroundColor: theme.highlightRowActiveBackground }
      }
    >
      <ListRow
        {...row}
        end={
          // Takes the switch's own click: on the web it would also reach
          // the row and flip the switch straight back.
          <Pressable accessible={false} focusable={false}>
            <Switch
              accessibilityLabel={switchLabel}
              value={value}
              disabled={disabled}
              onValueChange={onValueChange}
            />
          </Pressable>
        }
      />
    </Pressable>
  )
})

/** `list` with `id` in it when `on`, and out of it when not. */
const choose = (list: string[], id: string, on: boolean): string[] => [
  ...list.filter(item => item !== id),
  ...(on ? [id] : [])
]

export function DraftImports({
  client,
  board,
  onDone,
  onCancel
}: {
  client: TeamStationClient
  board: DraftBoard
  onDone: () => Promise<void>
  onCancel: () => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const [sources, setSources] = useState<AssessmentSummary[]>([])
  const [days, setDays] = useState<string[]>([])
  const [review, setReview] = useState<ImportPreview | null>(null)
  const [players, setPlayers] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fail = (e: unknown): void => {
    setError(e instanceof Error ? e.message : 'Could not complete this import.')
  }
  useEffect(() => {
    let live = true
    client.assessments
      .list(board.leagueId)
      .then(r => {
        if (live) setSources(r.assessments.filter(a => a.state !== 'setup'))
      })
      .catch((e: unknown) => {
        if (live) fail(e)
      })
    return () => {
      live = false
    }
  }, [client, board.leagueId])
  const run = (fn: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    setError('')
    fn()
      .catch(fail)
      .finally(() => {
        setBusy(false)
      })
  }
  const chosenDays = useMemo(() => new Set(days), [days])
  const chosenPlayers = useMemo(() => new Set(players), [players])
  const toggleDay = useCallback((id: string, on: boolean): void => {
    setDays(list => choose(list, id, on))
  }, [])
  const togglePlayer = useCallback((id: string, on: boolean): void => {
    setPlayers(list => choose(list, id, on))
  }, [])
  // Each player's assessments, named once per preview rather than per flip.
  const sourcesOf = useMemo(() => {
    if (review == null) return new Map<string, string>()
    const names = new Map<string, string>(
      review.sources.map(d => [d.id, d.name])
    )
    return new Map<string, string>(
      review.players.map(p => [
        p.userId,
        p.sources
          .map(
            source =>
              (names.get(source.id) ?? '') +
              (source.number == null ? '' : ' #' + source.number)
          )
          .join(' · ')
      ])
    )
  }, [review])
  return (
    <ScrollView contentContainerStyle={{ gap: 10 }}>
      <UmpireHeading>
        {review == null
          ? 'Add players from assessments'
          : 'Review imported players'}
      </UmpireHeading>
      {error !== '' && <Text style={s.error}>{error}</Text>}
      {review == null ? (
        <>
          <ListCard>
            {sources.map(a => (
              <SwitchRow
                key={a.id}
                id={a.id}
                title={a.name}
                subtitle={
                  new Date(a.createdAt).toLocaleDateString() +
                  ' · ' +
                  a.playerCount +
                  ' players · ' +
                  a.state
                }
                disabled={busy}
                switchLabel={'Use ' + a.name}
                value={chosenDays.has(a.id)}
                onToggle={toggleDay}
              />
            ))}
          </ListCard>
          {sources.length === 0 && (
            <Text style={s.hint}>No open or closed assessments.</Text>
          )}
          <Button
            label="Preview players"
            disabled={days.length === 0}
            busy={busy}
            onPress={() => {
              run(async () => {
                const r = await client.drafts.importPreview(
                  board.leagueId,
                  board.id,
                  days
                )
                setReview(r)
                setPlayers(r.players.map(p => p.userId))
              })
            }}
          />
        </>
      ) : (
        <>
          <Text style={s.text}>
            {review.players.length} unique{' '}
            {review.players.length === 1 ? 'player' : 'players'} ·{' '}
            {review.sources.length}{' '}
            {review.sources.length === 1 ? 'assessment' : 'assessments'}
          </Text>
          <ListCard>
            {review.players.map(p => (
              <SwitchRow
                key={p.userId}
                id={p.userId}
                title={p.name}
                subtitle={sourcesOf.get(p.userId)}
                disabled={busy}
                switchLabel={'Import ' + p.name}
                value={chosenPlayers.has(p.userId)}
                detail={p.inPool ? 'Already in draft pool' : undefined}
                onToggle={togglePlayer}
              />
            ))}
          </ListCard>
          <UmpireHeading>Rating columns</UmpireHeading>
          {review.metrics.map(m => (
            <Text style={s.text} key={m.id}>
              {m.name} ·{' '}
              {m.sources
                .map(
                  a =>
                    a.assessmentName +
                    ' (' +
                    (a.rating.formula ??
                      [a.rating.minimum, a.rating.maximum].join('–')) +
                    ')'
                )
                .join(', ')}
            </Text>
          ))}
          <Button
            label={
              'Import ' +
              players.length +
              (players.length === 1 ? ' player' : ' players')
            }
            disabled={players.length === 0}
            busy={busy}
            onPress={() => {
              run(async () => {
                await client.drafts.setup(
                  board.leagueId,
                  board.id,
                  board.version,
                  'import',
                  {
                    assessmentIds: review.sources.map(source => source.id),
                    sourceVersions: Object.fromEntries(
                      review.sources.map(d => [d.id, d.version])
                    ),
                    playerIds: players
                  }
                )
                await onDone()
              })
            }}
          />
          <Button
            label="Change assessments"
            disabled={busy}
            kind="secondary"
            onPress={() => {
              setReview(null)
            }}
          />
        </>
      )}
      <Button
        label="Cancel"
        kind="text"
        disabled={busy && review != null}
        onPress={onCancel}
      />
    </ScrollView>
  )
}
