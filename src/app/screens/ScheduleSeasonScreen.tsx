import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  type ScrollView,
  Switch,
  Text,
  View
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { seasonFields } from '../../common/autoScheduler/seasonZones'
import type { WindowPeriod } from '../../common/fieldAvailability'
import {
  asWindowPeriods,
  copyWindowPeriods,
  liveFieldIds,
  type ScheduleSettings,
  type ScheduleSetup,
  setupFieldDetail,
  type SetupSeason
} from '../../common/seasonScheduling'
import { FIELD_SIZES, fieldSizeLabel } from '../../common/venues'
import {
  Button,
  HandoffView,
  ListCard,
  ListRow,
  Screen,
  SectionHeader,
  useHandoff,
  useHeaderHandoff,
  useHeaderSlot
} from '../components'
import { ActionList, ActionRow } from '../components/ActionRow'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DangerText } from '../components/DangerText'
import { DateWindowsEditor } from '../components/DateWindowsEditor'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useLatestSave } from '../hooks/useLatestSave'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FieldPickerScene } from './FieldPickerScene'

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`
}

/**
 * A change of the season's settings, or one worked out from the settings as
 * they are when it is written, so one that waited behind another write
 * builds on that write.
 */
type Changes =
  | Partial<ScheduleSettings>
  | ((current: ScheduleSettings) => Partial<ScheduleSettings>)

/** What a failed write says. */
function failureText(failure: unknown): string {
  return failure instanceof Error && failure.message !== ''
    ? failure.message
    : 'That could not be saved. Try again.'
}

/**
 * One season of a league's next schedule: its game windows, which can
 * change on dates during the season, its blackout days, and which of its
 * teams are exhibition teams.
 */
export function ScheduleSeasonScreen({
  client,
  leagueId,
  seasonId,
  onOpenPractices,
  onNotice
}: {
  client: TeamStationClient
  leagueId: string
  seasonId: string
  onOpenPractices?: () => void
  /** A save went through: the shell's notice over the page. */
  onNotice?: (message: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [season, setSeason] = useState<SetupSeason | null>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState<ScheduleSetup>()
  const [picking, setPicking] = useState(false)
  const currentSeason = useRef(season)
  currentSeason.current = season
  const active = useRef(true)
  const screenKey = `${leagueId}:${seasonId}`
  const currentKey = useRef(screenKey)
  currentKey.current = screenKey
  const writes = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [leagueId, seasonId])
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  const { headerHeight } = useHeaderSlot()
  const handoff = useHandoff(headerHeight)
  const progress = handoff.progress
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Season Scheduling Constraints
          </Text>
        </HandoffView>
      ),
      [progress, styles.headerTitle]
    )
  )
  const [revision, setRevision] = useState(0)
  // How many times another season's windows were copied here: the windows
  // editor is keyed by it, so a copy remounts it with the copied hours, and
  // a change from an editor built before the copy is dropped.
  const copies = useRef(0)
  const [copied, setCopied] = useState(0)
  // Sent one at a time, each built as it goes from the latest answered
  // settings, whether the screen is still mounted or not: a save asked as
  // it closes still goes. Only showing the answer waits on it being open.
  const persist = async (changes: Changes): Promise<ScheduleSettings> => {
    const pending = writes.current.then(async () => {
      const before = currentSeason.current
      if (currentKey.current !== screenKey || before?.id !== seasonId)
        throw new Error('This season is no longer open here.')
      const saved = await client.saveScheduleSettings(before.id, {
        ...before.settings,
        ...(typeof changes === 'function' ? changes(before.settings) : changes)
      })
      if (currentKey.current === screenKey) {
        // The answered settings, windows included, over the latest season,
        // so its teams stay as they are now.
        const answered = (
          latest: SetupSeason | null | undefined
        ): SetupSeason | null | undefined =>
          latest == null
            ? latest
            : { ...latest, saved: true, settings: saved.settings }
        currentSeason.current = answered(currentSeason.current)
        if (active.current) setSeason(answered)
      }
      return saved.settings
    })
    writes.current = pending.then(
      () => undefined,
      () => undefined
    )
    return await pending
  }
  // The windows' saves: the week's and a copy's, joined while one is in
  // flight, sent through persist outside run, so they never set busy.
  const windowsSave = useLatestSave<
    { windows: WindowPeriod[] },
    { windows: WindowPeriod[] }
  >({
    apply: (record, change) => ({ ...record, ...change }),
    send: async change => ({ windows: (await persist(change)).windows }),
    onSend: () => {
      setError('')
    },
    onAnswer: notice => {
      if (notice !== '') onNotice?.(notice)
    },
    onFailure: failure => {
      setError(failureText(failure))
    }
  })
  const { mark, outside } = windowsSave
  // The league's other seasons with game windows, newest first.
  const [sources, setSources] = useState<SetupSeason[]>([])
  const [copying, setCopying] = useState(false)
  const [replacing, setReplacing] = useState<SetupSeason | null>(null)
  const begin = useLatestRequest()
  useEffect(() => {
    const current = begin()
    setError('')
    setSeason(undefined)
    setBusy(false)
    const since = mark()
    client.scheduleSetup(leagueId).then(
      setup => {
        if (!current()) return
        setSetup(setup)
        const found = setup.seasons.find(item => item.id === seasonId)
        setSeason(found ?? null)
        if (found != null) outside({ windows: found.settings.windows }, since)
        setSources(
          setup.seasons
            .filter(
              item => item.id !== seasonId && item.settings.windows.length > 0
            )
            .sort((a, b) =>
              a.settings.startsOn === b.settings.startsOn
                ? a.name.localeCompare(b.name)
                : b.settings.startsOn.localeCompare(a.settings.startsOn)
            )
        )
      },
      () => {
        if (current()) setError('The season could not load. Try again.')
      }
    )
  }, [client, leagueId, seasonId, revision, begin, mark, outside])
  const run = useCallback(
    async (work: () => Promise<void>, done: string): Promise<void> => {
      const key = currentKey.current
      const current = (): boolean =>
        active.current && currentKey.current === key
      setBusy(true)
      setError('')
      try {
        await work()
        if (current()) onNotice?.(done)
      } catch (failure) {
        if (current()) setError(failureText(failure))
      } finally {
        if (current()) setBusy(false)
      }
    },
    [onNotice]
  )
  if (season == null)
    return (
      // The loaded screen's own Screen, which keeps the scroll ref it
      // mounted with.
      <Screen scrollRef={page}>
        <View style={styles.page}>
          {season === null ? (
            <Text style={styles.meta}>
              This season is no longer part of the league.
            </Text>
          ) : error === '' ? (
            <ActivityIndicator accessibilityLabel="Loading the season" />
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
  const settings = season.settings
  // The windows as their latest save shows them, before it answers.
  const windows = windowsSave.latest?.windows ?? settings.windows
  const save = (changes: Changes, done: string): void => {
    run(async () => {
      await persist(changes)
    }, done).catch(() => undefined)
  }
  // The periods are checked here as the server checks them, so a date that
  // would overlap another period says why without a round trip.
  const valid = (periods: WindowPeriod[]): boolean => {
    try {
      asWindowPeriods(periods)
      return true
    } catch (failure) {
      setError(`${(failure as Error).message}.`)
      return false
    }
  }
  const setWindows = (periods: WindowPeriod[], done: string): void => {
    if (valid(periods))
      windowsSave.save({ windows: periods }, done).catch(() => undefined)
  }
  const copyFrom = (source: SetupSeason): void => {
    // The copy keeps its place after this season's first window day, and is
    // cut only at the season's own last day: the windows it replaces don't
    // bound it.
    const periods = copyWindowPeriods(source.settings, {
      startsOn: settings.startsOn,
      endsOn: season.seasonDates?.endsOn ?? settings.endsOn
    })
    if (periods.length === 0) {
      setError(`${source.name}’s windows all fall after this season ends.`)
      return
    }
    if (!valid(periods)) return
    // The copy replaces every window, so it overtakes whatever a week was
    // still holding: the editor remounts with the copied hours, and a save
    // its weeks ask as they go is dropped.
    copies.current += 1
    setCopied(copies.current)
    windowsSave
      .save({ windows: periods }, `Game windows copied from ${source.name}.`)
      .catch(() => undefined)
  }
  return (
    <Screen scrollRef={page} onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Season Scheduling Constraints
          </Text>
          <Text style={styles.meta}>{season.name}</Text>
        </View>
        <Text style={styles.meta}>Times are local to each field.</Text>
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <SectionHeader title="Time Windows" note={String(windows.length)} />
        <Text style={styles.meta}>
          When games may be played each week. A period is in force from its
          start through its end date or, with none, until the next period
          begins. Days no period covers have no games.
        </Text>
        <DateWindowsEditor
          key={copied}
          label="Windows"
          value={windows}
          empty="No time windows. No games can be scheduled."
          today={settings.startsOn}
          // The season's own last day: its settings' dates are its windows'.
          endDate={season.seasonDates?.endsOn ?? settings.endsOn}
          requireEnd
          disabled={busy}
          saving={windowsSave.pending != null}
          scrollToKeyboard={scrollToKeyboard}
          onChange={periods => {
            if (copies.current !== copied) return
            setWindows(periods, 'Time windows saved.')
          }}
        />
        {sources.length > 0 && (
          <View style={styles.copy}>
            <Button
              label="Copy from another season"
              kind="secondary"
              disabled={busy}
              onPress={() => {
                setCopying(true)
              }}
            />
          </View>
        )}
        <SectionHeader
          title="Blackout days"
          note={String(
            settings.blackouts.length + (settings.timedBlackouts?.length ?? 0)
          )}
        />
        <BlackoutDatesEditor
          value={settings.blackouts}
          timedValue={settings.timedBlackouts}
          onTimedChange={timedBlackouts => {
            save({ timedBlackouts }, 'Blackout days saved.')
          }}
          disabled={busy}
          today={settings.startsOn}
          empty="No blackout days. Games may be played any day of the season."
          onChange={blackouts => {
            save({ blackouts }, 'Blackout days saved.')
          }}
        />
        {onOpenPractices != null && (
          <ListCard>
            <ListRow title="Practices" onPress={onOpenPractices} />
          </ListCard>
        )}
        <SectionHeader title="Choose required field size" />
        <ActionList bounded>
          {FIELD_SIZES.map(size => (
            <ActionRow
              key={size}
              title={fieldSizeLabel(size)}
              end={
                <Switch
                  accessibilityLabel={`Required field size ${fieldSizeLabel(size)}`}
                  value={settings.fieldSize === size}
                  disabled={busy}
                  onValueChange={() => {
                    if (settings.fieldSize !== size)
                      save(
                        current => ({
                          fieldSize: size,
                          fieldIds: (current.fieldIds ?? []).filter(
                            id =>
                              setup?.fields.some(
                                field =>
                                  field.id === id &&
                                  !field.deleted &&
                                  field.sizes.includes(size)
                              ) === true
                          )
                        }),
                        'Field size saved.'
                      )
                  }}
                />
              }
            />
          ))}
        </ActionList>
        <SectionHeader
          title="Select fields to use"
          actions={[
            {
              label: 'Add field',
              accessibilityLabel: 'Add a field from the registry',
              onPress: () => {
                setPicking(true)
              }
            }
          ]}
        />
        <ListCard>
          {setup?.fields.map(field => {
            // A cached, previously chosen field can still be removed.
            if (
              field.sizes.length === 0 &&
              settings.fieldIds?.includes(field.id) !== true
            )
              return null
            const compatible =
              !field.deleted && field.sizes.includes(settings.fieldSize)
            return (
              <View
                key={field.id}
                style={!compatible ? styles.unavailable : undefined}
              >
                <CheckRow
                  label={`${field.name}, ${field.venueName}`}
                  detail={setupFieldDetail(field)}
                  checked={settings.fieldIds?.includes(field.id) ?? false}
                  disabled={busy || !compatible}
                  onToggle={() => {
                    const selecting =
                      settings.fieldIds?.includes(field.id) !== true
                    save(
                      current => ({
                        fieldIds: selecting
                          ? [
                              ...new Set([
                                ...(current.fieldIds ?? []),
                                field.id
                              ])
                            ]
                          : (current.fieldIds ?? []).filter(
                              id => id !== field.id
                            )
                      }),
                      'Fields saved.'
                    )
                  }}
                />
                {!compatible &&
                  settings.fieldIds?.includes(field.id) === true && (
                    <DangerText
                      label="Remove selection"
                      accessibilityLabel={`Remove unavailable selection ${field.name}`}
                      disabled={busy}
                      onPress={() => {
                        save(
                          current => ({
                            fieldIds: (current.fieldIds ?? []).filter(id =>
                              seasonFields(
                                setup.fields.filter(
                                  available => !available.deleted
                                ),
                                current
                              ).some(available => available.id === id)
                            )
                          }),
                          'Fields saved.'
                        )
                      }}
                    />
                  )}
                {!field.ours && setup.addedFieldIds.includes(field.id) && (
                  <DangerText
                    label="Remove"
                    accessibilityLabel={`Remove ${field.name}, ${field.venueName} from the list`}
                    disabled={busy}
                    onPress={() => {
                      run(async () => {
                        await persist(current => ({
                          fieldIds: (current.fieldIds ?? []).filter(
                            id => id !== field.id
                          )
                        }))
                        const next = await client.saveScheduleSetup(leagueId, {
                          seasonIds: setup.seasonIds,
                          fieldIds: liveFieldIds(setup).filter(
                            id => id !== field.id
                          ),
                          // Named, so another admin's added field stays.
                          removedFieldIds: [field.id]
                        })
                        if (active.current && currentKey.current === screenKey)
                          setSetup(next)
                      }, 'Field removed.').catch(() => undefined)
                    }}
                  />
                )}
              </View>
            )
          })}
        </ListCard>
        <SectionHeader
          title="Exhibition teams"
          note={String(season.exhibitionTeams)}
        />
        <Text style={styles.meta}>
          Check the teams that play only exhibition games. Each other team plays
          its exhibition games against them.
        </Text>
        {season.teams.length === 0 ? (
          <Text style={styles.meta}>This season has no teams yet.</Text>
        ) : (
          <ListCard>
            {season.teams.map(team => (
              <CheckRow
                key={team.id}
                label={team.name}
                detail={team.exhibition ? 'Exhibition team' : 'Participant'}
                checked={team.exhibition}
                disabled={busy}
                onToggle={() => {
                  run(async () => {
                    await client.setExhibitionTeam(
                      season.id,
                      team.id,
                      !team.exhibition
                    )
                    const teams = season.teams.map(item =>
                      item.id === team.id
                        ? { ...item, exhibition: !team.exhibition }
                        : item
                    )
                    const flagged = teams.filter(item => item.exhibition).length
                    if (!active.current || currentKey.current !== screenKey)
                      return
                    setSeason({
                      ...currentSeason.current!,
                      teams,
                      exhibitionTeams: flagged,
                      participants: teams.length - flagged
                    })
                  }, `${team.name} saved.`).catch(() => undefined)
                }}
              />
            ))}
          </ListCard>
        )}
      </View>
      {picking && setup != null && (
        <FieldPickerScene
          forGames
          client={client}
          onClose={() => {
            setPicking(false)
          }}
          onChooseField={chosen => {
            setPicking(false)
            run(async () => {
              const next = await client.saveScheduleSetup(leagueId, {
                seasonIds: setup.seasonIds,
                fieldIds: liveFieldIds(setup),
                addedFieldIds: [chosen.id],
                removedFieldIds: []
              })
              if (active.current && currentKey.current === screenKey)
                setSetup(next)
              await persist(current =>
                chosen.sizes.includes(current.fieldSize)
                  ? {
                      fieldIds: [
                        ...new Set([...(current.fieldIds ?? []), chosen.id])
                      ]
                    }
                  : {}
              )
            }, 'Field added.').catch(() => undefined)
          }}
        />
      )}
      {/*
        Picking a source over windows the season has turns this same sheet
        into the confirmation, rather than closing it and opening another:
        iOS presents one modal at a time, and won't present a second while
        the first is still sliding away.
      */}
      {(copying || replacing != null) && (
        <ChoiceSheet
          {...(replacing == null
            ? {
                title: 'Copy game windows from',
                choices: sources.map(source => ({
                  label: source.name,
                  detail: `${source.year} · ${plural(source.settings.windows.length, 'period')}`,
                  onPress: () => {
                    if (windows.length > 0) setReplacing(source)
                    else copyFrom(source)
                  }
                }))
              }
            : {
                title: 'Replace this season’s game windows?',
                choices: [
                  {
                    label: 'Replace game windows',
                    detail: `${replacing.name}’s windows take the place of this season’s ${plural(windows.length, 'period')}.`,
                    destructive: true,
                    onPress: () => {
                      copyFrom(replacing)
                    }
                  }
                ]
              })}
          onClose={() => {
            setCopying(false)
            setReplacing(null)
          }}
        />
      )}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  headerTitle: {
    fontSize: theme.rem(1),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  unavailable: { opacity: 0.4 },
  // At its own width under the pill that adds a window, as that pill is.
  copy: { alignItems: 'center' as const },
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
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
  }
}))
