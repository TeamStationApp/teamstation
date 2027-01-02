import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  type ScrollView,
  Switch,
  Text,
  View
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  rankedFields,
  type RankKind
} from '../../common/autoScheduler/fieldRanks'
import { overGames } from '../../common/autoScheduler/groups'
import {
  DOUBLEHEADERS,
  doubleheadersLabel,
  type GameWeekPart,
  liveFieldIds,
  type ScheduleSettings,
  type ScheduleSetup,
  type ScheduleSetupChoice,
  selectedFields,
  type SetupDivision,
  type SetupField
} from '../../common/divisionScheduling'
import { HttpError } from '../../common/errors'
import { viewerTimezone } from '../../common/eventTime'
import { gameCalendarDay } from '../../common/gameTime'
import { isRecord } from '../../common/groupCreation'
import { hasPracticeDates } from '../../common/practiceSettings'
import {
  type GameToReschedule,
  type LatestPreview,
  playingGroups,
  type PreviewRequest,
  type PreviewRun,
  rescheduleReasonLabel
} from '../../common/schedulePreviews'
import {
  buildable,
  type SchedulingCheck,
  schedulingChecks
} from '../../common/schedulingChecks'
import { readEverySeason, type SeasonSummary } from '../../common/seasons'
import { FIELD_SIZES, fieldSizeLabel } from '../../common/venues'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  StepHeader,
  stepNumbers,
  useBreakpoint,
  usePaneWidth
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { EasedHolds } from '../components/EasedHolds'
import { FieldRowsCard } from '../components/FieldRowsCard'
import type { NumberColumn } from '../components/GridNumberCell'
import { InPlaceFade } from '../components/InPlaceFade'
import { Moved, MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { ControlsBusy } from '../components/RemoveText'
import { Reveal, useLeaving } from '../components/Reveal'
import { scrollPageToKeyboard } from '../components/revealAboveKeyboard'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { useScheduleBuild } from '../components/ScheduleBuildModal'
import type { SpreadsheetHandle } from '../components/SpreadsheetTable'
import { useMotionPreference } from '../components/useMotionPreference'
import { WarningCard, WarningLines } from '../components/WarningLines'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { edgeMarginRem } from '../layout/margins'
import { useInsets } from '../platform/safeArea'
import {
  changeRunGroup,
  changeRunSetup,
  clearRunLeft,
  type GroupSettings,
  readRunLeagues,
  readSchedulerRun,
  removeRunLeague,
  runGroupsSettled,
  type RunLeague,
  type RunState,
  schedulerRun,
  seasonToRun,
  setRunCountInBoth,
  useSchedulerRun
} from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { AddedLeagues } from './AddedLeagues'
import {
  DivisionScheduleGrid,
  type DivisionScheduleGridHandle,
  type GridColumn
} from './DivisionScheduleGrid'
import { fieldRanksSettled } from './fieldRankWrites'
import { GroupScheduleTable, type ScheduledGroup } from './GroupScheduleTable'
import {
  InterleagueGamesTable,
  interleagueGroups,
  leagueLines,
  useInterleagueView
} from './InterleagueGamesTable'
import { NeedsSeason } from './NeedsSeason'
import {
  everyPracticeSettingsSettled,
  practiceSettingsSettled,
  waitForPracticeSettings
} from './practiceSettingsWrites'
import { ScheduleClearSheet } from './ScheduleClearSheet'
import { gameTimeLabel } from './SchedulePreviewScreen'
import {
  changesNotSent,
  ScheduleSendSheet,
  type SendDivision
} from './ScheduleSendSheet'
import { divisionCount } from './SeasonPickScreen'

const BUILT_AT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
})
const PUBLISHED_ON = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric'
})

/**
 * When the league's previous preview was made, in the viewer's time:
 * "Built Mar 2, 3:15 PM", or "Published Mar 2" once it is published.
 */
export function latestLabel(latest: LatestPreview): string {
  return latest.status === 'published' && latest.publishedAt != null
    ? `Published ${PUBLISHED_ON.format(new Date(latest.publishedAt))}`
    : `Built ${BUILT_AT.format(new Date(latest.createdAt))}`
}

/** The screen's steps, which it always shows. */
const STEPS = stepNumbers([
  'leagues',
  'seasons',
  'fields',
  'groups',
  'groupConstraints',
  'interleague',
  'divisions',
  'gameRanks',
  'practiceRanks',
  'other'
])

/** What a league's priority table holds: "5 divisions · 3 fields". */
export function ranksLabel(
  { divisions, fields }: ScheduleSetup,
  kind: RankKind
): string {
  const count = (number: number, noun: string): string =>
    `${number} ${noun}${number === 1 ? '' : 's'}`
  return `${count(divisions.length, 'division')} · ${count(rankedFields(divisions, fields, kind).length, 'field')}`
}

/** One league of the run, as each step lists it. */
interface RunRow {
  id: string
  name: string
  imageUrl: string | null
  /** "Spring 2027 · 3 divisions"; empty until they are read. */
  season: string
  /** "4 fields"; empty until they are read. */
  fields: string
  /** Whether its season is the run's to choose. */
  added: boolean
  /** Its season's setup; none until it is read. */
  setup?: ScheduleSetup
  /** Why it could not be read; empty when it was. */
  error: string
}

function seasonLine(
  seasons: readonly SeasonSummary[] | undefined,
  seasonId: string | undefined,
  setup: ScheduleSetup | undefined
): string {
  return [
    seasons?.find(season => season.id === seasonId)?.name,
    ...(setup == null ? [] : [divisionCount(setup.divisions.length)])
  ]
    .filter(Boolean)
    .join(' · ')
}

function fieldLine(setup: ScheduleSetup | undefined): string {
  if (setup == null) return ''
  const count = setup.fields.filter(field => !field.deleted).length
  return `${count} field${count === 1 ? '' : 's'}`
}

function addedRow(league: RunLeague): RunRow {
  return {
    id: league.leagueId,
    name: league.name,
    imageUrl: league.imageUrl,
    season:
      league.error === ''
        ? seasonLine(league.seasons, league.seasonId, league.setup)
        : league.error,
    fields: fieldLine(league.setup),
    added: true,
    setup: league.setup,
    error: league.error
  }
}

/** The run's chosen divisions, in the league's order. */
export function chosenDivisions(setup: ScheduleSetup): SetupDivision[] {
  return setup.divisions.filter(division =>
    setup.divisionIds.includes(division.id)
  )
}

/** A division as the checks and the group table name it in a run. */
interface RunDivision {
  leagueId: string
  /** Its name, with its league's where the run has several. */
  name: string
  division: SetupDivision
}

/** Every division of the run's seasons, by id. */
function runDivisions(rows: readonly RunRow[]): Map<string, RunDivision> {
  return new Map(
    rows.flatMap(row =>
      (row.setup?.divisions ?? []).map(division => [
        division.id,
        {
          leagueId: row.id,
          name:
            rows.length > 1 ? `${division.name} · ${row.name}` : division.name,
          division
        }
      ])
    )
  )
}

/** The divisions a league schedules: those chosen, and those in a group. */
function scheduledDivisions(
  setup: ScheduleSetup,
  groups: RunState['groups']
): SetupDivision[] {
  const grouped = new Set(groups.flatMap(group => group.divisionIds))
  return setup.divisions.filter(
    ({ id }) => grouped.has(id) || setup.divisionIds.includes(id)
  )
}

/**
 * The divisions the Send sheet lists: every one of a league scheduled alone,
 * those it chose ticked. Of a run, what each league schedules in it, and any
 * other whose schedule changed since it was sent, all ticked.
 */
function divisionsToSend(
  rows: readonly RunRow[],
  groups: RunState['groups']
): SendDivision[] {
  const together = rows.length > 1
  return rows.flatMap(({ name, setup }) => {
    if (setup == null) return []
    const scheduled = new Set(
      scheduledDivisions(setup, groups).map(({ id }) => id)
    )
    return setup.divisions.flatMap((division): SendDivision[] => {
      const changed = changesNotSent(division)
      const checked = scheduled.has(division.id) || (together && changed)
      return together && !checked
        ? []
        : [
            {
              id: division.id,
              name: together ? `${division.name} · ${name}` : division.name,
              changed,
              checked
            }
          ]
    })
  })
}

