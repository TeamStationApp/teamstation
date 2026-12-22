import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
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
import {
  DOUBLEHEADERS,
  doubleheadersLabel,
  liveFieldIds,
  type ScheduleSettings,
  type ScheduleSetup,
  type ScheduleSetupChoice,
  selectedFields,
  type SetupDivision
} from '../../common/divisionScheduling'
import { HttpError } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  type GameToReschedule,
  type LatestPreview,
  type PreviewRequest,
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
import { FieldRowsCard } from '../components/FieldRowsCard'
import {
  type NumberColumn,
  scrollPageToKeyboard
} from '../components/GridNumberCell'
import { InPlaceFade } from '../components/InPlaceFade'
import { Moved, MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { useScheduleBuild } from '../components/ScheduleBuildModal'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { edgeMarginRem } from '../layout/margins'
import { useInsets } from '../platform/safeArea'
import {
  clearRunLeft,
  readRunLeagues,
  readSchedulerRun,
  removeRunLeague,
  type RunLeague,
  seasonToRun,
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
import { NeedsSeason } from './NeedsSeason'
import { waitForPracticeSettings } from './practiceSettingsWrites'
import { ScheduleClearSheet } from './ScheduleClearSheet'
import { gameTimeLabel } from './SchedulePreviewScreen'
import { ScheduleSendSheet } from './ScheduleSendSheet'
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

/** One league of the run, as steps 2 and 3 list it. */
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
    added: true
  }
}

/** The run's chosen divisions, in the league's order. */
export function chosenDivisions(setup: ScheduleSetup): SetupDivision[] {
  return setup.divisions.filter(division =>
    setup.divisionIds.includes(division.id)
  )
}

