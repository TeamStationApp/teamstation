import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  type ScrollView,
  Switch,
  Text,
  View
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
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
import { buildable, schedulingChecks } from '../../common/schedulingChecks'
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
import {
  type NumberColumn,
  scrollPageToKeyboard
} from '../components/GridNumberCell'
import { useSceneReveals } from '../components/sceneShown'
import { useScheduleBuild } from '../components/ScheduleBuildModal'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { edgeMarginRem } from '../layout/margins'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  DivisionScheduleGrid,
  type DivisionScheduleGridHandle,
  type GridColumn
} from './DivisionScheduleGrid'
import { waitForPracticeSettings } from './practiceSettingsWrites'
import { ScheduleClearSheet } from './ScheduleClearSheet'
import { gameTimeLabel } from './SchedulePreviewScreen'
import { ScheduleSendSheet } from './ScheduleSendSheet'
import { MockAutoScheduler } from './schedulingMock/MockAutoScheduler'
import { readEverySeason } from '../../common/seasons'
import { type RankKind, type RealSeason, seed } from './schedulingMock/mockStore'

/** UI mockup: the screen draws the multi-league mock over its real setup. */
const MOCKUP = true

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
const STEPS = stepNumbers(['fields', 'divisions'])

/** The run's chosen divisions, in the league's order. */
export function chosenDivisions(setup: ScheduleSetup): SetupDivision[] {
  return setup.divisions.filter(division =>
    setup.divisionIds.includes(division.id)
  )
}

/**
 * A league's Auto-Scheduler: the venues and fields the league plays on, and
 * the setup of its next schedule. Its admin chooses divisions, sets each one's
 * numbers in a grid, chooses the fields, reads the early warnings, and
 * builds.
 */