/** A division built for its practices alone, whatever its group plays. */
const isPracticesOnly = ({
  settings,
  practices
}: Pick<SetupDivision, 'settings' | 'practices'>): boolean =>
  settings.regularGames === 0 && practices?.scheduled === true

/** What a run's divisions already have ahead that a build made. */
interface Existing {
  games: number
  practices: number
}

/** What the question about them says, by the kinds there are. */
export function existingWords({ games, practices }: Existing): {
  title: string
  replace: string
  workAround: string
} {
  const some = (count: number, one: string): string =>
    `${count} ${one}${count === 1 ? '' : 's'}`
  const there =
    games === 0
      ? some(practices, 'upcoming practice')
      : [
          some(games, 'upcoming game'),
          ...(practices === 0 ? [] : [some(practices, 'practice')])
        ].join(' and ')
  const title = `${there} ${games + practices === 1 ? 'is' : 'are'} already scheduled`
  if (practices === 0)
    return {
      title,
      replace:
        'Take off all upcoming games when the new schedule is published. Played games, and games a team outside the league agreed to, stay.',
      workAround: 'Keep every upcoming game and schedule around it.'
    }
  if (games === 0)
    return {
      title,
      replace:
        'Take off all upcoming practices when the new schedule is published. Practices entered by hand or for another league’s team stay.',
      workAround: 'Keep every upcoming practice and schedule around it.'
    }
  return {
    title,
    replace:
      'Take off all upcoming games and practices when the new schedule is published. Played games, games a team outside the league agreed to, and practices entered by hand or for another league’s team stay.',
    workAround:
      'Keep every upcoming game and practice and schedule around them.'
  }
}

/** The fields the run's divisions chose, one that two leagues use once. */
function runFields(
  leagues: ReadonlyArray<{ fields: SetupField[]; divisions: SetupDivision[] }>
): SetupField[] {
  const chosen = leagues.flatMap(({ fields, divisions }) =>
    selectedFields(fields, divisions)
  )
  return [...new Map(chosen.map(field => [field.id, field])).values()]
}

/**
 * A league's Auto-Scheduler, on one of its seasons: the leagues its next
 * schedule takes in, each one's season, venues and fields, and the setup of
 * the schedule itself. Its admin groups divisions to play each other, chooses
 * each league's divisions and sets their numbers in a grid, chooses the fields,
 * reads the early warnings, and builds the leagues' schedules together. A league
 * with no season has none to schedule, and is told so.
 */
