import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Animated,
  AppState,
  Platform,
  ScrollView,
  Text,
  View
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { editableRatingsMessage } from '../../common/draftRatings'
import { HttpError } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  type DraftBoard,
  type DraftPickOrder,
  type DraftSummary,
  type DraftTeam,
  teamOnTurn
} from '../../common/leagueDrafts'
import type { PublicGroup } from '../../common/publicGroups'
import {
  type NewLeaguePlayer,
  RegistrationMatchRows
} from '../assessments/PlayerRegistrationDialog'
import { PoolSearch } from '../assessments/PoolSearch'
import { useLeagueSearchField } from '../assessments/useLeagueSearchField'
import {
  Button,
  ButtonIcon,
  ListCard,
  ListRow,
  Screen,
  StepHeader,
  stepNumbers
} from '../components'
import { CancelAction } from '../components/CancelAction'
import type { IconName } from '../components/Icon'
import { LeagueAgeCutoffRow } from '../components/LeagueAgeCutoffRow'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { useSceneShown } from '../components/sceneShown'
import { SearchField } from '../components/SearchField'
import { SegmentedPill } from '../components/SegmentedPill'
import { useHeld } from '../components/stateMotion'
import { TextField } from '../components/TextField'
import { useConfirmedAction } from '../components/useConfirmedAction'
import {
  RosterPageScrollView,
  useRosterPageScroll
} from '../scoring/RosterDragContext'
import { searchFieldOnTop } from '../screens/SearchFieldDock'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { DraftImports } from './DraftImports'
import { DraftMetrics } from './DraftMetrics'
import { DraftPool, DraftSourceSummary } from './DraftPool'
import { DraftPublication } from './DraftPublication'
import { DraftTeamOrder } from './DraftTeamOrder'

interface DraftPlayerMatch {
  sources?: string[]
  userId: string
  name: string
  registrationVersion: number
}
type DraftPlayerChoice =
  | { matchUserId: string; registrationVersion: number }
  | { createDistinct: true }
interface ManualRegistration {
  name: NewLeaguePlayer
  operationId: string
  matches: DraftPlayerMatch[]
  choice?: DraftPlayerChoice
}

function draftPlayerMatches(error: unknown): DraftPlayerMatch[] | undefined {
  if (
    !(error instanceof HttpError) ||
    error.code !== 'conflict' ||
    !isRecord(error.details)
  )
    return
  const { matches } = error.details
  if (
    !Array.isArray(matches) ||
    !matches.every(
      (item): item is DraftPlayerMatch =>
        isRecord(item) &&
        typeof item.userId === 'string' &&
        typeof item.name === 'string' &&
        typeof item.registrationVersion === 'number' &&
        (item.sources === undefined ||
          (Array.isArray(item.sources) &&
            item.sources.every(
              (source: unknown) => typeof source === 'string'
            )))
    )
  )
    return
  return matches
}

/**
 * Whether two reads of a board say the same. Each read is parsed afresh, in
 * the server's own key order, so equal boards serialize alike; one pass over
 * the payload costs far less than drawing the page and its pool again.
 */
export const sameBoard = (a: DraftBoard | null, b: DraftBoard): boolean =>
  a != null && JSON.stringify(a) === JSON.stringify(b)

