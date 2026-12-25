import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { AssessmentSummary } from '../../common/leagueAssessments'
import type { DraftBoard, ImportPreview } from '../../common/leagueDrafts'
import { Button, ListCard } from '../components'
import { Card, CardDivider } from '../components/Card'
import { Expanding } from '../components/Expanding'
import {
  type PagePlace,
  RowHeights,
  usePagePlace,
  useRowsNear,
  useWatchedPlace
} from '../components/rowWindow'
import { StateCrossFade } from '../components/StateCrossFade'
import { SwitchRow } from '../components/SwitchRow'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

/** `list` with `id` in it when `on`, and out of it when not. */
const choose = (list: string[], id: string, on: boolean): string[] => [
  ...list.filter(item => item !== id),
  ...(on ? [id] : [])
]

/** A row's height in rem, until one like it has been laid out. */
const ROW_REM = 3.75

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
  /**
   * The assessments to import from: the season's, and any other the draft has
   * players of already. `null` until they load.
   */
  const [sources, setSources] = useState<AssessmentSummary[] | null>(null)
  const [days, setDays] = useState<string[]>([])
  const [review, setReview] = useState<ImportPreview | null>(null)
  const [players, setPlayers] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fail = (e: unknown): void => {
    setError(e instanceof Error ? e.message : 'Could not complete this import.')
  }
  const { id: seasonId } = board.season
  /** Those it has players of, as one text, which a poll leaves the same. */
  const linked = JSON.stringify(
    [
      ...new Set(board.players.flatMap(p => p.sources.map(a => a.assessmentId)))
    ].sort()
  )
  useEffect(() => {
    let live = true
    const read = async (): Promise<AssessmentSummary[]> => {
      const ours = await client.assessments.list(board.leagueId, {
        season: seasonId
      })
      const held = new Set(ours.assessments.map(a => a.id))
      const others = new Set(
        (JSON.parse(linked) as string[]).filter(id => !held.has(id))
      )
      if (others.size === 0) return ours.assessments
      const all = await client.assessments.list(board.leagueId)
      return [
        ...ours.assessments,
        ...all.assessments.filter(a => others.has(a.id))
      ]
    }
    read()
      .then(found => {
        if (live) setSources(found.filter(a => a.state !== 'setup'))
      })
      .catch((e: unknown) => {
        if (live) fail(e)
      })
    return () => {
      live = false
    }
  }, [client, board.leagueId, seasonId, linked])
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
  // Where the page of players stands over its card, which draws those near.
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const over = usePagePlace(scroller, card)
  const page = (
    title: string,
    rows: React.ReactNode,
    cancelDisabled: boolean,
    long?: Pick<
      React.ComponentProps<typeof ScrollView>,
      'onScroll' | 'scrollEventThrottle'
    > & { ref: typeof scroller }
  ): React.ReactElement => (
    <ScrollView {...long} contentContainerStyle={{ gap: 10 }}>
      <UmpireHeading>{title}</UmpireHeading>
      <Expanding testID="draft-import-error" open={error !== ''} gap={10}>
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      {rows}
      <Button
        label="Cancel"
        kind="text"
        disabled={cancelDisabled}
        onPress={onCancel}
      />
    </ScrollView>
  )
  // Choosing the assessments and reviewing their players are two pages, each
  // with a scroller of its own: one cross-fades to the other, as the draft's
  // own pages do.
  return (
    <StateCrossFade
      id={review == null ? 'choose' : 'review'}
      fill
      layerTestID={id => 'draft-import-' + id}
    >
      {review == null
        ? page(
            'Add players from assessments',
            <>
              {/* The list, or the line saying there is none, grows in once the
              assessments load, easing the buttons below down. */}
              <Expanding open={sources != null && sources.length > 0} gap={10}>
                <ListCard>
                  {(sources ?? []).map(a => (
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
              </Expanding>
              <Expanding open={sources?.length === 0} gap={10}>
                <Text style={s.hint}>
                  No open or closed assessments in this season.
                </Text>
              </Expanding>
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
            </>,
            false
          )
        : page(
            'Review imported players',
            <>
              <Text style={s.text}>
                {review.players.length} unique{' '}
                {review.players.length === 1 ? 'player' : 'players'} ·{' '}
                {review.sources.length}{' '}
                {review.sources.length === 1 ? 'assessment' : 'assessments'}
              </Text>
              <View ref={card} onLayout={over.handleLayout}>
                <ImportedPlayers
                  players={review.players}
                  sourcesOf={sourcesOf}
                  chosen={chosenPlayers}
                  busy={busy}
                  place={over.place}
                  onToggle={togglePlayer}
                />
              </View>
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
            </>,
            busy,
            {
              ref: scroller,
              onScroll: over.handleScroll,
              scrollEventThrottle: 16
            }
          )}
    </StateCrossFade>
  )
}

/**
 * The players an import would add, each with a switch, in one card. An
 * assessment can hold every player of its season, so only the rows near the
 * screen are drawn; the rest are blank, as high as they will be.
 */
function ImportedPlayers({
  players,
  sourcesOf,
  chosen,
  busy,
  place,
  onToggle
}: {
  players: ImportPreview['players']
  /** The assessments each one comes from. */
  sourcesOf: ReadonlyMap<string, string>
  chosen: ReadonlySet<string>
  busy: boolean
  place: PagePlace
  onToggle: (id: string, on: boolean) => void
}): React.ReactElement {
  const theme = useTheme()
  const [heights] = useState(() => new RowHeights(theme.rem(ROW_REM)))
  const { near, tops, scrolled } = useRowsNear(
    players.map(p => heights.of(p.userId, p.inPool)),
    heights,
    place.past
  )
  useWatchedPlace(place, scrolled)
  const to = Math.min(near.to, players.length)
  return (
    <Card testID="draft-import-players" flush>
      <View style={{ height: tops[near.from] }} />
      {players.slice(near.from, to).map((p, at) => (
        <View
          key={p.userId}
          onLayout={event => {
            heights.set(p.userId, p.inPool, event.nativeEvent.layout.height)
          }}
        >
          {/* Inside what is measured: the rows' heights are all there is. */}
          {near.from + at > 0 && <CardDivider />}
          <SwitchRow
            id={p.userId}
            title={p.name}
            subtitle={sourcesOf.get(p.userId)}
            disabled={busy}
            switchLabel={'Import ' + p.name}
            value={chosen.has(p.userId)}
            detail={p.inPool ? 'Already in draft pool' : undefined}
            onToggle={onToggle}
          />
        </View>
      ))}
      <View style={{ height: tops[players.length] - tops[to] }} />
    </Card>
  )
}
