import React, { useEffect, useState } from 'react'
import { ScrollView, Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { AssessmentSummary } from '../../common/leagueAssessments'
import type { DraftBoard, ImportPreview } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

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
  const toggle = (list: string[], id: string): string[] =>
    list.includes(id) ? list.filter(item => item !== id) : [...list, id]
  return (
    <ScrollView contentContainerStyle={{ gap: 10 }}>
      <UmpireHeading>
        {review == null ? 'Add from assessments' : 'Review imported players'}
      </UmpireHeading>
      {error !== '' && <Text style={s.error}>{error}</Text>}
      {review == null ? (
        <>
          <ListCard>
            {sources.map(a => (
              <ListRow
                key={a.id}
                title={a.name}
                subtitle={
                  new Date(a.createdAt).toLocaleDateString() +
                  ' · ' +
                  a.playerCount +
                  ' players · ' +
                  a.state
                }
                disabled={busy}
                selected={days.includes(a.id)}
                badgeLabel={days.includes(a.id) ? 'Selected' : undefined}
                onPress={() => {
                  setDays(list => toggle(list, a.id))
                }}
              />
            ))}
          </ListCard>
          {sources.length === 0 && (
            <Text style={s.hint}>
              No open, completed or closed assessments.
            </Text>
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
              <ListRow
                key={p.userId}
                title={p.name}
                subtitle={p.sources
                  .map(
                    source =>
                      (review.sources.find(d => d.id === source.id)?.name ??
                        '') +
                      (source.number == null ? '' : ' #' + source.number)
                  )
                  .join(' · ')}
                disabled={busy}
                selected={players.includes(p.userId)}
                badgeLabel={players.includes(p.userId) ? 'Selected' : undefined}
                detail={p.inPool ? 'Already in draft pool' : undefined}
                onPress={() => {
                  setPlayers(list => toggle(list, p.userId))
                }}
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