export interface LeagueDraftProps {
  client: TeamStationClient
  leagueId: string
  recordId?: string
  userId: string
  onOpen: (id: string) => void
  onAssessment: (id: string) => void
  onBack: () => void
  /** Opens a team's own page. */
  onOpenTeam?: (teamId: string, name: string) => void
}
export function LeagueDraftScreen({
  client,
  leagueId,
  recordId,
  userId,
  onOpen,
  onAssessment,
  onBack,
  onOpenTeam
}: LeagueDraftProps): React.ReactElement {
  const api = client.drafts
  const s = useUmpireStyles()
  const theme = useTheme()
  const shown = useSceneShown()
  const [query, setQuery] = useState('')
  // The draft page, which scrolls the team order with it.
  const page = useRosterPageScroll('draft-page')
  const search = useLeagueSearchField(
    <SearchField
      testID="draft-player-search"
      placeholder="Find a player"
      value={query}
      onChangeText={setQuery}
    />
  )
  const [list, setList] = useState<{
    canAdmin: boolean
    drafts: DraftSummary[]
  } | null>(null)
  const [board, setBoard] = useState<DraftBoard | null>(null)
  const removal = useConfirmedAction(
    client,
    JSON.stringify([leagueId, recordId, board?.canAdmin, board?.state]),
    { keepDrawn: true }
  )
  const [manual, setManual] = useState<ManualRegistration | null>(null)
  const [seasons, setSeasons] = useState<PublicGroup[]>([])
  const [season, setSeason] = useState<PublicGroup | null>(null)
  const [create, setCreate] = useState<{
    id: string
    name: string
    pickOrder: DraftPickOrder
  } | null>(null)
  const [chooseSeason, setChooseSeason] = useState(false)
  const [section, setSection] = useState<
    'teams' | 'players' | 'import' | 'metrics' | 'publish' | 'announce' | null
  >(null)
  const [pick, setPick] = useState<{
    pickId: string
    teamId: string
    playerId: string
    name: string
    version: number
    proxy: boolean
  } | null>(null)
  const [control, setControl] = useState<{
    label: string
    action: string
    version: number
    pickId?: string
  } | null>(null)
  // Each dialog's subject, kept while the dialog scales away after it
  // closes. Every dialog stays mounted and closes by its `visible`: iOS
  // leaves a modal unmounted while still up on the screen, invisible, and
  // every touch under it is lost. The season list is a page of the create
  // dialog, not a modal of its own, so no modal opens over another.
  const createOpen = create != null
  const shownCreate = useHeld(createOpen ? create : null)
  const manualOpen =
    manual != null && board?.canAdmin === true && board.state === 'setup'
  const shownManual = useHeld(manualOpen ? manual : null)
  const shownPick = useHeld(board != null ? pick : null)
  const shownControl = useHeld(board != null ? control : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The team order being saved, shown until the board is read again.
  const [ordering, setOrdering] = useState<DraftTeam[] | null>(null)
  const active = useRef(true)
  const seq = useRef(0)
  const saving = useRef(false)
  const fail = (e: unknown): void => {
    if (active.current)
      setError(e instanceof Error ? e.message : 'Could not refresh the draft.')
  }
  const load = useCallback(async () => {
    const revision = ++seq.current
    try {
      if (recordId == null) {
        const r = await api.list(leagueId)
        if (active.current && revision === seq.current) setList(r)
      } else {
        const r = await api.board(leagueId, recordId)
        // A poll mostly reads the board unchanged: the board drawn is kept,
        // so the page and its pool are not drawn again for the same data.
        if (active.current && revision === seq.current)
          setBoard(previous => (sameBoard(previous, r) ? previous : r))
      }
    } catch (e) {
      if (!active.current || revision !== seq.current) return
      if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
        setBoard(null)
        setManual(null)
        setQuery('')
        setList(null)
        setCreate(null)
        setPick(null)
        setControl(null)
        setSection(null)
        setChooseSeason(false)
      }
      throw e
    }
  }, [api, leagueId, recordId])
  // Read when a poll is due, not held in the page's state: a lift does not
  // render the page.
  const rowHeld = page.isHeld
  useEffect(() => {
    active.current = true
    let refreshing = false
    const refresh = (): void => {
      if (
        !shown ||
        saving.current ||
        // A team row is held: the page stays as it is under the drag.
        rowHeld() ||
        refreshing ||
        AppState.currentState === 'background'
      )
        return
      refreshing = true
      load()
        .catch(fail)
        .finally(() => {
          refreshing = false
        })
    }
    refresh()
    const timer =
      recordId != null && shown ? setInterval(refresh, 4000) : undefined
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refresh()
    })
    return () => {
      active.current = false
      seq.current++
      clearInterval(timer)
      sub.remove()
    }
  }, [load, shown, recordId, rowHeld])
  const run = (work: () => Promise<void>): void => {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    work()
      .catch(async (e: unknown) => {
        fail(e)
        await load().catch(fail)
      })
      .finally(() => {
        saving.current = false
        if (active.current) setBusy(false)
      })
  }
  const done = async (): Promise<void> => {
    await load()
    setSection(null)
  }
  const setup = async (
    action: string,
    data: Record<string, unknown>
  ): Promise<void> => {
    if (board == null) return
    await api.setup(leagueId, board.id, board.version, action, data)
    await load()
  }
  const addManualPlayer = async (
    name: NewLeaguePlayer,
    operationId: string,
    choice?: DraftPlayerChoice
  ): Promise<void> => {
    try {
      await setup('addPlayer', { name, operationId, ...choice })
      setManual(null)
    } catch (error) {
      const matches = draftPlayerMatches(error)
      if (matches == null) throw error
      setManual({ name, operationId, matches })
    }
  }
  const chooseManualPlayer = (choice: DraftPlayerChoice): void => {
    if (manual == null) return
    const { name, operationId, matches } = manual
    const chosen: ManualRegistration = { name, operationId, matches, choice }
    setManual(chosen)
    run(async () => {
      try {
        await addManualPlayer(name, operationId, choice)
      } catch (error) {
        // A failed write leaves every match open to choose again; the error
        // still shows.
        setManual(current =>
          current === chosen ? { name, operationId, matches } : current
        )
        throw error
      }
    })
  }
  const saveTeams = async (teams: DraftTeam[]): Promise<void> => {
    await setup('teams', {
      teamIds: teams.map(t => t.teamId),
      proxyTeamIds: teams.filter(t => t.allowProxy).map(t => t.teamId)
    })
  }
  /** A dropped or moved row, or a proxy switch: one `teams` write. */
  const changeTeams = (teams: DraftTeam[]): void => {
    if (saving.current) return
    setOrdering(teams)
    run(async () => {
      try {
        await saveTeams(teams)
      } finally {
        if (active.current) setOrdering(null)
      }
    })
  }
  const currentTeam = board?.teams.find(t => t.teamId === board.nextTeamId)
  const canPick =
    board?.state === 'live' &&
    currentTeam != null &&
    (currentTeam.managerId === userId || board.canAdmin)
  const accepted = board?.picks.filter(p => p.undoneAt == null) ?? []
  const remaining =
    (board?.players.length ?? 0) -
    new Set(accepted.map(p => p.playerId)).size -
    (board?.unavailablePlayerIds?.length ?? 0)
  // The teams' pictures and associations, once a draft is under way, for
  // the rows of the team on the turn and the next.
  const [teamDetails, setTeamDetails] = useState<Map<
    string,
    { imageUrl: string | null; associations: string }
  > | null>(null)
  const detailsFor = board == null || board.state === 'setup' ? null : board.id
  useEffect(() => {
    if (detailsFor == null) return
    let current = true
    api
      .choices(leagueId, detailsFor, 'team')
      .then(answer => {
        if (!current || !('teams' in answer)) return
        setTeamDetails(
          new Map(
            answer.teams.map(t => [
              t.teamId,
              { imageUrl: t.imageUrl ?? null, associations: t.associations }
            ])
          )
        )
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [api, leagueId, detailsFor])
  const followingTeam =
    board != null && remaining > 1
      ? teamOnTurn(board.teams, accepted.length + 1, board.pickOrder)
      : undefined
  const advisory =
    board == null
      ? null
      : editableRatingsMessage(
          board.editableSources,
          accepted.length > 0 || board.state !== 'setup'
        )
  const commandIcons: Record<string, IconName> = {
    undo: 'undo',
    pause: 'pause',
    resume: 'play_arrow',
    finish: 'sports_score'
  }
  const command = (label: string, action: string): React.ReactElement => (
    <Button
      compact
      label={label}
      icon={commandIcons[action]}
      kind={action === 'start' || action === 'finish' ? 'primary' : 'secondary'}
      // Finish is the blue pill, white text.
      {...(action === 'finish'
        ? { color: theme.scoreActionColor, textColor: '#FFFFFF' }
        : {})}
      disabled={busy}
      onPress={() => {
        if (board != null)
          setControl({
            label,
            action,
            version: board.version,
            ...(action === 'undo' ? { pickId: accepted.at(-1)?.id } : {})
          })
      }}
    />
  )
  // A team on the turn: its picture and its season and division, as a team
  // row draws them; a tap opens the team, with no chevron.
  const turnRow = (team: DraftTeam): React.ReactElement => {
    const detail = teamDetails?.get(team.teamId)
    return (
      <ListRow
        key={team.teamId}
        title={team.name}
        subtitle={detail?.associations ?? team.managerName ?? undefined}
        group={{
          kind: 'team',
          id: team.teamId,
          name: team.name,
          uri: detail?.imageUrl ?? null
        }}
        chevron={false}
        onPress={
          onOpenTeam == null
            ? undefined
            : () => {
                onOpenTeam(team.teamId, team.name)
              }
        }
      />
    )
  }
  let searchPane = false
  let content: React.ReactNode
  if (recordId == null) {
    content = (
      <ScrollView contentContainerStyle={{ gap: 12 }}>
        <UmpireHeading>Draft</UmpireHeading>
        {list?.canAdmin === true && (
          <Button
            label="Create draft"
            onPress={() => {
              run(async () => {
                const g = await client.group({ kind: 'league', id: leagueId })
                const choices = g.children.filter(c => c.kind === 'season')
                setSeasons(choices)
                setSeason(choices.length === 1 ? choices[0] : null)
                setCreate({ id: randomUuid(), name: '', pickOrder: 'snake' })
              })
            }}
          />
        )}
        <ListCard>
          {list?.drafts.map(d => (
            <ListRow
              key={d.id}
              title={d.name}
              badgeLabel={d.state}
              onPress={() => {
                onOpen(d.id)
              }}
            />
          ))}
        </ListCard>
        {list?.drafts.length === 0 && (
          <Text style={s.hint}>No drafts yet.</Text>
        )}
      </ScrollView>
    )
  } else if (board == null) {
    content = <Text style={s.hint}>{error === '' ? 'Loading draft…' : ''}</Text>
  } else if (
    (section === 'teams' || section === 'players') &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    const team = section === 'teams'
    searchPane = !searchFieldOnTop()
    content = (
      <PoolSearch
        key={JSON.stringify([userId, leagueId, recordId, section])}
        client={client}
        leagueId={leagueId}
        seasonId={board.seasonId}
        role={team ? 'team' : 'player'}
        selected={
          team
            ? board.teams.map(t => ({ id: t.teamId, name: t.name }))
            : board.players.map(p => ({ id: p.userId, name: p.name }))
        }
        details={async () => {
          const answer = await api.choices(
            leagueId,
            board.id,
            team ? 'team' : 'player'
          )
          return 'teams' in answer
            ? new Map(
                answer.teams.map(t => [
                  t.teamId,
                  {
                    imageUrl: t.imageUrl,
                    cityLine: t.cityLine,
                    associations: t.associations
                  }
                ])
              )
            : new Map(
                answer.players.map(p => [
                  p.userId,
                  { avatarUrl: p.avatarUrl, associations: p.associations }
                ])
              )
        }}
        onBack={() => {
          setSection(null)
        }}
        onDone={async ({ added, removed }) => {
          if (team) {
            const gone = new Set(removed.map(p => p.id))
            // One write: those kept in their places, those added last.
            await saveTeams([
              ...board.teams.filter(t => !gone.has(t.teamId)),
              ...added.map(p => ({
                name: p.name,
                teamId: p.id,
                managerId: null,
                managerName: null,
                allowProxy: false
              }))
            ])
            return
          }
          // Each write moves the draft on a version.
          let version = board.version
          const write = async (
            action: 'addPlayer' | 'removePlayer',
            userId: string
          ): Promise<void> => {
            version = (
              await api.setup(leagueId, board.id, version, action, { userId })
            ).version
          }
          try {
            for (const p of added) await write('addPlayer', p.id)
            for (const p of removed) await write('removePlayer', p.id)
          } finally {
            await load()
          }
        }}
        confirmRemoval={async removed => {
          if (team)
            return {
              title:
                removed.length === 1
                  ? 'Remove ' + removed[0].name + ' from ' + board.name + '?'
                  : 'Remove ' +
                    removed.length +
                    ' teams from ' +
                    board.name +
                    '?',
              message:
                removed.length === 1
                  ? 'The team will lose its place in the order and its manager will lose access through this team.'
                  : 'The teams will lose their places in the order and their managers will lose access through them.',
              choices: removed
            }
          // Only a player with draft ratings or a pick is confirmed.
          const held = removed.filter(p => {
            const player = board.players.find(r => r.userId === p.id)
            return (
              (player != null &&
                (player.sources.length > 0 ||
                  Object.keys(player.combined).length > 0)) ||
              board.picks.some(k => k.playerId === p.id && k.undoneAt == null)
            )
          })
          if (held.length === 0) return null
          return {
            title:
              held.length === 1
                ? 'Remove ' + held[0].name + ' from ' + board.name + '?'
                : 'Remove ' + held.length + ' players from ' + board.name + '?',
            message:
              held.map(p => p.name).join(', ') +
              (held.length === 1 ? ' has' : ' have') +
              ' draft ratings or a pick. Removing a player also removes their assessment links from this draft.',
            choices: held
          }
        }}
        onCreate={team ? undefined : addManualPlayer}
      />
    )
  } else if (
    section === 'import' &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    content = (
      <DraftImports
        client={client}
        board={board}
        onDone={done}
        onCancel={() => {
          setSection(null)
        }}
      />
    )
  } else if (
    section === 'metrics' &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    content = (
      <DraftMetrics
        board={board}
        onSave={async (mappings, version) => {
          try {
            await api.setup(leagueId, board.id, version, 'mappings', {
              mappings
            })
          } catch (e) {
            if (e instanceof HttpError && e.status === 409) await load()
            throw e
          }
          await done()
        }}
        onCancel={() => {
          setSection(null)
        }}
      />
    )
  } else if (
    (section === 'publish' || section === 'announce') &&
    board.canAdmin
  ) {
    content = (
      <DraftPublication
        client={client}
        board={board}
        mode={section}
        onDone={done}
        onCancel={() => {
          setSection(null)
        }}
      />
    )
  } else {
    searchPane = !searchFieldOnTop()
    // The league's age cutoff, as league settings draws it.
    const cutoffRow =
      board.canAdmin && board.seasonYear != null ? (
        <LeagueAgeCutoffRow
          value={board.leagueAgeCutoff ?? null}
          suggestedYear={board.seasonYear}
          onSave={async leagueAgeCutoff => {
            await client.updateGroup(
              { kind: 'league', id: leagueId },
              { leagueAgeCutoff }
            )
            await load()
          }}
        />
      ) : null
    const steps = stepNumbers([
      ...(cutoffRow != null ? (['cutoff'] as const) : []),
      'players',
      'teams',
      'order'
    ] as const)
    // Pick order as a settings row: the choice at its right while the draft
    // is set up, and the order alone once it has started.
    const pickOrderCard = (
      <ListCard>
        <ListRow
          title="Pick order"
          {...(board.state === 'setup' && board.canAdmin
            ? {
                end: (
                  <PickOrderChoice
                    fit="content"
                    selected={board.pickOrder}
                    disabled={busy}
                    onSelect={pickOrder => {
                      if (pickOrder === board.pickOrder) return
                      run(async () => {
                        await setup('pickOrder', { pickOrder })
                      })
                    }}
                  />
                )
              }
            : {
                end: (
                  <Text style={s.text}>{pickOrderLabels[board.pickOrder]}</Text>
                )
              })}
        />
      </ListCard>
    )
    content = (
      <View style={{ flex: 1 }}>
        <RosterPageScrollView
          page={page}
          testID="draft-page"
          onScrollBeginDrag={search.handleScrollBeginDrag}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: theme.rem(0.7) }}
        >
          <UmpireHeading>{board.name}</UmpireHeading>
          <Text style={s.hint}>
            {board.seasonName} · {board.state}
          </Text>
          {(board.mappingWarnings ?? []).length > 0 && (
            <Text style={s.error}>
              Review rating mappings. Source fields changed and are shown in
              their original columns. {board.mappingWarnings?.join(', ')}
            </Text>
          )}
          {board.teams.some(t => t.affiliated === false) && (
            <Text style={s.error}>
              A participating team has left this league or season. Review the
              team order and its picks.
            </Text>
          )}
          {advisory != null && (
            <View
              style={{
                backgroundColor: theme.cardBackgroundColor,
                padding: theme.rem(0.65),
                borderColor: theme.defaultBorderColor,
                borderWidth: 1,
                borderRadius: theme.rem(theme.radiusRem)
              }}
            >
              <Text style={s.text}>{advisory}</Text>
              {board.canAdmin &&
                board.editableSources.map(a => (
                  <Button
                    compact
                    kind="text"
                    key={a.id}
                    label={'Review ' + a.name}
                    onPress={() => {
                      onAssessment(a.id)
                    }}
                  />
                ))}
            </View>
          )}
          {board.state === 'setup' ? (
            <>
              {cutoffRow != null && (
                <>
                  <StepHeader
                    step={steps.cutoff}
                    title="Choose league age cutoff (optional)"
                  />
                  <ListCard>{cutoffRow}</ListCard>
                </>
              )}
              <StepHeader step={steps.players} title="Choose players" />
              <DraftSourceSummary
                board={board}
                actions={
                  board.canAdmin && (
                    <>
                      <ListRow
                        title="Add players from assessments"
                        onPress={() => {
                          setSection('import')
                        }}
                      />
                      <ListRow
                        title="Add player manually"
                        onPress={() => {
                          setSection('players')
                        }}
                      />
                      {board.metrics.length > 0 && (
                        <ListRow
                          title="Map rating columns"
                          onPress={() => {
                            setSection('metrics')
                          }}
                        />
                      )}
                    </>
                  )
                }
              />
              <StepHeader step={steps.teams} title="Select teams and order" />
              {board.canAdmin && (
                <ListCard>
                  <ListRow
                    title="Add teams"
                    onPress={() => {
                      setSection('teams')
                    }}
                  />
                </ListCard>
              )}
              {board.teams.length > 0 && (
                <DraftTeamOrder
                  teams={ordering ?? board.teams}
                  editable={board.canAdmin}
                  busy={busy}
                  pageScroll={page}
                  onOpenTeam={onOpenTeam}
                  onChange={changeTeams}
                  onRemove={t => {
                    removal.open({
                      title: 'Remove ' + t.name + ' from ' + board.name + '?',
                      detail:
                        'The team will lose its place in the order and its manager will lose access through this team.',
                      label: 'Remove team',
                      run: async current => {
                        const remaining = board.teams.filter(
                          v => v.teamId !== t.teamId
                        )
                        await api.setup(
                          leagueId,
                          board.id,
                          board.version,
                          'teams',
                          {
                            teamIds: remaining.map(v => v.teamId),
                            proxyTeamIds: remaining
                              .filter(v => v.allowProxy)
                              .map(v => v.teamId)
                          }
                        )
                        if (current()) await load()
                      }
                    })
                  }}
                />
              )}
              <StepHeader step={steps.order} title="Select pick order" />
              {pickOrderCard}
              {board.teams.length > 0 && (
                <Text style={s.hint}>
                  {Array.from(
                    {
                      length: Math.min(
                        board.players.length,
                        board.teams.length * 2
                      )
                    },
                    (_, i) => teamOnTurn(board.teams, i, board.pickOrder)!.name
                  ).join(' → ')}
                </Text>
              )}
              {board.canAdmin && (
                <Button
                  label="Start draft"
                  disabled={busy}
                  onPress={() => {
                    setControl({
                      label: 'Start draft',
                      action: 'start',
                      version: board.version
                    })
                  }}
                />
              )}
            </>
          ) : (
            <>
              {currentTeam != null && (
                <>
                  <Text style={[s.text, s.tableHeading]}>
                    Current pick · #{accepted.length + 1}
                    {board.state === 'live' && currentTeam.managerId === userId
                      ? ' · Your turn'
                      : ''}
                  </Text>
                  <ListCard>{turnRow(currentTeam)}</ListCard>
                  {followingTeam == null ? (
                    <Text style={s.hint}>Final pick</Text>
                  ) : (
                    <>
                      <Text style={[s.text, s.tableHeading]}>
                        Next team: Round{' '}
                        {Math.floor(
                          (accepted.length + 1) / board.teams.length
                        ) + 1}{' '}
                        Pick #{accepted.length + 2}
                      </Text>
                      <ListCard>{turnRow(followingTeam)}</ListCard>
                    </>
                  )}
                </>
              )}
              {board.canAdmin && (
                <View style={s.row}>
                  {accepted.length > 0 &&
                    board.state !== 'published' &&
                    command('Undo latest pick', 'undo')}
                  {board.state === 'live' && command('Pause draft', 'pause')}
                  {board.state === 'paused' &&
                    command('Resume draft', 'resume')}
                  {(board.state === 'live' || board.state === 'paused') &&
                    command('Finish draft', 'finish')}
                  {board.state === 'finished' && (
                    <Button
                      testID="draft-review-publication"
                      label="Review publication"
                      onPress={() => {
                        setSection('publish')
                      }}
                    />
                  )}
                  {board.state === 'published' && (
                    <Button
                      testID="draft-family-announcements"
                      label="Family announcements"
                      onPress={() => {
                        setSection('announce')
                      }}
                    />
                  )}
                </View>
              )}
            </>
          )}
          {board.state === 'live' &&
            currentTeam != null &&
            (currentTeam.managerId === userId ||
              (board.canAdmin &&
                (currentTeam.allowProxy || currentTeam.managerId == null))) && (
              <YourTurnCard />
            )}
          <Text style={[s.text, s.tableHeading]}>
            Draft pool · {board.players.length}
          </Text>
          {board.state !== 'setup' && (
            <Text style={s.hint}>
              {remaining} available · {accepted.length} picked
            </Text>
          )}
          {search.inline}
          <DraftPool
            key={JSON.stringify([board.id, userId])}
            board={board}
            query={query}
            onRemove={
              board.canAdmin && board.state === 'setup'
                ? p => {
                    removal.open({
                      title: 'Remove ' + p.name + ' from ' + board.name + '?',
                      detail:
                        'Removing this player also removes their assessment links from this draft.',
                      label: 'Remove player',
                      run: async current => {
                        await api.setup(
                          leagueId,
                          board.id,
                          board.version,
                          'removePlayer',
                          { userId: p.userId }
                        )
                        if (current()) await load()
                      }
                    })
                  }
                : undefined
            }
            onSelect={
              canPick && currentTeam != null
                ? p => {
                    setPick({
                      pickId: randomUuid(),
                      version: board.version,
                      teamId: currentTeam.teamId,
                      playerId: p.userId,
                      name: p.name,
                      proxy: currentTeam.managerId !== userId
                    })
                  }
                : undefined
            }
          />
          {accepted.length > 0 && (
            <>
              <Text style={[s.text, s.tableHeading]}>Pick history</Text>
              <ListCard>
                {[...accepted].reverse().map(p => (
                  <ListRow
                    key={p.id}
                    title={
                      p.turn +
                      '. ' +
                      (board.players.find(r => r.userId === p.playerId)?.name ??
                        'Player')
                    }
                    subtitle={
                      board.teams.find(t => t.teamId === p.teamId)?.name
                    }
                    detail={
                      p.undoneAt != null
                        ? 'Undone'
                        : p.proxy
                          ? 'Confirmed by admin proxy'
                          : 'Confirmed by Manager/Head Coach'
                    }
                  />
                ))}
              </ListCard>
            </>
          )}
          {board.state !== 'setup' && (
            <>
              <Text style={[s.text, s.tableHeading]}>Draft settings</Text>
              <DraftSourceSummary board={board} leading={cutoffRow} />
              <DraftTeamOrder
                teams={board.teams}
                editable={false}
                busy={busy}
                onOpenTeam={onOpenTeam}
                onChange={() => undefined}
                onRemove={() => undefined}
              />
              {pickOrderCard}
            </>
          )}
          {search.clearance}
        </RosterPageScrollView>
        {search.dock}
      </View>
    )
  }
  return (
    <Screen
      scroll={false}
      contentStyle={{
        flex: 1,
        gap: theme.rem(0.6),
        ...(searchPane && { paddingBottom: 0 })
      }}
    >
      {error !== '' && (
        <View>
          <Text style={s.error}>{error}</Text>
          <Button
            compact
            label="Refresh"
            kind="text"
            onPress={() => {
              run(load)
            }}
          />
        </View>
      )}
      {content}
      {removal.sheet}
      {recordId == null && (
        <PickerDialog
          visible={createOpen}
          onClose={() => {
            if (saving.current) return
            if (chooseSeason) setChooseSeason(false)
            else setCreate(null)
          }}
        >
          {shownCreate != null && chooseSeason && (
            <DialogStack>
              <UmpireHeading>Choose season</UmpireHeading>
              <ListCard>
                {seasons.map(g => (
                  <ListRow
                    key={g.id}
                    title={g.name}
                    chevron={false}
                    end={
                      g.id === season?.id ? (
                        <ButtonIcon name="check" color={theme.successColor} />
                      ) : undefined
                    }
                    onPress={() => {
                      setSeason(g)
                      setChooseSeason(false)
                    }}
                  />
                ))}
              </ListCard>
              <CancelAction
                label="Back"
                onPress={() => {
                  setChooseSeason(false)
                }}
              />
            </DialogStack>
          )}
          {shownCreate != null && !chooseSeason && (
            <DialogStack>
              <UmpireHeading>Create draft</UmpireHeading>
              <TextField
                label="Draft name"
                value={shownCreate.name}
                onChangeText={name => {
                  if (create != null) setCreate({ ...create, name })
                }}
              />
              <Button
                label={season?.name ?? 'Choose season'}
                kind="secondary"
                disabled={seasons.length === 0}
                onPress={() => {
                  setChooseSeason(true)
                }}
              />
              {seasons.length === 0 && (
                <Text style={s.hint}>Add a season to this league first.</Text>
              )}
              {error !== '' && <Text style={s.error}>{error}</Text>}
              <Button
                label="Create"
                disabled={season == null || shownCreate.name.trim() === ''}
                busy={busy}
                onPress={() => {
                  run(async () => {
                    const r = await api.create(
                      leagueId,
                      shownCreate.id,
                      shownCreate.name,
                      season!.id,
                      shownCreate.pickOrder
                    )
                    setCreate(null)
                    onOpen(r.id)
                  })
                }}
              />
              <CancelAction
                disabled={busy}
                onPress={() => {
                  setCreate(null)
                }}
              />
            </DialogStack>
          )}
        </PickerDialog>
      )}
      {recordId != null && (
        <PickerDialog
          visible={manualOpen}
          onClose={() => {
            if (!saving.current) setManual(null)
          }}
        >
          {shownManual != null && (
            <DialogStack>
              <UmpireHeading>Choose the player to add</UmpireHeading>
              <RegistrationMatchRows
                matches={shownManual.matches}
                disabled={match =>
                  busy ||
                  (shownManual.choice != null &&
                    (!('matchUserId' in shownManual.choice) ||
                      shownManual.choice.matchUserId !== match.userId))
                }
                onChoose={match => {
                  chooseManualPlayer({
                    matchUserId: match.userId,
                    registrationVersion: match.registrationVersion
                  })
                }}
                onFind={() => {
                  setManual(null)
                }}
                findDisabled={busy || shownManual.choice != null}
              />
              {shownManual.name.birthDate != null && (
                <Text style={s.text}>
                  Registration birth date · {shownManual.name.birthDate}
                </Text>
              )}
              <Button
                kind="secondary"
                label="Create a different player with this name"
                disabled={
                  busy ||
                  (shownManual.choice != null &&
                    !('createDistinct' in shownManual.choice))
                }
                onPress={() => {
                  chooseManualPlayer({ createDistinct: true })
                }}
              />
              {error !== '' && (
                <Text accessibilityRole="alert" style={s.error}>
                  {error}
                </Text>
              )}
              <CancelAction
                disabled={busy}
                onPress={() => {
                  setManual(null)
                }}
              />
            </DialogStack>
          )}
        </PickerDialog>
      )}
      {board != null && (
        <PickerDialog
          visible={pick != null}
          onClose={() => {
            if (!saving.current) setPick(null)
          }}
        >
          {shownPick != null && (
            <DialogStack>
              <View style={{ gap: theme.rem(0.35) }}>
                <UmpireHeading>Confirm pick</UmpireHeading>
                <Text style={s.text}>
                  {board.teams.find(t => t.teamId === shownPick.teamId)?.name}{' '}
                  selects {shownPick.name}.
                </Text>
                <Text style={s.text}>
                  {board.version !== shownPick.version
                    ? 'The draft changed. Review the current turn before choosing again.'
                    : followingTeam == null
                      ? 'Confirming reserves this player and finishes the draft.'
                      : 'Confirming reserves this player and advances the turn to ' +
                        followingTeam.name +
                        '.'}
                </Text>
              </View>
              {shownPick.proxy && (
                <Text style={s.hint}>
                  Confirm as the league administrator on this team’s behalf.
                </Text>
              )}
              {error !== '' && <Text style={s.error}>{error}</Text>}
              <View style={{ gap: theme.rem(0.25) }}>
                <Button
                  testID="draft-confirm-pick"
                  label={
                    shownPick.proxy ? 'Confirm proxy pick' : 'Confirm pick'
                  }
                  busy={busy}
                  onPress={() => {
                    run(async () => {
                      await api.pick(leagueId, board.id, shownPick)
                      setPick(null)
                      await load()
                    })
                  }}
                />
                <CancelAction
                  disabled={busy}
                  onPress={() => {
                    setPick(null)
                  }}
                />
              </View>
            </DialogStack>
          )}
        </PickerDialog>
      )}
      {board != null && (
        <PickerDialog
          visible={control != null}
          onClose={() => {
            if (!saving.current) setControl(null)
          }}
        >
          {shownControl != null && (
            <DialogStack>
              <UmpireHeading>{shownControl.label}?</UmpireHeading>
              {shownControl.action === 'pause' && (
                <Text style={s.text}>
                  No team can pick while the draft is paused. Resume it to carry
                  on from this turn.
                </Text>
              )}
              {shownControl.action === 'finish' && (
                <Text style={s.text}>
                  {board.players.length -
                    new Set(accepted.map(p => p.playerId)).size -
                    (board?.unavailablePlayerIds?.length ?? 0)}{' '}
                  players remain available.
                </Text>
              )}
              {error !== '' && <Text style={s.error}>{error}</Text>}
              <View style={{ gap: theme.rem(0.25) }}>
                <Button
                  label={'Confirm ' + shownControl.action}
                  busy={busy}
                  onPress={() => {
                    run(async () => {
                      await api.state(
                        leagueId,
                        board.id,
                        shownControl.version,
                        shownControl.action,
                        shownControl.pickId
                      )
                      setControl(null)
                      await load()
                    })
                  }}
                />
                <CancelAction
                  disabled={busy}
                  onPress={() => {
                    setControl(null)
                  }}
                />
              </View>
            </DialogStack>
          )}
        </PickerDialog>
      )}
    </Screen>
  )
}