export function AutoSchedulerScreen({
  client,
  leagueId,
  leagueName,
  onFieldManager,
  onOpenDivision,
  onOpenDivisionPage,
  onOpenPracticePreview,
  onOpenPreview,
  onFieldManagerFor,
  onOpenGroups,
  onOpenRanks,
  onOpenLeagueSearch,
  onOpenSeasons,
  onOpenLeague
}: {
  client: TeamStationClient
  leagueId: string
  leagueName?: string
  onFieldManager: () => void
  /** Opens a division's scheduling constraints. */
  onOpenDivision: (divisionId: string) => void
  /** Opens a division's own page. */
  onOpenDivisionPage: (divisionId: string) => void
  onOpenPracticePreview: (previewId: string) => void
  onOpenPreview: (previewId: string) => void
  /** Mockup: a run league's Field Manager. */
  onFieldManagerFor?: (leagueId: string) => void
  onOpenGroups?: () => void
  onOpenRanks?: (kind: RankKind, leagueId: string) => void
  /** Mockup: step 1's league search. */
  onOpenLeagueSearch?: () => void
  /** Mockup: a run league's seasons. */
  onOpenSeasons?: (leagueId: string) => void
  /** Mockup: a league's own page. */
  onOpenLeague?: (leagueId: string) => void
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
  const [mockReady, setMockReady] = useState(false)
  useEffect(() => {
    if (setup == null || mockReady) return
    let real: RealSeason[] = []
    const done = (name: string, imageUrl: string | null): void => {
      seed(leagueId, name, imageUrl, setup, real)
      setMockReady(true)
    }
    readEverySeason(client, leagueId)
      .then(
        seasons => {
          real = seasons.map(season => ({
            id: season.id,
            name: season.name,
            startsOn: season.startsOn,
            endsOn: season.endsOn,
            divisionIds: season.divisions.map(d => d.id)
          }))
        },
        () => undefined
      )
      .then(async () => await client.group({ kind: 'league', id: leagueId }))
      .then(
        detail => {
          const group = detail.group as { name?: string; imageUrl?: string | null }
          done(group.name ?? leagueName ?? 'Your league', group.imageUrl ?? null)
        },
        () => {
          done(leagueName ?? 'Your league', null)
        }
      )
  }, [client, leagueId, leagueName, setup, mockReady])
  useEffect(() => {
    const current = begin()
    setError('')
    // What was saved before this read is in its answer; a save that lands
    // after it began is not, and is kept over that answer.
    setStale(false)
    stored.current.clear()
    reading.current = Promise.all([
      client.scheduleSetup(leagueId),
      client.gamesToReschedule(leagueId),
      // Without it the screen still works; there is just no button.
      Promise.resolve()
        .then(async () => await client.latestSchedulePreview(leagueId))
        .catch(() => null)
    ]).then(
      ([found, listed, last]) => {
        if (!current()) return true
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
  }, [client, leagueId, revision, reveals, begin])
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
        if (request === 'practices') onOpenPracticePreview(preview.id)
        else onOpenPreview(preview.id)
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
        const answer = await client.saveScheduleSetup(leagueId, choice)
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
    [client, leagueId]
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
      const saved = await client.saveScheduleSettings(division.id, {
        ...division.settings,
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
  if (setup == null)
    return (
      // The same scroll view as the loaded screen's, which holds this ref
      // from its first render: a ref handed to it later never reaches it.
      <Screen scrollRef={page}>
        <View style={styles.page}>
          <Text accessibilityRole="header" style={styles.title}>
            Auto-Scheduler
          </Text>
          {error === '' ? (
            <ActivityIndicator accessibilityLabel="Loading the Auto-Scheduler" />
          ) : (
            <>
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
              <Button
                label="Retry"
                onPress={() => {
                  setRevision(value => value + 1)
                }}
              />
            </>
          )}
        </View>
      </Screen>
    )
  if (MOCKUP)
    return (
      <Screen scrollRef={page} wide>
        {mockReady ? (
          <MockAutoScheduler
            onFieldManager={id => {
              if (onFieldManagerFor != null) onFieldManagerFor(id)
              else onFieldManager()
            }}
            onOpenGroups={() => onOpenGroups?.()}
            onOpenLeagueSearch={() => onOpenLeagueSearch?.()}
            onOpenSeasons={id => onOpenSeasons?.(id)}
            onOpenLeague={id => onOpenLeague?.(id)}
            onOpenRanks={(kind, id) => onOpenRanks?.(kind, id)}
            onOpenDivision={onOpenDivision}
            onOpenDivisionPage={onOpenDivisionPage}
          />
        ) : (
          <ActivityIndicator accessibilityLabel="Loading the Auto-Scheduler" />
        )}
      </Screen>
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
      onOpenDivision(divisionId)
    })
  }
  const openFieldManager = (): void => {
    leave(onFieldManager)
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
  return (
    <Screen scrollRef={page} wide contentStyle={tableSide}>
      <View style={styles.page}>
        <View style={narrow}>
          <Text accessibilityRole="header" style={styles.title}>
            Auto-Scheduler
          </Text>
          {leagueName != null && <Text style={styles.meta}>{leagueName}</Text>}
          <StepHeader
            step={STEPS.fields}
            title="Select fields to use in your schedule"
          />
          <CardThemeScope>
            <ListCard>
              <ListRow
                title="Field Manager"
                subtitle="Find, claim and set up the venues and fields your league plays on"
                emblemIcon="stadium"
                onPress={openFieldManager}
              />
            </ListCard>
          </CardThemeScope>
          {error !== '' && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
          {stale && (
            <Button
              label="Retry"
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          )}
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
          <StepHeader
            step={STEPS.divisions}
            title="Select division schedule constraints"
          />
          {setup.divisions.length === 0 ? (
            <Text style={styles.meta}>This league has no divisions yet.</Text>
          ) : (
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
          )}
        </View>
        <View style={narrow}>
          <StepHeader title="Other constraints" />
          <CardThemeScope>
            <ListCard>
              <ListRow
                title="Avoid manager/head coach double bookings"
                titleNumberOfLines={0}
                end={
                  <Switch
                    accessibilityLabel="Avoid manager/head coach double bookings"
                    value={setup.avoidHeadCoachConflicts ?? true}
                    disabled={busy}
                    onValueChange={value => {
                      choose(
                        { avoidHeadCoachConflicts: value },
                        setup.avoidHeadCoachConflicts ?? true
                      ).catch(() => undefined)
                    }}
                  />
                }
              />
            </ListCard>
          </CardThemeScope>
          <StepHeader title="Early warnings" note={String(checks.length)} />
          {checks.length === 0 ? (
            <Text style={styles.meta}>No early warnings.</Text>
          ) : (
            <View style={styles.warnings} testID="early-warnings">
              {checks.map(check => (
                <Text
                  key={`${check.kind}:${check.message}`}
                  style={styles.warning}
                >
                  {check.blocking ? 'Must fix: ' : ''}
                  {check.message}
                </Text>
              ))}
            </View>
          )}
          {latest != null && (
            <View style={styles.previous}>
              <Button
                label="Show previous schedule preview"
                kind="secondary"
                onPress={() => {
                  onOpenPreview(latest.id)
                }}
              />
              <Text style={styles.meta}>{latestLabel(latest)}</Text>
            </View>
          )}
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
          {sentForLeague === leagueId && (
            <Text accessibilityLiveRegion="polite" style={styles.meta}>
              Schedule notifications sent.
            </Text>
          )}
          {toReschedule.length > 0 && (
            <>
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
            </>
          )}
        </View>
      </View>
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
    </Screen>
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