export function AutoSchedulerScreen({
  client,
  leagueId,
  seasonId,
  leagueName,
  onBack,
  onOpenLeagueSearch,
  onOpenLeague,
  onOpenSeasons,
  onOpenGroups,
  onFieldManager,
  onOpenDivision,
  onOpenDivisionPage,
  onOpenPreview,
  onOpenRanks,
  onNotice
}: {
  client: TeamStationClient
  leagueId: string
  /** The season it schedules; the league's current one when left out. */
  seasonId?: string
  leagueName?: string
  onBack: () => void
  /** Opens the search for leagues to add. Each opener gets the run's season. */
  onOpenLeagueSearch: (seasonId?: string) => void
  /** Opens a league's own page. */
  onOpenLeague: (leagueId: string) => void
  /** Opens the seasons of an added league, to choose one. */
  onOpenSeasons: (leagueId: string, seasonId?: string) => void
  /** Opens the divisions of the run's leagues, to group them. */
  onOpenGroups: (seasonId?: string) => void
  /** Opens the venues and fields of a league of the run. */
  onFieldManager: (leagueId: string, seasonId?: string) => void
  /** Opens a division's scheduling constraints, in its league. */
  onOpenDivision: (
    leagueId: string,
    divisionId: string,
    seasonId?: string
  ) => void
  /** Opens a division's own page. */
  onOpenDivisionPage: (divisionId: string) => void
  onOpenPreview: (previewId: string, seasonId?: string) => void
  /** Opens a league's field priorities, for games or for practices. */
  onOpenRanks: (leagueId: string, kind: RankKind, seasonId?: string) => void
  /** Says something in the app's own notice, over the page. */
  onNotice?: (message: string, tone?: 'error') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const breakpoint = useBreakpoint()
  const insets = useInsets()
  // The window's width less any sidebar.
  const paneWidth = usePaneWidth()
  const [setup, setSetup] = useState<ScheduleSetup>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  /** The last read failed, so what the grid shows may be out of date. */
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [sending, setSending] = useState(false)
  const [sentForLeague, setSentForLeague] = useState<string>()
  const [editing, setEditing] = useState<{
    divisionId: string
    column: GridColumn
  }>()
  /** The group whose field size is being chosen. */
  const [sizing, setSizing] = useState<string>()
  const [toReschedule, setToReschedule] = useState<GameToReschedule[]>([])
  // The league's last preview, built or published, to open again.
  const [latest, setLatest] = useState<LatestPreview | null>(null)
  /** The league as its rows name and picture it. */
  const [league, setLeague] = useState<{
    name: string
    imageUrl: string | null
  }>({ name: 'Your league', imageUrl: null })
  // Drawn while hidden, for its way out to be over before a build's window
  // comes.
  const [asking, setAsking] = useState<{ existing: Existing; open: boolean }>()
  // A build runs in the modal, which shows its log and its time limit.
  const scheduleBuild = useScheduleBuild(client, leagueId)
  // A build being readied (the flush, the pending saves and the checks)
  // before its modal opens; the ref stops a second tap before the render.
  const [readying, setReadying] = useState(false)
  const readyingRef = useRef(false)
  const building = readying || scheduleBuild.running
  // Each division's save in flight, which its next save waits for, and the
  // settings its last save stored, which that next save builds on,
  // so a sheet's save can't send back a number a cell's save just changed.
  const saving = useRef(new Map<string, Promise<unknown>>())
  const stored = useRef(new Map<string, Pick<SetupDivision, 'settings'>>())
  // A save sends a division's whole settings, so it builds on the setup as last
  // read. One made while a read is out waits for it, and one made after a read
  // failed is refused: an old copy would undo what another screen saved.
  const reading = useRef<Promise<boolean>>(Promise.resolve(true))
  const setupNow = useRef(setup)
  setupNow.current = setup
  /** Each league's division grid, and the groups' two tables. */
  const grids = useRef(new Map<string, DivisionScheduleGridHandle>())
  const groupTable = useRef<SpreadsheetHandle>(null)
  const interleagueTable = useRef<SpreadsheetHandle>(null)
  const {
    view: balanceOf,
    leave: leaveCell,
    forget: forgetCell
  } = useInterleagueView()
  // The screen's own scroll view, which lifts an open grid cell above the
  // keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  // The grids call the screen's latest steps through one set kept for its
  // life, so that a draw of the screen draws no grid that has not changed.
  const steps = useRef<GridSteps>(undefined)
  const [gridSteps] = useState<GridSteps>(() => ({
    toggle: (...args) => {
      steps.current!.toggle(...args)
    },
    edit: (...args) => {
      steps.current!.edit(...args)
    },
    saveNumber: async (...args) => await steps.current!.saveNumber(...args),
    chooseDays: async (...args) => {
      await steps.current!.chooseDays(...args)
    },
    openDivision: (...args) => {
      steps.current!.openDivision(...args)
    },
    openDivisionPage: (...args) => {
      steps.current!.openDivisionPage(...args)
    }
  }))
  /**
   * Saves the grid's open cell, if any. A tap on a native button leaves the
   * cell focused, with no blur to save it, so a build or a move to another
   * screen saves it first, and goes nowhere if the cell refuses its text or
   * its number can't be saved.
   */
  const flush = async (): Promise<boolean> => {
    if (groupTable.current?.commit() === false) return false
    if (interleagueTable.current?.commit() === false) return false
    await Promise.all(gamesSaving.current.values())
    if (gamesRefused.current.size > 0) {
      // Said once more, as a build clears what the screen said before it, and
      // as each save's message takes the place of another division's.
      setError([...gamesRefused.current.values()].join('\n'))
      gamesRefused.current.clear()
      return false
    }
    for (const grid of grids.current.values())
      if (!(await grid.flush())) return false
    return true
  }
  // Each division's # Games typed in step 6, shown there while its last save
  // is on its way, and why it failed, by the division's name, until a build or
  // a move has stopped for it: the press that leaves the cell sends it, and may
  // click after it fails.
  const [typedGames, setTypedGames] = useState<
    Readonly<Record<string, number>>
  >({})
  const gamesSaving = useRef(new Map<string, Promise<void>>())
  const gamesRefused = useRef(new Map<string, string>())
  /** Waits until no division's settings are on their way to the server. */
  const saved = async (): Promise<void> => {
    for (;;) {
      const pending = [...saving.current.values()]
      if (pending.length === 0) break
      await Promise.allSettled(pending)
    }
    await runGroupsSettled(client, leagueId)
  }
  const begin = useLatestRequest()
  // A division's or a field's screen, pushed over this one, saves what this
  // holds a copy of, and a save here sends back the whole of it.
  const reveals = useSceneReveals()
  const shown = useSceneShown()
  const run = useSchedulerRun(client, leagueId)
  /** The season it schedules, once it is known. */
  const [season, setSeason] = useState(seasonId)
  /** The league has no season to schedule. */
  const [needsSeason, setNeedsSeason] = useState(false)
  const [seasons, setSeasons] = useState<SeasonSummary[]>()
  const seasonsRead = useRef<Promise<SeasonSummary[]>>(undefined)
  // The other leagues are read as they join the run or change season, and
  // again only once another screen has saved their settings, or on Retry.
  const { loaded, marks } = run
  const inRun = run.leagues.map(league => league.leagueId).join(' ')
  const readFresh = useRef<number>(undefined)
  useEffect(() => {
    if (!loaded || !shown) return
    readRunLeagues(client, leagueId, { fresh: readFresh.current !== revision })
    readFresh.current = revision
  }, [client, leagueId, loaded, shown, marks, inRun, revision])
  // A league that left the run by itself is said to have, once the screen shows.
  const notice = useRef(onNotice)
  notice.current = onNotice
  const { left } = run
  useEffect(() => {
    if (left === '' || !shown) return
    clearRunLeft(client, leagueId)
    notice.current?.(left)
  }, [client, leagueId, left, shown])
  useEffect(() => {
    const current = begin()
    setError('')
    // What was saved before this read is in its answer; a save that lands
    // after it began is not, and is kept over that answer.
    setStale(false)
    stored.current.clear()
    const everySeason = (seasonsRead.current ??= readEverySeason(
      client,
      leagueId
    ))
    everySeason.then(
      found => {
        if (current()) setSeasons(found)
      },
      () => {
        // Named by the next read; one it was opened on needs no name.
        if (seasonsRead.current === everySeason) seasonsRead.current = undefined
      }
    )
    // Nothing waits for it: without it the league is still scheduled, unnamed.
    client.leagueBrief(leagueId).then(
      ({ group: { name, imageUrl } }) => {
        if (current())
          setLeague(was =>
            was.name === name && was.imageUrl === imageUrl
              ? was
              : { name, imageUrl }
          )
      },
      () => undefined
    )
    /** The season to schedule, once the league is known to have one. */
    const toSchedule = async (): Promise<string | undefined> => {
      // One it was opened on is scheduled though its name can't be read.
      const found = await everySeason.catch((failure: unknown) => {
        if (seasonId == null) throw failure
      })
      const scheduled =
        found == null || found.length > 0
          ? (seasonId ?? seasonToRun(found ?? []))
          : undefined
      if (current()) {
        setSeason(scheduled)
        setNeedsSeason(scheduled == null)
      }
      // Made since, it is found as this is shown again.
      if (scheduled == null) seasonsRead.current = undefined
      return scheduled
    }
    // A number just typed on a priority table is in what this reads, and so
    // are practice dates just saved.
    const settled = Promise.all([
      fieldRanksSettled(client),
      everyPracticeSettingsSettled(client)
    ])
    const scheduled = settled.then(toSchedule)
    reading.current = Promise.all([
      settled.then(async () => {
        // One it was opened on is read beside the seasons.
        if (seasonId != null)
          return await readSchedulerRun(
            client,
            leagueId,
            seasonId,
            scheduled.then(id => id != null)
          )
        const id = await scheduled
        return id == null
          ? undefined
          : await readSchedulerRun(client, leagueId, id)
      }),
      (seasonId == null ? scheduled : settled.then(() => seasonId)).then(
        async id =>
          id == null ? [] : await client.gamesToReschedule(leagueId, id)
      ),
      // Without it the screen still works; there is just no button.
      Promise.resolve()
        .then(async () => await client.latestSchedulePreview(leagueId))
        .catch(() => null)
    ]).then(
      ([found, listed, last]) => {
        if (!current()) return true
        if (found == null) return false
        const merged = {
          ...found,
          divisions: found.divisions.map(item => {
            const kept = stored.current.get(item.id)
            return kept == null ? item : { ...item, saved: true, ...kept }
          })
        }
        setupNow.current = merged
        setSetup(merged)
        setToReschedule(listed)
        setLatest(last)
        return true
      },
      () => {
        if (current()) {
          setError('The Auto-Scheduler could not load. Try again.')
          setStale(true)
        }
        return false
      }
    )
  }, [client, leagueId, seasonId, revision, reveals, begin])
  /**
   * Waits for the practice settings on their way in every league of the run,
   * and answers whether each division waited for has practice dates now, which
   * its setup may not say yet. A save that failed is thrown.
   */
  const practicesStored = async (): Promise<Map<string, boolean>> => {
    const divisions = [
      setupNow.current,
      ...schedulerRun(client, leagueId).leagues.map(({ setup }) => setup)
    ].flatMap(setup => setup?.divisions ?? [])
    const ids = divisions.map(({ id }) => id)
    const saved = await Promise.all(
      ids.map(async id => await practiceSettingsSettled(client, id))
    )
    await waitForPracticeSettings(client, ids)
    const now = new Date().toISOString()
    return new Map(
      divisions.flatMap(({ id, timezone }, index) => {
        const settings = saved[index]
        return settings === undefined
          ? []
          : [[id, hasPracticeDates(settings, gameCalendarDay(now, timezone))]]
      })
    )
  }
  /**
   * Builds a preview in the modal and opens it: the games, then in a full
   * build the practices of every division that has practice dates. A first
   * build of divisions that already have upcoming ones asks whether to replace
   * them or work around them.
   */
  const build = async (request: PreviewRequest): Promise<void> => {
    if (readyingRef.current) return
    readyingRef.current = true
    setReadying(true)
    setError('')
    try {
      if (!(await flush())) return
      // A cell's save still on its way, as when Build's tap blurred the
      // cell, lands first, so the build reads the numbers the grid shows.
      await saved()
      await fieldRanksSettled(client)
      // A partial build makes no practices and waits for none.
      const practiced =
        request.mode === 'full'
          ? await practicesStored()
          : new Map<string, boolean>()
      // What it schedules, as those saves stored it.
      const state = schedulerRun(client, leagueId)
      const { groups } = state
      const leagues = [
        {
          id: leagueId,
          name: league.name,
          seasonId: season,
          setup: setupNow.current
        },
        ...state.leagues.map(({ leagueId: id, name, seasonId, setup }) => ({
          id,
          name,
          seasonId,
          setup
        }))
      ].flatMap(({ setup, ...league }) =>
        setup == null
          ? []
          : [
              {
                ...league,
                fields: setup.fields,
                divisions: scheduledDivisions(setup, groups).map(item => {
                  const kept = { ...item, ...stored.current.get(item.id) }
                  const scheduled = practiced.get(item.id)
                  return scheduled === undefined || item.practices == null
                    ? kept
                    : { ...kept, practices: { ...item.practices, scheduled } }
                })
              }
            ]
      )
      // A partial build places only its own games, whatever the grid asks for.
      if (request.mode === 'full') {
        const named = leagues.flatMap(({ name, divisions }) =>
          divisions.map(division => ({
            ...division,
            name: `${name} ${division.name}`
          }))
        )
        const practicesOnly = new Set(
          named.filter(isPracticesOnly).map(({ id }) => id)
        )
        const over = overTotal(
          playingGroups(groups, id => !practicesOnly.has(id)),
          named
        )
        if (over != null) {
          notice.current?.(over, 'error')
          return
        }
        if (
          !buildable(
            schedulingChecks(
              leagues.flatMap(({ divisions }) => divisions),
              runFields(leagues)
            )
          )
        )
          return
      }
      const scheduled: PreviewRun = {
        leagues: leagues.flatMap(({ id, seasonId, divisions }) =>
          seasonId == null
            ? []
            : [
                {
                  leagueId: id,
                  seasonId,
                  divisionIds: divisions.map(division => division.id)
                }
              ]
        ),
        groups: [...groups],
        countInBoth: state.countInBoth
      }
      const run = scheduleBuild.run(
        { ...request, run: scheduled },
        { leagues: scheduled.leagues.length, groups: groups.length }
      )
      readyingRef.current = false
      setReadying(false)
      const preview = await run
      if (preview != null) onOpenPreview(preview.id, season)
    } catch (failure) {
      const details =
        failure instanceof HttpError && isRecord(failure.details)
          ? failure.details
          : undefined
      if (details != null && typeof details.existingGames === 'number')
        setAsking({
          existing: {
            games: details.existingGames,
            // Left out by a server that builds games alone.
            practices:
              typeof details.existingPractices === 'number'
                ? details.existingPractices
                : 0
          },
          open: true
        })
      else failed(failure)
    } finally {
      readyingRef.current = false
      setReadying(false)
    }
  }
  const failed = (failure: unknown): void => {
    setError(
      failure instanceof Error && failure.message !== ''
        ? failure.message
        : 'That could not be saved. Try again.'
    )
  }
  const choose = useCallback(
    async (choice: ScheduleSetupChoice, previousConstraint?: boolean) => {
      const constraint = choice.avoidHeadCoachConflicts
      if (constraint != null)
        setSetup(current =>
          current == null
            ? current
            : { ...current, avoidHeadCoachConflicts: constraint }
        )
      setBusy(true)
      setError('')
      try {
        const answer = await client.saveScheduleSetup(leagueId, {
          ...choice,
          seasonId: season
        })
        // A cell's save that answered while this choice was on its way
        // stored newer settings than this answer read: keep them.
        setSetup({
          ...answer,
          divisions: answer.divisions.map(item => {
            const kept = stored.current.get(item.id)
            return kept == null ? item : { ...item, saved: true, ...kept }
          })
        })
      } catch (failure) {
        if (previousConstraint != null)
          setSetup(current =>
            current == null
              ? current
              : { ...current, avoidHeadCoachConflicts: previousConstraint }
          )
        failed(failure)
      } finally {
        setBusy(false)
      }
    },
    [client, leagueId, season]
  )
  /**
   * Saves a division's settings and merges the answer into the setup. It
   * resolves null, or the message saying why it failed, and leaves the rest
   * of the screen usable, so a grid cell can show its own failure. A
   * division's saves go one at a time, each onto what the one before stored.
   */
  const storeSettings = async (
    division: SetupDivision,
    changes: Partial<ScheduleSettings>
  ): Promise<string | null> => {
    const before = saving.current.get(division.id)
    const next = (async () => {
      await before
      return await sendSettings(division, changes)
    })()
    saving.current.set(division.id, next)
    try {
      return await next
    } finally {
      if (saving.current.get(division.id) === next)
        saving.current.delete(division.id)
    }
  }
  const sendSettings = async (
    shown: SetupDivision,
    changes: Partial<ScheduleSettings>
  ): Promise<string | null> => {
    // The read to wait for is the last one: Retry may start another meanwhile.
    let waited: Promise<boolean>
    let answered: boolean
    do {
      waited = reading.current
      answered = await waited
    } while (waited !== reading.current)
    // Its Retry is on the screen, with what that read said.
    if (!answered)
      return 'This division could not be read again. Retry, then save.'
    const { id } = shown
    const own = setupNow.current?.divisions.find(item => item.id === id)
    let latest: ScheduleSettings
    if (own != null) latest = stored.current.get(id)?.settings ?? own.settings
    else {
      // An added league's is read as it is stored now, once a group's
      // settings are in it: its setup here may still be read again, or have
      // failed to be, and would undo what another screen saved.
      await runGroupsSettled(client, leagueId)
      try {
        latest = (await client.scheduleSettings(id)).settings
      } catch {
        return 'This division could not be read. Try again.'
      }
    }
    try {
      // The field priorities are the priority table's own: left out, they
      // stay as stored.
      const { fieldRanks: _kept, ...settings } = latest
      const saved = await client.saveScheduleSettings(id, {
        ...settings,
        ...changes
      })
      stored.current.set(id, { settings: saved.settings })
      const settle = (setup: ScheduleSetup): ScheduleSetup => ({
        ...setup,
        divisions: setup.divisions.map(item =>
          item.id === id
            ? { ...item, saved: true, settings: saved.settings }
            : item
        )
      })
      const owner = schedulerRun(client, leagueId).leagues.find(
        ({ setup }) => setup?.divisions.some(item => item.id === id) === true
      )
      if (owner == null)
        setSetup(current => (current == null ? current : settle(current)))
      else changeRunSetup(client, leagueId, owner.leagueId, settle)
      return null
    } catch (failure) {
      return failure instanceof Error && failure.message !== ''
        ? failure.message
        : 'That could not be saved. Try again.'
    }
  }
  /**
   * Chooses an added league's divisions, or the run's one rule for head
   * coaches in it. What it answers is the league's as it is stored.
   */
  const chooseAdded = async (
    { leagueId: id, seasonId }: RunLeague,
    choice: ScheduleSetupChoice
  ): Promise<void> => {
    const answer = await client.saveScheduleSetup(id, { ...choice, seasonId })
    // A division's settings saved meanwhile are newer than this answer's.
    changeRunSetup(client, leagueId, id, setup => ({
      ...setup,
      divisionIds: answer.divisionIds,
      fieldIds: answer.fieldIds,
      avoidHeadCoachConflicts: answer.avoidHeadCoachConflicts
    }))
  }
  /** Writes the run's one switch to every league in it. */
  const chooseCoaches = async (value: boolean): Promise<void> => {
    const { leagues } = run
    const set = (id: string, avoid?: boolean): void => {
      changeRunSetup(client, leagueId, id, setup => ({
        ...setup,
        avoidHeadCoachConflicts: avoid
      }))
    }
    for (const league of leagues) set(league.leagueId, value)
    const own = choose(
      { avoidHeadCoachConflicts: value },
      setup?.avoidHeadCoachConflicts ?? true
    )
    const refused = await Promise.all(
      leagues.map(async league => {
        try {
          await chooseAdded(league, { avoidHeadCoachConflicts: value })
          return undefined
        } catch (failure) {
          set(league.leagueId, league.setup?.avoidHeadCoachConflicts)
          return failure
        }
      })
    )
    await own
    const failure = refused.find(item => item !== undefined)
    if (failure !== undefined) failed(failure)
  }
  /** A sheet's save, whose failure shows at the top of the screen. */
  const saveSettings = async (
    division: SetupDivision,
    changes: Partial<ScheduleSettings>
  ): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      const failure = await storeSettings(division, changes)
      if (failure != null) setError(failure)
      return failure == null
    } finally {
      setBusy(false)
    }
  }
  // Between renders the same rows are the same list, for `useLeaving`.
  const rows = useMemo<RunRow[]>(
    () => [
      {
        id: leagueId,
        name: league.name,
        imageUrl: league.imageUrl,
        season: seasonLine(seasons, season, setup),
        fields: fieldLine(setup),
        added: false,
        setup,
        error: ''
      },
      ...run.leagues.map(addedRow)
    ],
    [leagueId, league, seasons, season, setup, run.leagues]
  )
  const unread = run.error !== '' || run.leagues.some(item => item.error !== '')
  const failure = error === '' ? run.error : error
  // The alert says what it last said while it goes.
  const lastFailure = useRef(failure)
  if (failure !== '') lastFailure.current = failure
  const leaguesLine =
    run.leagues.length === 0
      ? 'Only your league is in this schedule'
      : `${run.leagues.length} league${run.leagues.length === 1 ? '' : 's'} added`
  const groupsLine =
    run.groups.length === 0
      ? 'No groups'
      : run.groups.map(group => group.name).join(', ')
  // The screen is wide for the division table; the rest keeps the column's
  // width and margins, as on every other screen. Until the column reaches its
  // most width, the table keeps the column's margins and lines up with it;
  // past that, its margins narrow to a phone's as the pane grows.
  const phoneMargin = theme.rem(edgeMarginRem(theme, 'phone'))
  const columnMargin = theme.rem(edgeMarginRem(theme, breakpoint))
  const columnWidth = theme.rem(theme.maxContentWidthRem)
  const tableMargin = Math.max(
    phoneMargin,
    columnMargin - Math.max(0, paneWidth - columnWidth) / 2
  )
  const tableSide = {
    paddingLeft: Math.max(tableMargin, insets.left),
    paddingRight: Math.max(tableMargin, insets.right)
  }
  const column = [styles.narrow, { maxWidth: columnWidth - 2 * columnMargin }]
  const narrow = [styles.section, column]
  /** The column's width as it is drawn, in the room beside the margins. */
  const drawnWidth = Math.min(
    columnWidth - 2 * columnMargin,
    paneWidth - tableSide.paddingLeft - tableSide.paddingRight
  )
  /**
   * The screen in one of its states, which fade into each other under the
   * title. One scroll view for them all, which holds its ref from its first
   * render: a ref handed to it later never reaches it.
   */
  const screen = (
    state: string,
    body: React.ReactNode,
    sheets?: React.ReactNode
  ): React.ReactElement => (
    <Screen scrollRef={page} wide contentStyle={tableSide}>
      <View style={styles.page}>
        <View style={narrow}>
          <Text accessibilityRole="header" style={styles.title}>
            Auto-Scheduler
          </Text>
        </View>
        <InPlaceFade id={state}>{body}</InPlaceFade>
      </View>
      {sheets}
    </Screen>
  )
  if (needsSeason)
    return screen(
      'needsSeason',
      <View style={narrow}>
        <NeedsSeason onBack={onBack} />
      </View>
    )
  if (setup == null)
    return error === ''
      ? screen(
          'loading',
          <ActivityIndicator accessibilityLabel="Loading the Auto-Scheduler" />
        )
      : screen(
          'error',
          <View style={narrow}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry"
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          </View>
        )
  const { groups } = run
  const inRunDivisions = runDivisions(rows)
  const groupOf = (
    divisionId: string
  ): RunState['groups'][number] | undefined =>
    groups.find(group => group.divisionIds.includes(divisionId))
  const scheduled = rows.map(row => ({
    fields: row.setup?.fields ?? [],
    divisions: row.setup == null ? [] : scheduledDivisions(row.setup, groups)
  }))
  // A build can place again only the games of the divisions it schedules.
  const divisionIds = new Set(
    scheduled.flatMap(league => league.divisions.map(({ id }) => id))
  )
  const listed = toReschedule.filter(game => divisionIds.has(game.divisionId))
  // Read once for all of them: each asking makes a formatter.
  const zone = viewerTimezone()
  /** A league of the run still to be read, without which nothing is built. */
  const partial = rows.some(row => row.setup == null)
  // The groups as the build makes them, without a division that plays no games.
  const playing = playingGroups(groups, id => {
    const division = inRunDivisions.get(id)?.division
    return division === undefined || !isPracticesOnly(division)
  })
  // Until it is read, how many warnings there are is not known.
  const checks = schedulingChecks(
    scheduled.flatMap(league =>
      league.divisions.map(division => ({
        ...division,
        name: inRunDivisions.get(division.id)!.name,
        interleagueGames: playing.find(group =>
          group.divisionIds.includes(division.id)
        )?.interleagueGames[division.id]
      }))
    ),
    runFields(scheduled)
  )
  const editedDivision =
    editing == null
      ? undefined
      : inRunDivisions.get(editing.divisionId)?.division
  const leaguesHere = rows.map(({ id, name, imageUrl, setup, error }) => ({
    id,
    name,
    imageUrl,
    divisions: setup?.divisions,
    failed: error !== ''
  }))
  const counted = interleagueGroups(groups, leaguesHere, typedGames)
  const balance = balanceOf(counted)
  const scheduledGroups = groups.map((group): ScheduledGroup => {
    const read = group.divisionIds.flatMap(
      id => inRunDivisions.get(id)?.division.settings ?? []
    )
    return {
      group,
      settings: read.at(0),
      ready: read.length === group.divisionIds.length,
      uneven: GROUP_SETTINGS.filter(key =>
        read.some(settings => settings[key] !== read[0][key])
      )
    }
  })
  const sizedGroup = groups.find(group => group.id === sizing)
  /** Writes what a group plays at into each of its divisions' settings. */
  const saveGroup = (
    groupId: string,
    changes: Partial<GroupSettings>
  ): void => {
    const group = groups.find(item => item.id === groupId)
    setError('')
    Promise.all(
      (group?.divisionIds ?? []).flatMap(id => {
        const found = inRunDivisions.get(id)
        return found == null ? [] : [storeSettings(found.division, changes)]
      })
    ).then(
      failures => {
        const failure = failures.find(message => message != null)
        if (failure != null) setError(failure)
      },
      () => undefined
    )
  }
  const coaches = rows.every(row => row.setup?.avoidHeadCoachConflicts ?? true)
  /**
   * Moves to another screen once the grid's open cell is saved, and nowhere
   * if the cell refuses its text: the keyboard goes as that screen comes on,
   * with no blur to save the cell.
   */
  const leave = (go: () => void): void => {
    flush().then(
      done => {
        if (done) go()
      },
      () => undefined
    )
  }
  const openDivision = (ownerId: string, divisionId: string): void => {
    leave(() => {
      onOpenDivision(ownerId, divisionId, season)
    })
  }
  /** Chooses a division of a league of the run, or leaves it out. */
  const toggleDivision = (ownerId: string, divisionId: string): void => {
    const setup = rows.find(row => row.id === ownerId)?.setup
    if (setup == null) return
    const choice = {
      fieldIds: liveFieldIds(setup),
      // Adds and removes nothing, whatever this screen last read.
      addedFieldIds: [],
      removedFieldIds: [],
      divisionIds: setup.divisionIds.includes(divisionId)
        ? setup.divisionIds.filter(id => id !== divisionId)
        : [...setup.divisionIds, divisionId]
    }
    const league = run.leagues.find(item => item.leagueId === ownerId)
    if (league == null) {
      choose(choice).catch(() => undefined)
      return
    }
    setBusy(true)
    setError('')
    chooseAdded(league, choice)
      .catch(failed)
      .finally(() => {
        setBusy(false)
      })
  }
  const openDivisionPage = (divisionId: string): void => {
    leave(() => {
      onOpenDivisionPage(divisionId)
    })
  }
  const edit = (divisionId: string, column: GridColumn): void => {
    setEditing({ divisionId, column })
  }
  /**
   * A weekly maximum, and with a maximum of 0 the preference moved off the
   * days it leaves no games for, in the same save.
   */
  const saveNumber = async (
    divisionId: string,
    column: NumberColumn,
    value: number
  ): Promise<string | null> => {
    // The grids show only the run's own divisions.
    const { division } = inRunDivisions.get(divisionId)!
    const changes: Partial<ScheduleSettings> = { [column]: value }
    const preferred = division.settings.preferGameOn ?? 'weekend'
    if (
      value === 0 &&
      column === 'maxGamesOnWeekdays' &&
      preferred === 'weekdays'
    )
      changes.preferGameOn = 'weekend'
    if (
      value === 0 &&
      column === 'maxGamesOnWeekend' &&
      preferred === 'weekend'
    )
      changes.preferGameOn = 'weekdays'
    return await storeSettings(division, changes)
  }
  /** Saves # Games as typed in step 6; a failure shows on the screen. */
  const saveGames = (divisionId: string, games: number): void => {
    setError('')
    gamesRefused.current.delete(divisionId)
    setTypedGames(now => ({ ...now, [divisionId]: games }))
    const save = saveNumber(divisionId, 'regularGames', games)
      .catch(() => 'That could not be saved. Try again.')
      .then(message => {
        // The number typed after it is on its way, and says how it went.
        if (gamesSaving.current.get(divisionId) !== save) return
        gamesSaving.current.delete(divisionId)
        if (message != null) {
          const refused = `${inRunDivisions.get(divisionId)!.name}: ${message}`
          gamesRefused.current.set(divisionId, refused)
          setError(refused)
        }
        setTypedGames(({ [divisionId]: _saved, ...others }) => others)
      })
    gamesSaving.current.set(divisionId, save)
  }
  /** Saves the days a division prefers; a failure shows on the screen. */
  const chooseDays = async (
    divisionId: string,
    preferGameOn: GameWeekPart
  ): Promise<void> => {
    const message = await storeSettings(
      inRunDivisions.get(divisionId)!.division,
      { preferGameOn }
    )
    if (message != null) setError(message)
  }
  steps.current = {
    toggle: toggleDivision,
    edit,
    saveNumber,
    chooseDays,
    openDivision,
    openDivisionPage
  }
  const close = (): void => {
    setEditing(undefined)
  }
  // What a section leaves between its parts, which comes and goes with each.
  const gap = theme.rem(1)
  return screen(
    'loaded',
    <MoveScope
      style={styles.section}
      // What comes and goes above something else on the page.
      arrangement={[
        inRun,
        failure,
        stale || unread,
        rows.map(row => row.setup?.divisions.map(({ id }) => id)).join(' '),
        groups.map(group => group.id).join(' '),
        balance.messages.map(({ text }) => text).join(' '),
        leagueLines(leaguesHere, counted).join(' '),
        partial || checks.map(check => check.message).join(' '),
        latest != null,
        sentForLeague === leagueId
      ].join('\n')}
    >
      <View style={narrow}>
        {leagueName != null && <Text style={styles.meta}>{leagueName}</Text>}
        <StepHeader
          step={STEPS.leagues}
          title="Pick other leagues to cross-schedule with (optional)"
          titleLines={2}
        />
        <CardThemeScope>
          <ListCard>
            <ListRow
              testID="search-leagues"
              title="Search leagues"
              accessibilityLabel={`Search leagues, ${leaguesLine}`}
              detailContent={<RowLine words={leaguesLine} />}
              emblemIcon="search"
              onPress={() => {
                leave(() => {
                  onOpenLeagueSearch(season)
                })
              }}
            />
          </ListCard>
        </CardThemeScope>
        <AddedLeagues
          leagues={run.leagues}
          gap={gap}
          onOpen={id => {
            leave(() => {
              onOpenLeague(id)
            })
          }}
          onRemove={id => {
            removeRunLeague(client, leagueId, id)
          }}
        />
        <Moved style={styles.section}>
          <StepHeader step={STEPS.seasons} title="Select season" />
          <Text style={styles.meta}>
            Your league schedules the season you opened the Auto-Scheduler from.
            Pick the season of each league you added.
          </Text>
        </Moved>
        <RunRows
          testID="run-season"
          rows={rows}
          line={row => row.season}
          onOpen={row =>
            row.added
              ? () => {
                  leave(() => {
                    onOpenSeasons(row.id, season)
                  })
                }
              : undefined
          }
        />
        <Moved>
          <StepHeader
            step={STEPS.fields}
            title="Select fields for your schedule"
            titleLines={2}
          />
        </Moved>
        <RunRows
          testID="run-fields"
          rows={rows}
          line={row => row.fields}
          onOpen={row => () => {
            leave(() => {
              onFieldManager(row.id, season)
            })
          }}
        />
        <Reveal shown={failure !== ''} gapBefore={gap}>
          <Text accessibilityRole="alert" style={styles.error}>
            {lastFailure.current}
          </Text>
        </Reveal>
        <Reveal shown={stale || unread} gapBefore={gap}>
          <Button
            label="Retry"
            onPress={() => {
              setRevision(value => value + 1)
            }}
          />
        </Reveal>
      </View>
      <Moved style={narrow}>
        <StepHeader
          step={STEPS.groups}
          title="Group divisions for cross-scheduling"
          titleLines={2}
        />
        <CardThemeScope>
          <ListCard>
            <ListRow
              testID="group-divisions"
              title="Group divisions"
              accessibilityLabel={`Group divisions, ${groupsLine}`}
              detailContent={<RowLine words={groupsLine} />}
              emblemIcon="groups"
              onPress={() => {
                leave(() => {
                  // A setting still on its way would be written over by the
                  // group's, from what was stored before it.
                  saved().then(
                    () => {
                      onOpenGroups(season)
                    },
                    () => undefined
                  )
                })
              }}
            />
          </ListCard>
        </CardThemeScope>
      </Moved>
      <View style={narrow}>
        <Moved>
          <StepHeader
            step={STEPS.groupConstraints}
            title="Select division group scheduling constraints"
            titleLines={2}
          />
        </Moved>
        <GroupScheduleTable
          handle={groupTable}
          groups={scheduledGroups}
          emptyNote={`Group divisions in step ${STEPS.groups}.`}
          gap={gap}
          onChooseSize={setSizing}
          onSave={(groupId, column, value) => {
            saveGroup(groupId, { [column]: value })
          }}
          onExhibition={(groupId, exhibition) => {
            changeRunGroup(client, leagueId, groupId, { exhibition })
          }}
          scrollToKeyboard={scrollToKeyboard}
        />
      </View>
      <InterleagueGamesTable
        handle={interleagueTable}
        heading={
          <Moved>
            <StepHeader
              step={STEPS.interleague}
              title="Select number of interleague games"
              titleLines={2}
            />
          </Moved>
        }
        leagues={leaguesHere}
        groups={counted}
        view={balance}
        emptyNote={`Group divisions in step ${STEPS.groups}.`}
        gap={gap}
        columnStyle={column}
        // As wide as the column until its own columns need more.
        tableStyle={[styles.tableSection, { minWidth: drawnWidth }]}
        onGames={saveGames}
        onInterleague={(groupId, interleagueGames) => {
          changeRunGroup(client, leagueId, groupId, { interleagueGames })
        }}
        onLeave={leaveCell}
        onForget={forgetCell}
        scrollToKeyboard={scrollToKeyboard}
      />
      {/* The division tables and their heading grow past the column, to the
            margins a phone has, so their columns fit on a wide screen;
            narrower than that, they sit in the middle. */}
      <View
        style={
          rows.every(row => (row.setup?.divisions.length ?? 0) === 0)
            ? narrow
            : [styles.section, styles.tableSection]
        }
      >
        <Moved>
          <StepHeader
            step={STEPS.divisions}
            title="Select division schedule constraints"
            titleLines={2}
          />
        </Moved>
        <ControlsBusy.Provider value={busy}>
          <LeagueGrids
            rows={rows}
            gap={gap}
            draw={({ id, name, imageUrl, setup }) => (
              <LeagueGrid
                id={id}
                name={name}
                imageUrl={imageUrl}
                divisions={setup!.divisions}
                chosen={setup!.divisionIds.join(' ')}
                grouped={JSON.stringify(
                  Object.fromEntries(
                    setup!.divisions.flatMap(division => {
                      const group = groupOf(division.id)
                      return group == null
                        ? []
                        : [[division.id, group.interleagueGames[division.id]]]
                    })
                  )
                )}
                grids={grids}
                steps={gridSteps}
                scrollToKeyboard={scrollToKeyboard}
              />
            )}
          />
        </ControlsBusy.Provider>
      </View>
      {[
        {
          step: STEPS.gameRanks,
          kind: 'games' as const,
          title: 'Rank fields for games (optional)'
        },
        {
          step: STEPS.practiceRanks,
          kind: 'practices' as const,
          title: 'Rank fields for practices (optional)'
        }
      ].map(({ step, kind, title }) => (
        <View key={kind} style={narrow}>
          <Moved>
            <StepHeader step={step} title={title} titleLines={2} />
          </Moved>
          <RunRows
            testID={`rank-${kind}`}
            rows={rows}
            line={row =>
              row.setup == null ? row.error : ranksLabel(row.setup, kind)
            }
            onOpen={row => () => {
              leave(() => {
                onOpenRanks(row.id, kind, season)
              })
            }}
          />
        </View>
      ))}
      <View style={narrow}>
        <Moved style={styles.section}>
          <StepHeader step={STEPS.other} title="Other constraints" />
          <CardThemeScope>
            <ListCard>
              <ListRow
                title="Count interdivision games in both divisions"
                titleNumberOfLines={0}
                subtitle="Interdivision and interleague games count in both teams’ records and stats. When off, the visitors’ division doesn’t show them."
                subtitleNumberOfLines={0}
                toggle
                checked={run.countInBoth}
                onPress={() => {
                  setRunCountInBoth(client, leagueId, !run.countInBoth)
                }}
                end={<Switch value={run.countInBoth} />}
              />
              <ListRow
                title="Avoid manager/head coach double bookings"
                titleNumberOfLines={0}
                toggle
                checked={coaches}
                disabled={busy || partial}
                onPress={() => {
                  chooseCoaches(!coaches).catch(() => undefined)
                }}
                end={<Switch value={coaches} disabled={busy || partial} />}
              />
            </ListCard>
          </CardThemeScope>
          <StepHeader
            title="Early warnings"
            note={partial ? undefined : String(checks.length)}
          />
        </Moved>
        <EarlyWarnings checks={partial ? undefined : checks} gap={gap} />
        <MovedReveal
          shown={latest != null}
          gapBefore={gap}
          style={styles.previous}
        >
          {latest != null && (
            <>
              <Button
                label="Show previous schedule preview"
                kind="secondary"
                onPress={() => {
                  onOpenPreview(latest.id, season)
                }}
              />
              <Text style={styles.meta}>{latestLabel(latest)}</Text>
            </>
          )}
        </MovedReveal>
        <Moved style={styles.section}>
          <EasedHolds>
            <Button
              label="Build Schedule"
              disabled={busy || building || partial || !buildable(checks)}
              onPress={() => {
                build({ mode: 'full', practices: true }).catch(() => undefined)
              }}
            />
            <Button
              label="Clear games and practices…"
              kind="secondary"
              disabled={
                busy || building || stale || setup.divisions.length === 0
              }
              onPress={() => {
                setClearing(true)
              }}
            />
            <Button
              label="Send notifications…"
              kind="secondary"
              // A league still to be read has divisions the sheet would miss.
              disabled={
                busy ||
                building ||
                stale ||
                partial ||
                rows.every(row => row.setup?.divisions.length === 0)
              }
              onPress={() => {
                setSentForLeague(undefined)
                setSending(true)
              }}
            />
          </EasedHolds>
        </Moved>
        <MovedReveal shown={sentForLeague === leagueId} gapBefore={gap}>
          <Text accessibilityLiveRegion="polite" style={styles.meta}>
            Schedule notifications sent.
          </Text>
        </MovedReveal>
        <MovedReveal
          shown={listed.length > 0}
          size={String(listed.length)}
          gapBefore={gap}
          style={styles.section}
        >
          <StepHeader title="Needs rescheduling" note={String(listed.length)} />
          <View testID="needs-rescheduling">
            <CardThemeScope>
              <ListCard>
                {listed.map(game => (
                  <ListRow
                    key={`${game.previewId}:${game.gameKey}`}
                    title={`${game.awayTeamName} at ${game.homeTeamName}`}
                    subtitle={`${rescheduleReasonLabel(game.reason)}\n${gameTimeLabel(game, game.timezone, zone)}`}
                    subtitleNumberOfLines={3}
                  />
                ))}
              </ListCard>
            </CardThemeScope>
          </View>
          <EasedHolds>
            <Button
              label="Recalculate just these teams"
              disabled={busy || building || partial}
              onPress={() => {
                build({
                  mode: 'partial',
                  existing: 'replace',
                  teamIds: [
                    ...new Set(
                      listed.flatMap(game => [game.homeTeamId, game.awayTeamId])
                    )
                  ]
                }).catch(() => undefined)
              }}
            />
            <Button
              label="Recalculate everything"
              kind="secondary"
              disabled={busy || building || partial || !buildable(checks)}
              onPress={() => {
                build({ mode: 'full', practices: true }).catch(() => undefined)
              }}
            />
          </EasedHolds>
        </MovedReveal>
      </View>
    </MoveScope>,
    <>
      {scheduleBuild.modal}
      {clearing && (
        <ScheduleClearSheet
          key={leagueId}
          client={client}
          leagueId={leagueId}
          setup={setup}
          onClose={() => {
            setClearing(false)
          }}
          onCleared={() => {
            setClearing(false)
            setRevision(value => value + 1)
          }}
        />
      )}
      {sending && (
        <ScheduleSendSheet
          key={leagueId}
          client={client}
          leagueId={leagueId}
          runLeagueIds={run.leagues.map(league => league.leagueId)}
          divisions={divisionsToSend(rows, groups)}
          onClose={() => {
            setSending(false)
          }}
          onSent={() => {
            setSending(false)
            setSentForLeague(leagueId)
            setRevision(value => value + 1)
          }}
        />
      )}
      {asking != null && (
        <ChoiceSheet
          visible={asking.open}
          title={existingWords(asking.existing).title}
          choices={[
            {
              label: 'Replace them',
              opensModal: true,
              detail: existingWords(asking.existing).replace,
              onPress: () => {
                build({
                  mode: 'full',
                  existing: 'replace',
                  practices: true
                }).catch(() => undefined)
              }
            },
            {
              label: 'Work around them',
              opensModal: true,
              detail: existingWords(asking.existing).workAround,
              onPress: () => {
                build({
                  mode: 'full',
                  existing: 'workAround',
                  practices: true
                }).catch(() => undefined)
              }
            }
          ]}
          onClose={() => {
            setAsking({ ...asking, open: false })
          }}
        />
      )}
      {sizedGroup != null && (
        <ChoiceSheet
          title={`${sizedGroup.name}: field size`}
          choices={FIELD_SIZES.map(size => ({
            label: fieldSizeLabel(size),
            detail:
              size ===
              scheduledGroups.find(({ group }) => group === sizedGroup)
                ?.settings?.fieldSize
                ? 'Chosen'
                : undefined,
            onPress: () => {
              saveGroup(sizedGroup.id, { fieldSize: size })
            }
          }))}
          onClose={() => {
            setSizing(undefined)
          }}
        />
      )}
      {editedDivision != null && editing?.column === 'fieldSize' && (
        <ChoiceSheet
          title={`${editedDivision.name}: field size`}
          choices={FIELD_SIZES.map(size => ({
            label: fieldSizeLabel(size),
            detail:
              size === editedDivision.settings.fieldSize ? 'Chosen' : undefined,
            onPress: () => {
              saveSettings(editedDivision, { fieldSize: size }).catch(
                () => undefined
              )
            }
          }))}
          onClose={close}
        />
      )}
      {editedDivision != null && editing?.column === 'doubleheaders' && (
        <ChoiceSheet
          title={`${editedDivision.name}: doubleheaders`}
          choices={DOUBLEHEADERS.map(value => ({
            label: doubleheadersLabel(value),
            detail:
              value === 'never'
                ? 'No team plays twice in a day'
                : value === 'ifNecessary'
                  ? 'Only when the games don’t fit otherwise'
                  : 'Teams may play twice in a day',
            onPress: () => {
              saveSettings(editedDivision, { doubleheaders: value }).catch(
                () => undefined
              )
            }
          }))}
          onClose={close}
        />
      )}
    </>
  )
}