/**
 * A league's Auto-Scheduler, on one of its seasons: the leagues its next
 * schedule takes in, each one's season, venues and fields, and the setup of
 * the schedule itself. Its admin chooses divisions, sets each one's numbers in
 * a grid, chooses the fields, reads the early warnings, and builds. A league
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
  onFieldManager,
  onOpenDivision,
  onOpenDivisionPage,
  onOpenPracticePreview,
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
  onOpenPracticePreview: (previewId: string, seasonId?: string) => void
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
  const [toReschedule, setToReschedule] = useState<GameToReschedule[]>([])
  // The league's last preview, built or published, to open again.
  const [latest, setLatest] = useState<LatestPreview | null>(null)
  /** The league as its rows name and picture it. */
  const [league, setLeague] = useState<{
    name: string
    imageUrl: string | null
  }>({ name: 'Your league', imageUrl: null })
  const [asking, setAsking] = useState<{ existing: number }>()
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
  const grid = useRef<DivisionScheduleGridHandle>(null)
  // The screen's own scroll view, which lifts an open grid cell above the
  // keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  /**
   * Saves the grid's open cell, if any. A tap on a native button leaves the
   * cell focused, with no blur to save it, so a build or a move to another
   * screen saves it first, and goes nowhere if the cell refuses its text.
   */
  const flush = async (): Promise<boolean> =>
    (await grid.current?.flush()) ?? true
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
    reading.current = Promise.all([
      // A number just typed on a priority table is in what this reads.
      fieldRanksSettled(client).then(async () => {
        const scheduled = toSchedule()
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
      client.gamesToReschedule(leagueId),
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
   * Builds a preview in the modal and opens it. A first build of divisions
   * that already have upcoming games asks whether to replace them or work
   * around them.
   */
  const build = async (
    request: PreviewRequest | 'practices'
  ): Promise<void> => {
    if (readyingRef.current) return
    readyingRef.current = true
    setReadying(true)
    setError('')
    try {
      if (!(await flush())) return
      // A cell's save still on its way, as when Build's tap blurred the
      // cell, lands first, so the build reads the numbers the grid shows.
      for (;;) {
        const pending = [...saving.current.values()]
        if (pending.length === 0) break
        await Promise.allSettled(pending)
      }
      await fieldRanksSettled(client)
      // The checks again, on what those saves stored.
      if (request !== 'practices' && request.mode === 'full' && setup != null) {
        const divisions = chosenDivisions(setup).map(item => ({
          ...item,
          ...stored.current.get(item.id)
        }))
        const fields = selectedFields(setup.fields, divisions)
        if (!buildable(schedulingChecks(divisions, fields))) return
      }
      const divisionIds =
        setup == null ? [] : chosenDivisions(setup).map(division => division.id)
      if (request === 'practices')
        await waitForPracticeSettings(client, divisionIds)
      const run =
        request === 'practices'
          ? scheduleBuild.runPractices(divisionIds)
          : scheduleBuild.run(request)
      readyingRef.current = false
      setReadying(false)
      const preview = await run
      if (preview != null) {
        if (request === 'practices') onOpenPracticePreview(preview.id, season)
        else onOpenPreview(preview.id, season)
      }
    } catch (failure) {
      const details =
        failure instanceof HttpError && isRecord(failure.details)
          ? failure.details
          : undefined
      if (details != null && typeof details.existingGames === 'number')
        setAsking({ existing: details.existingGames })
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
    if (!answered)
      return 'This division could not be read again. Retry, then save.'
    const latest = setupNow.current?.divisions.find(
      item => item.id === shown.id
    )
    const division = { ...(latest ?? shown), ...stored.current.get(shown.id) }
    try {
      // The field priorities are the priority table's own: left out, they
      // stay as stored.
      const { fieldRanks: _kept, ...settings } = division.settings
      const saved = await client.saveScheduleSettings(division.id, {
        ...settings,
        ...changes
      })
      stored.current.set(division.id, { settings: saved.settings })
      setSetup(current =>
        current == null
          ? current
          : {
              ...current,
              divisions: current.divisions.map(item =>
                item.id === division.id
                  ? { ...item, saved: true, settings: saved.settings }
                  : item
              )
            }
      )
      return null
    } catch (failure) {
      return failure instanceof Error && failure.message !== ''
        ? failure.message
        : 'That could not be saved. Try again.'
    }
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
        added: false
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
  const narrow = [
    styles.section,
    styles.narrow,
    { maxWidth: columnWidth - 2 * columnMargin }
  ]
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
  const divisions = chosenDivisions(setup)
  const fields = selectedFields(setup.fields, divisions)
  const checks = schedulingChecks(divisions, fields)
  const editedDivision =
    editing == null
      ? undefined
      : setup.divisions.find(division => division.id === editing.divisionId)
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
  const openDivision = (divisionId: string): void => {
    leave(() => {
      onOpenDivision(leagueId, divisionId, season)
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
    division: SetupDivision,
    column: NumberColumn,
    value: number
  ): Promise<string | null> => {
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
        arrangement={[inRun, failure, stale || unread].join('\n')}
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
        {/* The division table alone grows past the column, to the margins a
            phone has, so its columns fit on a wide screen; narrower than
            that, it and its heading sit in the middle. */}
      <View
        style={
            setup.divisions.length === 0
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
          <Reveal shown={setup.divisions.length === 0} gapBefore={gap}>
            <Text style={styles.meta}>This season has no divisions yet.</Text>
          </Reveal>
          <Reveal shown={setup.divisions.length > 0} gapBefore={gap}>
        </Moved>
            <DivisionScheduleGrid
              ref={grid}
              divisions={setup.divisions}
              selectedIds={setup.divisionIds}
              disabled={busy}
              onToggle={divisionId => {
                choose({
                  fieldIds: liveFieldIds(setup),
                  // Adds and removes nothing, whatever this screen last read.
                  addedFieldIds: [],
                  removedFieldIds: [],
                  divisionIds: setup.divisionIds.includes(divisionId)
                    ? setup.divisionIds.filter(id => id !== divisionId)
                    : [...setup.divisionIds, divisionId]
                }).catch(() => undefined)
              }}
              onEdit={edit}
              onSaveNumber={async (divisionId, column, value) =>
                await saveNumber(
                  // The grid shows only the setup's own divisions.
                  setup.divisions.find(item => item.id === divisionId)!,
                  column,
                  value
                )
              }
              onChooseDays={(divisionId, preferGameOn) => {
                storeSettings(
                  setup.divisions.find(item => item.id === divisionId)!,
                  { preferGameOn }
                ).then(
                  message => {
                    if (message != null) setError(message)
                  },
                  () => undefined
                )
              }}
              onOpenDivision={openDivision}
              onOpenDivisionPage={openDivisionPage}
              scrollToKeyboard={scrollPageToKeyboard(page)}
            />
          </Reveal>
      </View>
        <View style={narrow}>
          <Moved style={styles.section}>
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
            <React.Fragment key={kind}>
            <StepHeader step={step} title={title} titleLines={2} />
              <CardThemeScope>
                <ListCard>
                  <ListRow
                    testID={`rank-${kind}`}
                    group={{
                      kind: 'league',
                      id: leagueId,
                      name: league.name,
                      uri: league.imageUrl
                    }}
                    title={league.name}
                    accessibilityLabel={`${league.name}, ${ranksLabel(setup, kind)}`}
                    detailContent={<RowLine words={ranksLabel(setup, kind)} />}
                    onPress={() => {
                      leave(() => {
                        onOpenRanks(leagueId, kind, season)
                      })
                    }}
                  />
                </ListCard>
              </CardThemeScope>
            </React.Fragment>
          ))}
          <StepHeader step={STEPS.other} title="Other constraints" />
          <CardThemeScope>
            <ListCard>
              <ListRow
                title="Avoid manager/head coach double bookings"
                titleNumberOfLines={0}
                toggle
                checked={setup.avoidHeadCoachConflicts ?? true}
                disabled={busy}
                onPress={() => {
                  const value = setup.avoidHeadCoachConflicts ?? true
                  choose({ avoidHeadCoachConflicts: !value }, value).catch(
                    () => undefined
                  )
                }}
                end={
                  <Switch
                    value={setup.avoidHeadCoachConflicts ?? true}
                    disabled={busy}
                  />
                }
              />
            </ListCard>
          </CardThemeScope>
          <StepHeader title="Early warnings" note={String(checks.length)} />
        </Moved>
        <EarlyWarnings checks={checks} gap={gap} />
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
          <Button
            label="Build schedule"
            disabled={busy || building || !buildable(checks)}
            onPress={() => {
              build({ mode: 'full' }).catch(() => undefined)
            }}
          />
          <Button
            label="Build practices"
            disabled={busy || building || stale || divisions.length === 0}
            kind="secondary"
            onPress={() => {
              build('practices').catch(() => undefined)
            }}
          />
          <Button
            label="Clear games and practices…"
            kind="secondary"
            disabled={busy || building || stale || setup.divisions.length === 0}
            onPress={() => {
              setClearing(true)
            }}
          />
          <Button
            label="Send notifications…"
            kind="secondary"
            disabled={busy || building || stale || setup.divisions.length === 0}
            onPress={() => {
              setSentForLeague(undefined)
              setSending(true)
            }}
          />
        </Moved>
        <MovedReveal shown={sentForLeague === leagueId} gapBefore={gap}>
          <Text accessibilityLiveRegion="polite" style={styles.meta}>
            Schedule notifications sent.
          </Text>
        </MovedReveal>
        <MovedReveal
          shown={toReschedule.length > 0}
          size={String(toReschedule.length)}
          gapBefore={gap}
          style={styles.section}
        >
          <StepHeader
            title="Needs rescheduling"
            note={String(toReschedule.length)}
          />
          <View testID="needs-rescheduling">
            <CardThemeScope>
              <ListCard>
                {toReschedule.map(game => (
                  <ListRow
                    key={`${game.previewId}:${game.gameKey}`}
                    title={`${game.awayTeamName} at ${game.homeTeamName}`}
                    subtitle={`${rescheduleReasonLabel(game.reason)}\n${gameTimeLabel(game, game.timezone)}`}
                    subtitleNumberOfLines={3}
                  />
                ))}
              </ListCard>
            </CardThemeScope>
          </View>
          <Button
            label="Recalculate just these teams"
              disabled={busy || building}
            onPress={() => {
              build({
                mode: 'partial',
                existing: 'replace',
                teamIds: [
                  ...new Set(
                    toReschedule.flatMap(game => [
                      game.homeTeamId,
                      game.awayTeamId
                    ])
                  )
                ]
              }).catch(() => undefined)
            }}
          />
          <Button
            label="Recalculate everything"
            kind="secondary"
              disabled={busy || building || !buildable(checks)}
            onPress={() => {
              build({ mode: 'full' }).catch(() => undefined)
            }}
          />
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
          setup={setup}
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
          title={`These divisions already have ${asking.existing === 1 ? 'an upcoming game' : `${asking.existing} upcoming games`}`}
          choices={[
            {
              label: 'Replace them',
              detail:
                'Schedule your league’s upcoming games again. Played games, and games a team outside the league agreed to, stay.',
              onPress: () => {
                build({ mode: 'full', existing: 'replace' }).catch(
                  () => undefined
                )
              }
            },
            {
              label: 'Work around them',
              detail: 'Keep every upcoming game and schedule around it.',
              onPress: () => {
                build({ mode: 'full', existing: 'workAround' }).catch(
                  () => undefined
                )
              }
            }
          ]}
          onClose={() => {
            setAsking(undefined)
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
 * The early warnings: the yellow card, or that there are none, each growing
 * in as the other shrinks out. A line that comes or goes in the card moves
 * the ones under it.
 */
export function EarlyWarnings({
  checks,
  gap
}: {
  checks: SchedulingCheck[]
  gap: number
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // Worked out again on every draw of the screen: the same lines are the
  // same list to `useLeaving`.
  const said = JSON.stringify(checks)
  const lines = useMemo(() => JSON.parse(said) as SchedulingCheck[], [said])
  // As the last one goes, the card goes whole, with its lines as they were.
  const kept = useRef(lines)
  if (lines.length > 0) kept.current = lines
  const { entries, gone } = useLeaving(
    kept.current,
    check => `${check.divisionId}:${check.kind}:${check.message}`
  )
  const first = entries.findIndex(entry => entry.shown)
  return (
    <>
      <Reveal shown={lines.length === 0} gapBefore={gap}>
        <Text style={styles.meta}>No early warnings.</Text>
      </Reveal>
      <Reveal shown={lines.length > 0} gapBefore={gap}>
        <View style={styles.warnings} testID="early-warnings">
          {entries.map(({ key, item, shown, fresh }, index) => (
            <Reveal
              key={key}
              shown={shown}
              appear={fresh}
              gapBefore={index > first ? theme.rem(0.5) : 0}
              gapAfter={index < first ? theme.rem(0.5) : 0}
              onGone={() => {
                gone(key)
              }}
            >
              <Text style={styles.warning}>
                {item.blocking ? 'Must fix: ' : ''}
                {item.message}
              </Text>
            </Reveal>
          ))}
        </View>
      </Reveal>
    </>
  )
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
  },
  // Solid yellow with dark text in every theme, like a game's field warnings.
  warnings: {
    backgroundColor: '#FFD54F',
    borderRadius: theme.rem(0.75),
    padding: theme.rem(0.75),
    gap: theme.rem(0.5)
  },
  warning: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: '#211B00'
  }
}))