/**
 * The call to pick, for whoever may pick on this turn: an orange card whose
 * light sweeps left to right, over and over, until the turn moves on.
 */
function YourTurnCard(): React.ReactElement {
  const theme = useTheme()
  const [width, setWidth] = useState(0)
  const sweep = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(sweep, {
          toValue: 1,
          duration: 1600,
          // Eased in and out, quadratic.
          easing: t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
          useNativeDriver: Platform.OS !== 'web'
        }),
        Animated.delay(500)
      ]),
      { iterations: -1, resetBeforeIteration: true }
    )
    loop.start()
    return () => {
      loop.stop()
    }
  }, [sweep])
  const band = Math.max(80, width * 0.35)
  return (
    <View
      testID="draft-your-turn"
      accessibilityRole="alert"
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
      style={{
        backgroundColor: '#E8701A',
        borderRadius: theme.rem(0.75),
        paddingVertical: theme.rem(0.9),
        paddingHorizontal: theme.rem(1),
        overflow: 'hidden'
      }}
    >
      {width > 0 && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: band,
            flexDirection: 'row',
            transform: [
              {
                translateX: sweep.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-band, width]
                })
              }
            ]
          }}
        >
          {Array.from({ length: 24 }, (_, at) =>
            // A soft bell of light, brightest at its middle.
            Number(
              (0.26 * Math.sin((Math.PI * (at + 0.5)) / 24) ** 2).toFixed(3)
            )
          ).map((alpha, at) => (
            <View
              key={at}
              style={{ flex: 1, backgroundColor: `rgba(255,255,255,${alpha})` }}
            />
          ))}
        </Animated.View>
      )}
      <Text
        style={{
          color: '#ffffff',
          fontFamily: theme.semiBoldTextFont,
          fontSize: theme.rem(1.125),
          fontWeight: '600'
        }}
      >
        Your turn to pick.
      </Text>
      <Text
        style={{
          color: '#ffffff',
          fontFamily: theme.regularTextFont,
          fontSize: theme.rem(1)
        }}
      >
        Pick player below.
      </Text>
    </View>
  )
}

const pickOrderLabels: Record<DraftPickOrder, string> = {
  snake: 'Snake order',
  round_robin: 'Round robin'
}

/** Snake reverses the team order every other round; round robin repeats it. */
function PickOrderChoice({
  selected,
  disabled,
  onSelect,
  fit = 'fill'
}: {
  selected: DraftPickOrder
  disabled: boolean
  onSelect: (order: DraftPickOrder) => void
  /** `content`: only as wide as its labels, a compact pill's size. */
  fit?: 'fill' | 'content'
}): React.ReactElement {
  return (
    <SegmentedPill
      accessibilityLabel="Pick order"
      options={[
        { id: 'snake', label: pickOrderLabels.snake },
        { id: 'round_robin', label: pickOrderLabels.round_robin }
      ]}
      selected={selected}
      disabled={disabled}
      onSelect={onSelect}
      fit={fit}
      size={fit === 'content' ? 'button' : 'small'}
    />
  )
}
