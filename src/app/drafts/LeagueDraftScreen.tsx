import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  AppState,
  Dimensions,
  Keyboard,
  Platform,
  ScrollView,
  Text,
  View
} from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { TeamStationClient } from '../../common/api'
import { editableRatingsMessage } from '../../common/draftRatings'
import { HttpError } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { asDraftList, draftsPath } from '../../common/leagueDraftClient'
import {
  type DraftBoard,
  type DraftList,
  type DraftPickOrder,
  type DraftTeam,
  mayPickOnTurn,
  teamOnTurn
} from '../../common/leagueDrafts'
import type { SeasonRef } from '../../common/seasons'
import {
  type NewLeaguePlayer,
  RegistrationMatchRows
} from '../assessments/PlayerRegistrationDialog'
import { PoolSearch } from '../assessments/PoolSearch'
import { useLeagueSearchField } from '../assessments/useLeagueSearchField'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  StepHeader,
  stepNumbers
} from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import type { IconName } from '../components/Icon'
import { LeagueAgeCutoffRow } from '../components/LeagueAgeCutoffRow'
import { MotionListCard } from '../components/MotionListCard'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { PillTabs } from '../components/PillTabs'
import { type PagePlace, usePagePlace } from '../components/rowWindow'
import { useSceneShown } from '../components/sceneShown'
import { useColumnSide, useRoomBesideColumn } from '../components/Screen'
import { anchorShare, holdScrollAnchor } from '../components/scrollAnchor'
import { SearchField } from '../components/SearchField'
import { SettingSegmentRow } from '../components/settings/SettingSegmentRow'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  EXIT_MS,
  MOVE_MS,
  REDUCED_MS,
  useHeld,
  useLagged,
  useLastDefined,
  useStateMotion
} from '../components/stateMotion'
import { TextField } from '../components/TextField'
import { useConfirmedAction } from '../components/useConfirmedAction'
import {
  type RosterPageScroll,
  RosterPageScrollView,
  useRosterPageScroll
} from '../scoring/RosterDragContext'
import { inWindow } from '../scoring/UndoTicker'
import { useRunPage } from '../screens/runPages'
import { searchFieldOnTop } from '../screens/SearchFieldDock'
import { SeasonPoolPicker } from '../screens/SeasonPoolPicker'
import { randomUuid } from '../stream/randomUuid'
import { StoredFirst } from '../sync/storedFirst'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { DraftDivisionPicker } from './DraftDivisionPicker'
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
  a != null &&
  JSON.stringify({ ...a, token: null }) ===
    JSON.stringify({ ...b, token: null })

/** What a `teams` write sends: the order, and who may pick by proxy. */
const teamsData = (
  teams: DraftTeam[]
): { teamIds: string[]; proxyTeamIds: string[] } => ({
  teamIds: teams.map(t => t.teamId),
  proxyTeamIds: teams.filter(t => t.allowProxy).map(t => t.teamId)
})

/** A team just added to a draft, before the board that has it is read. */
const addedTeam = ({ id, name }: { id: string; name: string }): DraftTeam => ({
  teamId: id,
  name,
  managerId: null,
  managerName: null,
  allowProxy: false
})