/**
 * A row's second line, in the colours of the card it is on: new words fade in
 * in the old ones' place. With none to say yet it is still a line high, so the
 * title above it stands where it will once they come.
 */
function RowLine({ words }: { words: string }): React.ReactElement {
  const styles = getStyles(useTheme())
  const empty = words === ''
  return (
    <InPlaceFade id={words}>
      <Text
        style={styles.rowDetail}
        numberOfLines={1}
        aria-hidden={empty ? true : undefined}
      >
        {empty ? '\u00a0' : words}
      </Text>
    </InPlaceFade>
  )
}

/**
 * A row for each league of the run, opening what `onOpen` answers for it: a
 * league added grows in, and one taken out shrinks away.
 */
function RunRows({
  rows,
  line,
  onOpen,
  testID
}: {
  rows: readonly RunRow[]
  /** What stands under the league's name. */
  line: (row: RunRow) => string
  onOpen: (row: RunRow) => (() => void) | undefined
  /** Each row's, with its league's id after it. */
  testID: string
}): React.ReactElement {
  return (
    <FieldRowsCard
      fields={rows}
      row={row => {
        const said = line(row)
        return (
          <View testID={`${testID}-${row.id}`}>
            <ListRow
              group={{
                kind: 'league',
                id: row.id,
                name: row.name,
                uri: row.imageUrl
              }}
              title={row.name}
              accessibilityLabel={[row.name, said].filter(Boolean).join(', ')}
              detailContent={<RowLine words={said} />}
              onPress={onOpen(row)}
            />
          </View>
        )
      }}
    />
  )
}

/**
 * The early warnings: the yellow card, or that there are none; neither until
 * every league is read, when the right one comes in. On the web with motion on
 * one fades over the other in a box that grows or shrinks once between them.
 * On the phones each has a box of its own, one growing just as the other
 * shrinks: one box around both would learn the height of a line that comes or
 * goes in the card on the JS thread, a frame late. With Reduce Motion on each
 * comes and goes where it stands: a box whose height changes would not fade
 * over to a new place on the page.
 */
export function EarlyWarnings({
  checks,
  gap
}: {
  /** Undefined until every league of the run is read. */
  checks: SchedulingCheck[] | undefined
  gap: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const reduced = useMotionPreference(true)
  const known = checks != null
  // What goes, goes as it was last drawn.
  const kept = useRef<SchedulingCheck[]>([])
  if (known) kept.current = checks
  const lines = kept.current.map(check => ({
    key: `${check.divisionId}:${check.kind}:${check.message}`,
    text: `${check.blocking ? 'Must fix: ' : ''}${check.message}`
  }))
  const none = lines.length === 0
  const note = <Text style={styles.meta}>No early warnings.</Text>
  return reduced || Platform.OS !== 'web' ? (
    <>
      <MovedReveal shown={known && none} gapBefore={gap}>
        {note}
      </MovedReveal>
      <WarningLines
        testID="early-warnings"
        gap={gap}
        lines={known ? lines : []}
      />
    </>
  ) : (
    <Reveal shown={known} resizes gapBefore={gap}>
      <InPlaceFade id={none ? 'none' : 'card'}>
        {none ? note : <WarningCard testID="early-warnings" lines={lines} />}
      </InPlaceFade>
    </Reveal>
  )
}

/**
 * Each league's division grid, the run's own first: one that joins the run
 * grows in once it is read, and one that leaves shrinks away. A season with no
 * divisions says so in its place.
 */
function LeagueGrids({
  rows,
  gap,
  draw
}: {
  rows: readonly RunRow[]
  /** The gap the page leaves before each part. */
  gap: number
  draw: (row: RunRow) => React.ReactElement
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { entries, gone } = useLeaving(rows, rowId)
  return (
    <>
      {entries.map(({ key, item, shown }) => {
        const count = item.setup?.divisions.length
        return (
          <React.Fragment key={key}>
            <MovedReveal
              shown={shown && count === 0}
              gapBefore={gap}
              onGone={() => {
                if (!shown) gone(key)
              }}
            >
              <Text style={styles.meta}>
                {item.added
                  ? `${item.name} has no divisions in this season yet.`
                  : 'This season has no divisions yet.'}
              </Text>
            </MovedReveal>
            <MovedReveal
              shown={shown && count != null && count > 0}
              size={String(count)}
              gapBefore={gap}
              onGone={() => {
                if (!shown) gone(key)
              }}
            >
              {shown && count != null && count > 0 && draw(item)}
            </MovedReveal>
          </React.Fragment>
        )
      })}
    </>
  )
}

const rowId = ({ id }: RunRow): string => id

/** What the grids ask of the screen; `leagueId` is the grid's own league. */
interface GridSteps {
  /** Chooses a division, or leaves it out. */
  toggle: (leagueId: string, divisionId: string) => void
  edit: (divisionId: string, column: GridColumn) => void
  saveNumber: (
    divisionId: string,
    column: NumberColumn,
    value: number
  ) => Promise<string | null>
  chooseDays: (divisionId: string, preferGameOn: GameWeekPart) => Promise<void>
  openDivision: (leagueId: string, divisionId: string) => void
  openDivisionPage: (divisionId: string) => void
}

/**
 * One league's grid. Memoized, on what it shows: a tap, a save or a read of
 * one league draws no other league's.
 */
const LeagueGrid = React.memo(function LeagueGrid({
  id,
  name,
  imageUrl,
  divisions,
  chosen,
  grouped,
  grids,
  steps,
  scrollToKeyboard
}: {
  id: string
  name: string
  imageUrl: string | null
  divisions: SetupDivision[]
  /** The ids of the divisions chosen, a space between them. */
  chosen: string
  /** As JSON, the games between divisions of each one that is in a group. */
  grouped: string
  /** Where the screen finds each grid, by its league. */
  grids: React.RefObject<Map<string, DivisionScheduleGridHandle>>
  steps: GridSteps
  scrollToKeyboard: ReturnType<typeof scrollPageToKeyboard>
}): React.ReactElement {
  const games = JSON.parse(grouped) as Record<string, number | undefined>
  const { edit, saveNumber, chooseDays, openDivisionPage } = steps
  return (
    <DivisionScheduleGrid
      ref={handle => {
        if (handle == null) grids.current.delete(id)
        else grids.current.set(id, handle)
      }}
      leagueEmblem={{ kind: 'league', id, name, uri: imageUrl }}
      groupOf={divisionId => {
        const interleague = games[divisionId]
        return interleague == null ? undefined : { interleague }
      }}
      divisions={divisions}
      selectedIds={chosen.split(' ')}
      onToggle={divisionId => {
        steps.toggle(id, divisionId)
      }}
      onEdit={edit}
      onSaveNumber={saveNumber}
      onChooseDays={chooseDays}
      onOpenDivision={divisionId => {
        steps.openDivision(id, divisionId)
      }}
      onOpenDivisionPage={openDivisionPage}
      scrollToKeyboard={scrollToKeyboard}
    />
  )
})

/** What a group plays at alike, in each of its divisions. */
const GROUP_SETTINGS = ['fieldSize', 'gameMinutes', 'bufferMinutes'] as const

/**
 * Why a run can't be built with these groups: a division that plays fewer
 * games in all than its games against its group's other divisions.
 */
export function overTotal(
  groups: RunState['groups'],
  divisions: ReadonlyArray<Pick<SetupDivision, 'id' | 'name' | 'settings'>>
): string | undefined {
  for (const group of groups)
    for (const { id, name, settings } of divisions)
      if (
        group.divisionIds.includes(id) &&
        group.interleagueGames[id] > settings.regularGames
      )
        return overGames({
          name,
          games: settings.regularGames,
          interleague: group.interleagueGames[id]
        })
  return undefined
}

export const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
  section: { gap: theme.rem(1) },
  previous: { gap: theme.rem(0.25) },
  narrow: { width: '100%' as const, alignSelf: 'center' as const },
  tableSection: { alignSelf: 'center' as const, maxWidth: '100%' as const },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  // As `ListRow` draws a row's subtitle.
  rowDetail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))