export interface LeagueDraftProps {
  client: TeamStationClient
  leagueId: string
  /** The season whose drafts are listed, with no `recordId`. */
  seasonId?: string
  recordId?: string
  userId: string
  /** The season of the draft, once its board is read. */
  onSeason?: (seasonId: string) => void
  onOpen: (id: string) => void
  onAssessment: (id: string) => void
  onBack: () => void
  /** Opens a team's own page. */
  onOpenTeam?: (teamId: string, name: string) => void
}
export function LeagueDraftScreen({
  client,
  leagueId,
  seasonId,
  recordId,
  userId,
  onSeason,
  onOpen,
  onAssessment,
  onBack,
  onOpenTeam
}: LeagueDraftProps): React.ReactElement {
  const api = client.drafts
  useRunPage()
  const s = useUmpireStyles()
  const theme = useTheme()
  const motion = useStateMotion()
  // One clock for both sides of a swap, so the pair moves together.
  const swapMs = motion.reducedMotion ? REDUCED_MS : MOVE_MS
  // The draft page's column gap, which every block that comes and goes in
  // it takes up as it opens.
  const columnGap = theme.rem(0.7)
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
  const [list, setList] = useState<DraftList | null>(null)
  const [board, setBoard] = useState<DraftBoard | null>(null)
  const removal = useConfirmedAction(
    client,
    JSON.stringify([leagueId, recordId, board?.canAdmin, board?.state]),
    { keepDrawn: true }
  )
  const [manual, setManual] = useState<ManualRegistration | null>(null)
  const [create, setCreate] = useState<{
    id: string
    name: string
    pickOrder: DraftPickOrder
    season: SeasonRef
  } | null>(null)
  const [section, setSection] = useState<
    | 'teams'
    | 'division'
    | 'players'
    | 'season'
    | 'import'
    | 'metrics'
    | 'publish'
    | 'announce'
    | null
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
  // every touch under it is lost.
  const createOpen = create != null
  const shownCreate = useHeld(createOpen ? create : null)
  const manualOpen =
    manual != null && board?.canAdmin === true && board.state === 'setup'
  const shownManual = useHeld(manualOpen ? manual : null)
  const shownPick = useHeld(board != null ? pick : null)
  const shownControl = useHeld(board != null ? control : null)
  // The board the pick and command dialogs name: a read that is refused
  // takes the board away, and closes them, while they still show it.
  const dialogBoard = useLastDefined(board)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The team order being saved, shown until the board is read again.
  const [ordering, setOrdering] = useState<DraftTeam[] | null>(null)
  const active = useRef(true)
  const seq = useRef(0)
  const saving = useRef(false)
  // The token of the board last read, and whose it is. Kept beside the board:
  // the board drawn stays when a whole read finds it the same.
  const held = useRef<{ id: string; token: string } | null>(null)
  const fail = (e: unknown): void => {
    if (active.current)
      setError(e instanceof Error ? e.message : 'Could not refresh the draft.')
  }
  // Only the page's own poll may be told that nothing changed: after a change
  // made here, and on coming back to the page, the board is read whole.
  const load = useCallback(
    async (poll = false) => {
      const revision = ++seq.current
      try {
        if (recordId == null) {
          // What the phone stored of the list paints while the read is out.
          const stored = new StoredFirst()
          stored
            .paint(
              client,
              draftsPath(leagueId, { season: seasonId }),
              asDraftList,
              value => {
                setList(shown => shown ?? value)
              },
              () => active.current && revision === seq.current
            )
            .catch(() => undefined)
          const r = await api
            .list(leagueId, { season: seasonId })
            .finally(() => {
              stored.answered()
            })
          if (active.current && revision === seq.current) setList(r)
        } else {
          const r =
            poll && held.current?.id === recordId
              ? await api.boardSince(leagueId, recordId, held.current.token)
              : await api.board(leagueId, recordId)
          if (!active.current || revision !== seq.current || r == null) return
          held.current =
            r.token == null ? null : { id: recordId, token: r.token }
          // A poll mostly reads the board unchanged: the board drawn is kept,
          // so the page and its pool are not drawn again for the same data.
          setBoard(previous => (sameBoard(previous, r) ? previous : r))
        }
      } catch (e) {
        if (!active.current || revision !== seq.current) return
        if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
          held.current = null
          setBoard(null)
          setManual(null)
          setQuery('')
          setList(null)
          setCreate(null)
          setPick(null)
          setControl(null)
          setSection(null)
        }
        throw e
      }
    },
    [client, api, leagueId, seasonId, recordId]
  )
  const readSeason = board?.season.id
  useEffect(() => {
    if (readSeason != null) onSeason?.(readSeason)
    // Told once for each season read, not for each new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readSeason])
  // Read when a poll is due, not held in the page's state: a lift does not
  // render the page.
  const rowHeld = page.isHeld
  useEffect(() => {
    active.current = true
    let refreshing = false
    const refresh = (poll = false): void => {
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
      load(poll)
        .catch(fail)
        .finally(() => {
          refreshing = false
        })
    }
    refresh()
    const timer =
      recordId != null && shown
        ? setInterval(() => {
            refresh(true)
          }, 4000)
        : undefined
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
    await setup('teams', teamsData(teams))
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
  // One answer for the your-turn card and Select player, so they agree.
  const turn = board == null ? null : mayPickOnTurn(board, userId)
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
  // What the Confirm pick dialog says a confirm does.
  const pickWords =
    board?.version !== shownPick?.version
      ? 'The draft changed. Review the current turn before choosing again.'
      : followingTeam == null
        ? 'Confirming reserves this player and finishes the draft.'
        : 'Confirming reserves this player and advances the turn to ' +
          followingTeam.name +
          '.'
  const advice =
    board == null
      ? null
      : editableRatingsMessage(
          board.editableSources,
          accepted.length > 0 || board.state !== 'setup'
        )
  // The pool, which stays where it is on a scrolled page while the setup
  // swaps for the started board above it and the counts line grows in over
  // it: for twice the swap's time with motion on, under Reduce Motion too, as
  // a busy page draws a swap's last frames late.
  const poolAnchor = useRef<React.ComponentRef<typeof View>>(null)
  const swapHoldMs = MOVE_MS * 2
  // Where the page stands over the pool, which draws the rows near the screen.
  const poolPlace = usePagePlace(page.scrollProps.ref, poolAnchor)
  // And over the pick history, which draws its rows the same way.
  const historyBlock = useRef<React.ComponentRef<typeof View>>(null)
  const historyPlace = usePagePlace(page.scrollProps.ref, historyBlock)
  const picksShown = useRef<PicksShown>({})
  // The page scrolls from edge to edge of its pane, so the pool's table can go
  // on past the reading column; its padding keeps the rest in the column.
  const side = useColumnSide()
  const beside = side.right + useRoomBesideColumn()
  useSwapAnchor(
    page,
    poolAnchor,
    board == null ? undefined : board.state !== 'setup',
    swapHoldMs
  )
  // New words for it wait until the pool has been let go: the line's height
  // eases to them (`Expanding resize`), and while the pool is held each step
  // of it would show before the page's offset follows it. Once let go,
  // a shorter line moves what is below it up, the way the swap moved it.
  // It comes and goes at once.
  const lastAdvice = useLagged(advice, swapHoldMs + EXIT_MS)
  const advisory = advice == null || lastAdvice == null ? advice : lastAdvice
  const commandIcons: Record<string, IconName> = {
    undo: 'undo',
    pause: 'pause',
    resume: 'play_arrow',
    finish: 'sports_score'
  }
  const command = (label: string, action: string): React.ReactElement => (
    <Button
      testID={'draft-command-' + action}
      compact
      label={label}
      icon={commandIcons[action]}
      kind={action === 'start' || action === 'finish' ? 'primary' : 'secondary'}
      // Finish is the app's blue pill, its label in the button text colour.
      {...(action === 'finish' ? { color: theme.scoreActionColor } : {})}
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
  // A team on the turn: its picture and its division, as a team
  // row draws them; a tap opens the team, with no chevron.
  const turnRow = (team: DraftTeam, turnNumber: number): React.ReactElement => {
    const detail = teamDetails?.get(team.teamId)
    // A new turn, or the team's picture and associations replacing its
    // manager line, cross-fades the row in place: one row high either way.
    return (
      <StateCrossFade
        id={[
          turnNumber,
          team.teamId,
          detail == null ? 'manager' : 'choices'
        ].join(':')}
      >
        {turnRowBody(team, detail)}
      </StateCrossFade>
    )
  }
  const turnRowBody = (
    team: DraftTeam,
    detail: { imageUrl: string | null; associations: string } | undefined
  ): React.ReactElement => {
    return (
      <ListRow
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
  // What the screen's body shows: the board or one of its pages. A change
  // cross-fades the body as one view.
  let body: string
  if (recordId == null) {
    body = 'list'
    content = (
      <ScrollView contentContainerStyle={{ gap: 12 }}>
        <UmpireHeading>Draft</UmpireHeading>
        <StateCrossFade
          id={
            list == null
              ? 'loading' + error
              : list.drafts.length === 0
                ? 'none'
                : 'list'
          }
        >
          <View style={{ gap: 12 }}>
            {list == null ? (
              <Text style={s.hint}>
                {error === '' ? 'Loading drafts…' : ''}
              </Text>
            ) : (
              <>
                {list.season != null && (
                  <Text style={s.hint}>{list.season.name}</Text>
                )}
                {list.canAdmin && list.season != null && (
                  <Button
                    label="Create draft"
                    onPress={() => {
                      setError('')
                      setCreate({
                        id: randomUuid(),
                        name: '',
                        pickOrder: 'snake',
                        season: list.season!
                      })
                    }}
                  />
                )}
                {list.drafts.length === 0 ? (
                  <Text style={s.hint}>No drafts yet.</Text>
                ) : (
                  <ListCard>
                    {list.drafts.map(d => (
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
                )}
              </>
            )}
          </View>
        </StateCrossFade>
      </ScrollView>
    )
  } else if (board == null) {
    body = 'loading'
    content = <Text style={s.hint}>{error === '' ? 'Loading draft…' : ''}</Text>
  } else if (
    (section === 'teams' || section === 'players') &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    const team = section === 'teams'
    body = section
    searchPane = !searchFieldOnTop()
    content = (
      <PoolSearch
        key={JSON.stringify([userId, leagueId, recordId, section])}
        client={client}
        leagueId={leagueId}
        seasonId={board.season.id}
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
              ...added.map(addedTeam)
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
    section === 'division' &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    body = section
    content = (
      <DraftDivisionPicker
        key={JSON.stringify([userId, leagueId, recordId])}
        client={client}
        leagueId={leagueId}
        board={board}
        onAdd={async division => {
          const held = new Set(board.teams.map(t => t.teamId))
          try {
            await api.setup(
              leagueId,
              board.id,
              board.version,
              'teams',
              // Those in the draft keep their places.
              teamsData([
                ...board.teams,
                ...division.teams.filter(t => !held.has(t.id)).map(addedTeam)
              ])
            )
          } catch (e) {
            // Somebody else changed it: the next press has its new version.
            await load().catch(() => undefined)
            throw e
          }
          // They are added: a read that fails now is the page's own error.
          await load().catch(fail)
        }}
        onBack={() => {
          setSection(null)
        }}
      />
    )
  } else if (
    section === 'season' &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    body = section
    content = (
      <SeasonPoolPicker
        key={JSON.stringify([userId, leagueId, recordId])}
        client={client}
        seasonId={board.season.id}
        offer={{ forDraft: board.id }}
        onAdd={async choice => {
          try {
            await api.setup(
              leagueId,
              board.id,
              board.version,
              'addFromSeason',
              {
                ...choice
              }
            )
          } catch (e) {
            // Somebody else changed it: the next try has its new version.
            await load().catch(() => undefined)
            throw e
          }
          // They are added: a read that fails now is the page's own error.
          await load().catch(fail)
        }}
        onBack={() => {
          setSection(null)
        }}
      />
    )
  } else if (
    section === 'import' &&
    board.canAdmin &&
    board.state === 'setup'
  ) {
    body = section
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
    body = section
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
    body = section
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
    body = 'board'
    searchPane = !searchFieldOnTop()
    const hasCutoff = board.canAdmin && board.seasonYear != null
    const steps = stepNumbers([
      ...(hasCutoff ? (['cutoff'] as const) : []),
      'players',
      'teams',
      'order'
    ] as const)
    // A step whose number changes, as the cutoff comes or goes, cross-fades.
    const stepHeader = (
      step: number | undefined,
      title: string
    ): React.ReactElement => (
      <StateCrossFade id={title + ':' + step}>
        <StepHeader step={step} title={title} />
      </StateCrossFade>
    )
    // Pick order as a settings row: the choice at its right while the draft
    // is set up, and the order alone, as a label and its value, otherwise.
    const pickOrderCard = (
      <ListCard>
        {board.state === 'setup' && board.canAdmin ? (
          <SettingSegmentRow
            label="Pick order"
            options={[
              { id: 'snake', label: pickOrderLabels.snake },
              { id: 'round_robin', label: pickOrderLabels.round_robin }
            ]}
            selected={board.pickOrder}
            disabled={busy}
            onSelect={pickOrder => {
              if (pickOrder === board.pickOrder) return
              run(async () => {
                await setup('pickOrder', { pickOrder })
              })
            }}
          />
        ) : (
          <PickOrderRow pickOrder={board.pickOrder} />
        )}
      </ListCard>
    )
    const started = board.state !== 'setup'
    // The order preview's turns, which change with the pick order and the
    // teams; its text cross-fades when they do.
    const preview = Array.from(
      { length: Math.min(board.players.length, board.teams.length * 2) },
      (_, i) => teamOnTurn(board.teams, i, board.pickOrder)!
    )
    const commandsShown = board.canAdmin && started
    const undoShown = accepted.length > 0 && board.state !== 'published'
    const pauseOrResume =
      board.state === 'live'
        ? command('Pause draft', 'pause')
        : board.state === 'paused'
          ? command('Resume draft', 'resume')
          : null
    const lastCommand =
      board.state === 'live' || board.state === 'paused' ? (
        command('Finish draft', 'finish')
      ) : board.state === 'finished' ? (
        <Button
          testID="draft-review-publication"
          label="Review publication"
          onPress={() => {
            setSection('publish')
          }}
        />
      ) : board.state === 'published' ? (
        <Button
          testID="draft-family-announcements"
          label="Family announcements"
          onPress={() => {
            setSection('announce')
          }}
        />
      ) : null
    // With motion on, a command that comes or goes fades and the others slide
    // beside it; under Reduce Motion none slides: the row cross-fades whole.
    const eases = motion.reducedMotion ? undefined : motion
    const yourTurn = board.state === 'live' && currentTeam?.managerId === userId
    const counts = `${remaining} available · ${accepted.length} picked`
    content = (
      <View style={{ flex: 1 }}>
        <RosterPageScrollView
          page={page}
          testID="draft-page"
          onScroll={event => {
            poolPlace.handleScroll(event)
            historyPlace.handleScroll(event)
          }}
          onScrollBeginDrag={search.handleScrollBeginDrag}
          keyboardShouldPersistTaps="handled"
          style={{ marginLeft: -side.left, marginRight: -beside }}
          contentContainerStyle={{
            gap: theme.rem(0.7),
            paddingLeft: side.left,
            paddingRight: beside
          }}
        >
          <UmpireHeading>{board.name}</UmpireHeading>
          <StateCrossFade id={board.state}>
            <Text style={s.hint}>
              {board.season.name} · {board.state}
            </Text>
          </StateCrossFade>
          {/* Each line fades with its height, so its last words, or the
              advisory's Review buttons, are never cut off whole. */}
          <Expanding
            testID="draft-mapping-warning"
            gentle
            open={(board.mappingWarnings ?? []).length > 0}
            gap={columnGap}
          >
            <Text style={s.error}>
              Review rating mappings. Source fields changed and are shown in
              their original columns. {board.mappingWarnings?.join(', ')}
            </Text>
          </Expanding>
          <Expanding
            testID="draft-missing-team"
            gentle
            open={board.teams.some(t => t.affiliated === false)}
            gap={columnGap}
          >
            <Text style={s.error}>
              A participating team has left this league or season. Review the
              team order and its picks.
            </Text>
          </Expanding>
          <Expanding
            testID="draft-advisory"
            gentle
            open={advisory != null}
            resize
            gap={columnGap}
          >
            <View
              style={{
                backgroundColor: theme.cardBackgroundColor,
                padding: theme.rem(0.65),
                borderColor: theme.defaultBorderColor,
                borderWidth: 1,
                borderRadius: theme.rem(theme.radiusRem)
              }}
            >
              {/* New words of another length ease the Review buttons below. */}
              <Expanding open resize>
                <StateCrossFade id={advisory ?? ''}>
                  <Text style={s.text}>{advisory}</Text>
                </StateCrossFade>
              </Expanding>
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
          </Expanding>
          {/* Start draft swaps the setup for the turn, the commands and the
              card, both on one clock; the pool below moves in flow. */}
          <Expanding
            testID="draft-setup-block"
            open={!started}
            ms={swapMs}
            gentle
            gap={columnGap}
          >
            <View style={{ gap: columnGap }}>
              <Expanding
                testID="draft-cutoff-step"
                open={hasCutoff}
                gentle
                gap={columnGap}
              >
                <View style={{ gap: columnGap }}>
                  <StepHeader
                    step={steps.cutoff}
                    title="Choose league age cutoff (optional)"
                  />
                  <ListCard>
                    <CutoffRow
                      client={client}
                      leagueId={leagueId}
                      board={board}
                      onChanged={load}
                    />
                  </ListCard>
                </View>
              </Expanding>
              {stepHeader(steps.players, 'Choose players')}
              <DraftSourceSummary
                board={board}
                actions={
                  // A list, not a fragment: the card divides its rows.
                  board.canAdmin && [
                    <ListRow
                      key="season"
                      title="Add players from the season"
                      titleNumberOfLines={2}
                      onPress={() => {
                        setSection('season')
                      }}
                    />,
                    <ListRow
                      key="import"
                      title="Add players from assessments"
                      titleNumberOfLines={2}
                      onPress={() => {
                        setSection('import')
                      }}
                    />,
                    <ListRow
                      key="players"
                      title="Add player manually"
                      titleNumberOfLines={2}
                      onPress={() => {
                        setSection('players')
                      }}
                    />,
                    board.metrics.length > 0 && (
                      <ListRow
                        key="metrics"
                        title="Map rating columns"
                        titleNumberOfLines={2}
                        onPress={() => {
                          setSection('metrics')
                        }}
                      />
                    )
                  ]
                }
              />
              {stepHeader(steps.teams, 'Select teams and order')}
              {board.canAdmin && (
                <ListCard>
                  <ListRow
                    title="Add teams from division"
                    titleNumberOfLines={2}
                    onPress={() => {
                      setSection('division')
                    }}
                  />
                  <ListRow
                    title="Add teams"
                    onPress={() => {
                      setSection('teams')
                    }}
                  />
                </ListCard>
              )}
              {/* The last team taken out collapses the order, its headings
                  and its card with it. */}
              <Expanding
                testID="draft-team-order-block"
                open={board.teams.length > 0}
                gentleClose
                gap={columnGap}
              >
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
                          teamsData(remaining)
                        )
                        if (current()) await load()
                      }
                    })
                  }}
                />
              </Expanding>
              {stepHeader(steps.order, 'Select pick order')}
              {pickOrderCard}
              <Expanding
                testID="draft-order-preview"
                open={board.teams.length > 0}
                resize
                gap={columnGap}
              >
                <StateCrossFade
                  id={[
                    board.pickOrder,
                    preview.length,
                    ...board.teams.map(t => t.teamId)
                  ].join(':')}
                >
                  <Text style={s.hint}>
                    {preview.map(t => t.name).join(' → ')}
                  </Text>
                </StateCrossFade>
              </Expanding>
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
            </View>
          </Expanding>
          <Expanding
            testID="draft-started-block"
            open={started}
            ms={swapMs}
            gentle
            gap={columnGap}
          >
            <View style={{ gap: columnGap }}>
              {/* The turn: it collapses when the draft finishes, fading
                  from the first frame while its height eases in and out,
                  so the next team's row at its bottom is faint before the
                  closing height clips it. */}
              <Expanding
                testID="draft-turn-block"
                open={currentTeam != null}
                gentleClose
                gap={columnGap}
              >
                {currentTeam != null && (
                  <View style={{ gap: columnGap }}>
                    <StateCrossFade
                      id={
                        'current:' +
                        accepted.length +
                        (yourTurn ? ':yours' : '')
                      }
                    >
                      <Text style={[s.text, s.tableHeading]}>
                        Current pick · #{accepted.length + 1}
                        {yourTurn ? ' · Your turn' : ''}
                      </Text>
                    </StateCrossFade>
                    <ListCard>{turnRow(currentTeam, accepted.length)}</ListCard>
                    {/* Final pick and the next team swap on one clock. */}
                    <Expanding
                      testID="draft-final-pick"
                      open={followingTeam == null}
                      ms={swapMs}
                      gap={columnGap}
                    >
                      <Text style={s.hint}>Final pick</Text>
                    </Expanding>
                    <Expanding
                      testID="draft-next-team"
                      open={followingTeam != null}
                      ms={swapMs}
                      gap={columnGap}
                    >
                      {followingTeam != null && (
                        <View style={{ gap: columnGap }}>
                          <StateCrossFade id={'next:' + accepted.length}>
                            <Text style={[s.text, s.tableHeading]}>
                              Next team: Round{' '}
                              {Math.floor(
                                (accepted.length + 1) / board.teams.length
                              ) + 1}{' '}
                              Pick #{accepted.length + 2}
                            </Text>
                          </StateCrossFade>
                          <ListCard>
                            {turnRow(followingTeam, accepted.length + 1)}
                          </ListCard>
                        </View>
                      )}
                    </Expanding>
                  </View>
                )}
              </Expanding>
              {/* The commands wrap: a change of their line count eases what
                  lies below. As the turn above them collapses, they grow as
                  gently as it does, so their bottom only moves up. */}
              <Expanding
                testID="draft-commands"
                open={commandsShown}
                resize={currentTeam == null ? 'gentle' : true}
                gap={columnGap}
              >
                <StateCrossFade
                  id={
                    eases != null ? 'commands' : board.state + ':' + undoShown
                  }
                >
                  <View style={s.row}>
                    {undoShown && (
                      <Animated.View
                        key="undo"
                        entering={eases?.entering}
                        exiting={eases?.exiting}
                      >
                        {command('Undo latest pick', 'undo')}
                      </Animated.View>
                    )}
                    {pauseOrResume != null && (
                      <Animated.View
                        key={'pause:' + board.state}
                        entering={eases?.entering}
                        exiting={eases?.exiting}
                        layout={eases?.layout}
                      >
                        {pauseOrResume}
                      </Animated.View>
                    )}
                    {lastCommand != null && (
                      <Animated.View
                        key={
                          'end:' +
                          (board.state === 'paused' ? 'live' : board.state)
                        }
                        entering={eases?.entering}
                        exiting={eases?.exiting}
                        layout={eases?.layout}
                      >
                        {lastCommand}
                      </Animated.View>
                    )}
                  </View>
                </StateCrossFade>
              </Expanding>
            </View>
          </Expanding>
          <Expanding
            open={turn?.mayPick === true}
            gap={columnGap}
            testID="draft-your-turn-motion"
          >
            <YourTurnCard />
          </Expanding>
          <StateCrossFade id={String(board.players.length)}>
            <Text style={[s.text, s.tableHeading]}>
              Draft pool · {board.players.length}
            </Text>
          </StateCrossFade>
          <Expanding
            testID="draft-counts"
            open={started}
            ms={swapMs}
            gap={columnGap}
          >
            <StateCrossFade id={counts}>
              <Text style={s.hint}>{counts}</Text>
            </StateCrossFade>
          </Expanding>
          {search.inline}
          {/* The pool stays where it is while the swap above it eases. */}
          <View ref={poolAnchor} onLayout={poolPlace.handleLayout}>
            <DraftPool
              key={JSON.stringify([board.id, userId])}
              board={board}
              place={poolPlace.place}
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
                turn?.mayPick === true && currentTeam != null
                  ? p => {
                      setPick({
                        pickId: randomUuid(),
                        version: board.version,
                        teamId: currentTeam.teamId,
                        playerId: p.userId,
                        name: p.name,
                        proxy: turn.proxy
                      })
                    }
                  : undefined
              }
            />
          </View>
          <Expanding
            ref={historyBlock}
            testID="draft-pick-history"
            open={accepted.length > 0}
            gap={columnGap}
            solid
            onLayout={historyPlace.handleLayout}
          >
            <PickHistory
              key={board.id}
              board={board}
              place={historyPlace.place}
              kept={picksShown}
            />
          </Expanding>
          <Expanding
            testID="draft-settings"
            open={started}
            ms={swapMs}
            gap={columnGap}
          >
            <DraftSettings
              client={client}
              leagueId={leagueId}
              board={board}
              onChanged={load}
              onOpenTeam={onOpenTeam}
            />
          </Expanding>
          {search.clearance}
        </RosterPageScrollView>
        {search.dock}
      </View>
    )
  }
  // A page's search keeps the keyboard up while the page fades out; once
  // the faded page goes, Android would hand its focus, and the keyboard, to
  // the board's search. Coming back to the board or the list puts the
  // keyboard away first (a page that focuses its own field is left alone).
  const backHome = body === 'board' || body === 'list'
  useEffect(() => {
    if (backHome) Keyboard.dismiss()
  }, [body, backHome])
  return (
    <Screen
      scroll={false}
      contentStyle={{
        flex: 1,
        gap: theme.rem(0.6),
        ...(searchPane && { paddingBottom: 0 })
      }}
    >
      {/* Collapses gently, so Refresh at its foot fades with the error
          rather than being clipped off at full opacity. */}
      <Expanding
        testID="draft-error"
        open={error !== ''}
        gap={theme.rem(0.6)}
        gentleClose
      >
        <View>
          <Text style={s.error}>{error}</Text>
          <Button
            compact
            label="Refresh"
            kind="text"
            onPress={() => {
              run(async () => {
                await load()
              })
            }}
          />
        </View>
      </Expanding>
      <StateCrossFade
        id={body}
        fill
        glass
        layerTestID={id => 'draft-body-' + id}
      >
        {content}
      </StateCrossFade>
      {removal.sheet}
      {recordId == null && (
        <PickerDialog
          visible={createOpen}
          onClose={() => {
            if (saving.current) return
            setCreate(null)
          }}
        >
          {shownCreate != null && (
            <View testID="draft-create-form">
              <DialogStack>
                <UmpireHeading>Create draft</UmpireHeading>
                <Text style={s.hint}>{shownCreate.season.name}</Text>
                <TextField
                  label="Draft name"
                  value={shownCreate.name}
                  onChangeText={name => {
                    if (create != null) setCreate({ ...create, name })
                  }}
                />
                <Expanding
                  testID="draft-dialog-error"
                  open={error !== ''}
                  gap={theme.rem(1)}
                >
                  <Text accessibilityRole="alert" style={s.error}>
                    {error}
                  </Text>
                </Expanding>
                <Button
                  label="Create"
                  disabled={shownCreate.name.trim() === ''}
                  busy={busy}
                  onPress={() => {
                    const { id, name, season, pickOrder } = shownCreate
                    run(async () => {
                      const r = await api.create(
                        leagueId,
                        id,
                        name,
                        season.id,
                        pickOrder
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
            </View>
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
              <Expanding
                testID="draft-dialog-error"
                open={error !== ''}
                gap={theme.rem(1)}
              >
                <Text accessibilityRole="alert" style={s.error}>
                  {error}
                </Text>
              </Expanding>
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
      {recordId != null && (
        <PickerDialog
          visible={pick != null}
          onClose={() => {
            if (!saving.current) setPick(null)
          }}
        >
          {shownPick != null && dialogBoard != null && (
            <DialogStack>
              <View style={{ gap: theme.rem(0.35) }}>
                <UmpireHeading>Confirm pick</UmpireHeading>
                <Text style={s.text}>
                  {
                    dialogBoard.teams.find(t => t.teamId === shownPick.teamId)
                      ?.name
                  }{' '}
                  selects {shownPick.name}.
                </Text>
                {/* Another administrator's change rewords it in place. */}
                <Expanding open resize>
                  <StateCrossFade id={pickWords}>
                    <Text style={s.text}>{pickWords}</Text>
                  </StateCrossFade>
                </Expanding>
              </View>
              {shownPick.proxy && (
                <Text style={s.hint}>
                  Confirm as the league administrator on this team’s behalf.
                </Text>
              )}
              <Expanding
                testID="draft-dialog-error"
                open={error !== ''}
                gap={theme.rem(1)}
              >
                <Text accessibilityRole="alert" style={s.error}>
                  {error}
                </Text>
              </Expanding>
              <View style={{ gap: theme.rem(0.25) }}>
                <Button
                  testID="draft-confirm-pick"
                  label={
                    shownPick.proxy ? 'Confirm proxy pick' : 'Confirm pick'
                  }
                  busy={busy}
                  onPress={() => {
                    run(async () => {
                      await api.pick(leagueId, dialogBoard.id, shownPick)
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
      {recordId != null && (
        <PickerDialog
          visible={control != null}
          onClose={() => {
            if (!saving.current) setControl(null)
          }}
        >
          {shownControl != null && dialogBoard != null && (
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
                  {dialogBoard.players.length -
                    new Set(accepted.map(p => p.playerId)).size -
                    (dialogBoard.unavailablePlayerIds?.length ?? 0)}{' '}
                  players remain available.
                </Text>
              )}
              <Expanding
                testID="draft-dialog-error"
                open={error !== ''}
                gap={theme.rem(1)}
              >
                <Text accessibilityRole="alert" style={s.error}>
                  {error}
                </Text>
              </Expanding>
              <View style={{ gap: theme.rem(0.25) }}>
                <Button
                  label={'Confirm ' + shownControl.action}
                  busy={busy}
                  onPress={() => {
                    run(async () => {
                      await api.state(
                        leagueId,
                        dialogBoard.id,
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
 * On the web, when the draft starts (here or from another admin), keeps
 * `anchor` where it is in the page's viewport for `ms` (`holdScrollAnchor`):
 * the setup that collapses above it is taller than the started board that
 * grows in its place, and a page scrolled down to Start draft would
 * otherwise have the browser clamp its scroll offset frame by frame, moving
 * everything shown the wrong way while the two ease. With the anchor held,
 * the setup closes down onto the started board, which opens up from the
 * pool, and the pool stays put; a page scrolled less far than the swap
 * takes from above splits it, the pool rising as the setup comes down, on
 * the swap's curve. A phone's scroll view keeps its offset as it did:
 * nothing changes there.
 */
function useSwapAnchor(
  page: RosterPageScroll,
  anchor: React.RefObject<React.ComponentRef<typeof View> | null>,
  started: boolean | undefined,
  ms: number
): void {
  const was = useRef(started)
  const release = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    const before = was.current
    was.current = started
    if (
      Platform.OS !== 'web' ||
      before === undefined ||
      started === undefined ||
      before === started ||
      typeof ResizeObserver === 'undefined'
    )
      return
    const view = page.scrollProps.ref.current as unknown as {
      getScrollableNode?: () => HTMLElement | null
    } | null
    const scroller = view?.getScrollableNode?.() ?? null
    const node = anchor.current as unknown as HTMLElement | null
    if (scroller == null || node == null) return
    // What the swap will take from above the pool: the setup as it is drawn,
    // less what grows in for it, each laid out at its own height already.
    const height = (id: string, inner: boolean): number => {
      const block = scroller.querySelector(`[data-testid="${id}"]`)
      const box = inner ? block?.firstElementChild : block
      return box?.getBoundingClientRect().height ?? 0
    }
    const loss = started
      ? height('draft-setup-block', false) -
        height('draft-started-block', true) -
        height('draft-your-turn-motion', true) -
        height('draft-counts', true)
      : 0
    release.current?.()
    release.current = holdScrollAnchor(
      scroller,
      node,
      { ms, share: anchorShare(scroller.scrollTop, loss) },
      onResize => {
        const observer = new ResizeObserver(onResize)
        return {
          observe: target => {
            observer.observe(target as Element)
          },
          disconnect: () => {
            observer.disconnect()
          }
        }
      },
      (run, after) => {
        const timer = setTimeout(run, after)
        return () => {
          clearTimeout(timer)
        }
      }
    )
    // Only the draft starting (or going back to its setup) holds the anchor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started])
  useEffect(
    () => () => {
      release.current?.()
    },
    []
  )
}

/** One sweep of the card's light, and the pause before the next. */
const SWEEP_MS = 1600
const SWEEP_PAUSE_MS = 500

/**
 * The call to pick, for whoever may pick on this turn: an orange card whose
 * light sweeps left to right, over and over, until the turn moves on. The
 * sweep runs on the UI thread, one pass at a time and only while the card is
 * on screen, as `UndoTicker`'s does: before each pass the card looks where
 * it is, so none runs with the page scrolled past it or another screen over
 * it. It stops when the card goes, and stays still under Reduce Motion.
 */
export function YourTurnCard(): React.ReactElement {
  const theme = useTheme()
  const { reducedMotion } = useStateMotion()
  const [width, setWidth] = useState(0)
  const sweep = useSharedValue(0)
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const shown = useSceneShown()
  useEffect(() => {
    if (reducedMotion || !shown) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const swept = (): void => {
      if (!stopped) timer = setTimeout(look, SWEEP_PAUSE_MS)
    }
    const look = (): void => {
      card.current?.measureInWindow((x, y, boxWidth, boxHeight) => {
        if (stopped) return
        const box = { x, y, width: boxWidth, height: boxHeight }
        if (!inWindow(box, Dimensions.get('window'))) {
          swept()
          return
        }
        sweep.value = 0
        sweep.value = withTiming(
          1,
          {
            duration: SWEEP_MS,
            easing: Easing.inOut(Easing.quad),
            // Reduce Motion is read above; the sweep never asks the system.
            reduceMotion: ReduceMotion.Never
          },
          finished => {
            'worklet'
            if (finished === true) scheduleOnRN(swept)
          }
        )
      })
    }
    look()
    return () => {
      stopped = true
      clearTimeout(timer)
      cancelAnimation(sweep)
      sweep.value = 0
    }
  }, [reducedMotion, shown, sweep])
  const band = Math.max(80, width * 0.35)
  const sweeping = useAnimatedStyle(
    () => ({
      transform: [{ translateX: -band + sweep.value * (width + band) }]
    }),
    [band, width]
  )
  return (
    <View
      ref={card}
      testID="draft-your-turn"
      accessibilityRole="alert"
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
      style={{
        backgroundColor: theme.turnCallColor,
        borderRadius: theme.rem(theme.radiusRem),
        paddingVertical: theme.rem(0.9),
        paddingHorizontal: theme.rem(1),
        overflow: 'hidden'
      }}
    >
      {width > 0 && !reducedMotion && (
        <Animated.View
          testID="draft-your-turn-sweep"
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: 0,
              width: band,
              flexDirection: 'row'
            },
            sweeping
          ]}
        >
          {Array.from({ length: 24 }, (_, at) =>
            // A soft bell of light, brightest at its middle.
            Number(
              (0.26 * Math.sin((Math.PI * (at + 0.5)) / 24) ** 2).toFixed(3)
            )
          ).map((alpha, at) => (
            <View
              key={at}
              style={{
                flex: 1,
                backgroundColor: theme.turnCallTextColor,
                opacity: alpha
              }}
            />
          ))}
        </Animated.View>
      )}
      <Text
        style={{
          color: theme.turnCallTextColor,
          fontFamily: theme.semiBoldTextFont,
          fontSize: theme.rem(1.125),
          fontWeight: '600'
        }}
      >
        Your turn to pick.
      </Text>
      <Text
        style={{
          color: theme.turnCallTextColor,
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

/** The league's age cutoff, as league settings draws it. */
function CutoffRow({
  client,
  leagueId,
  board,
  onChanged
}: {
  client: TeamStationClient
  leagueId: string
  board: DraftBoard
  /** Reads the board again, once the cutoff is saved. */
  onChanged: () => Promise<void>
}): React.ReactElement | null {
  if (!board.canAdmin || board.seasonYear == null) return null
  return (
    <LeagueAgeCutoffRow
      value={board.leagueAgeCutoff ?? null}
      suggestedYear={board.seasonYear}
      onSave={async leagueAgeCutoff => {
        await client.updateGroup(
          { kind: 'league', id: leagueId },
          { leagueAgeCutoff }
        )
        await onChanged()
      }}
    />
  )
}

/** The pick order alone, as a label and its value. */
function PickOrderRow({
  pickOrder
}: {
  pickOrder: DraftPickOrder
}): React.ReactElement {
  const s = useUmpireStyles()
  return (
    <ListRow
      title="Pick order"
      keepTitle
      end={
        <Text style={[s.text, { marginLeft: 'auto' }]}>
          {pickOrderLabels[pickOrder]}
        </Text>
      }
    />
  )
}

/** The pill that lists every team's picks. */
const ALL_PICKS = 'all'

/** The team whose picks were last chosen in each draft, by the draft's id. */
type PicksShown = Record<string, string | undefined>

/**
 * The picks that stand, latest first: everybody's, or one team's. Drawn again
 * only for a new board or another pill, not for each letter of a search or a
 * dialog, and only near the screen: it grows to the whole pool.
 */
const PickHistory = React.memo(function PickHistory({
  board,
  place,
  kept
}: {
  board: DraftBoard
  /** Where the page stands over the section. */
  place: PagePlace
  /** Holds the choice while the section is gone, as with no pick standing. */
  kept: React.RefObject<PicksShown>
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [chosen, setChosen] = useState(kept.current[board.id] ?? ALL_PICKS)
  const choose = useCallback(
    (id: string): void => {
      kept.current[board.id] = id
      setChosen(id)
    },
    [kept, board.id]
  )
  const players = new Map(board.players.map(p => [p.userId, p.name]))
  const teams = new Map(board.teams.map(t => [t.teamId, t.name]))
  // A team that leaves the draft takes its pill with it.
  const left = chosen !== ALL_PICKS && !teams.has(chosen)
  useEffect(() => {
    if (left) choose(ALL_PICKS)
  }, [left, choose])
  const shown = left ? ALL_PICKS : chosen
  const picks = board.picks
    .filter(
      p => p.undoneAt == null && (shown === ALL_PICKS || p.teamId === shown)
    )
    .reverse()
  const listKey = shown + (picks.length === 0 ? ':none' : '')
  return (
    <View style={{ gap: theme.rem(0.7) }}>
      <Text style={[s.text, s.tableHeading]}>Pick history</Text>
      {/* Outside the lists' cross-fade: its glass is never drawn faint. */}
      <PillTabs
        accessibilityLabel="Picks shown"
        stacked
        tabs={[
          { id: ALL_PICKS, label: 'All' },
          ...board.teams.map(t => ({ id: t.teamId, label: t.name }))
        ]}
        selected={shown}
        onSelect={choose}
      />
      {/* Another list eases the height once; a pick or an undo in the one
          shown moves its own row, and the wrapper with it. */}
      <Expanding testID="draft-picks-shown" open resize resizeOn={listKey}>
        <StateCrossFade id={listKey}>
          {picks.length === 0 ? (
            <Text style={s.hint}>No picks yet.</Text>
          ) : (
            <MotionListCard
              testID="draft-pick-history-rows"
              rests
              near={{
                place,
                rowHeight: theme.rem(shown === ALL_PICKS ? 4 : 3)
              }}
            >
              {picks.map(p => (
                <ListRow
                  key={p.id}
                  title={p.turn + '. ' + (players.get(p.playerId) ?? 'Player')}
                  subtitle={
                    shown === ALL_PICKS ? teams.get(p.teamId) : undefined
                  }
                  detail={
                    p.proxy
                      ? 'Confirmed by admin proxy'
                      : 'Confirmed by Manager/Head Coach'
                  }
                />
              ))}
            </MotionListCard>
          )}
        </StateCrossFade>
      </Expanding>
    </View>
  )
})

/** What a started draft was set up with; drawn again as `PickHistory` is. */
const DraftSettings = React.memo(function DraftSettings({
  client,
  leagueId,
  board,
  onChanged,
  onOpenTeam
}: {
  client: TeamStationClient
  leagueId: string
  board: DraftBoard
  onChanged: () => Promise<void>
  onOpenTeam?: (teamId: string, name: string) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  return (
    <View style={{ gap: theme.rem(0.7) }}>
      <Text style={[s.text, s.tableHeading]}>Draft settings</Text>
      <DraftSourceSummary
        board={board}
        leading={
          board.canAdmin && board.seasonYear != null ? (
            <CutoffRow
              client={client}
              leagueId={leagueId}
              board={board}
              onChanged={onChanged}
            />
          ) : null
        }
      />
      <DraftTeamOrder
        teams={board.teams}
        editable={false}
        busy={false}
        onOpenTeam={onOpenTeam}
        onChange={() => undefined}
        onRemove={() => undefined}
      />
      <ListCard>
        <PickOrderRow pickOrder={board.pickOrder} />
      </ListCard>
    </View>
  )
})
