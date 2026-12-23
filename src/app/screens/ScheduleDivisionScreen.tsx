import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { divisionFields } from '../../common/autoScheduler/divisionZones'
import {
  asWindowPeriods,
  copyWindowPeriods,
  liveFieldIds,
  type ScheduleSettings,
  type ScheduleSetup,
  type SetupDivision,
  setupFieldDetail
} from '../../common/divisionScheduling'
import type { WindowPeriod } from '../../common/fieldAvailability'
import { compareNames } from '../../common/nameOrder'
import { FIELD_SIZES, fieldSizeLabel, placeLabel } from '../../common/venues'
import {
  Button,
  HandoffView,
  ListCard,
  ListRow,
  Screen,
  StepHeader,
  stepNumbers,
  useHandoff,
  useHeaderHandoff,
  useHeaderSlot
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { BluePillButton } from '../components/BluePillButton'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet, type ChoiceSheetProps } from '../components/ChoiceSheet'
import { DangerText } from '../components/DangerText'
import { DateWindowsEditor } from '../components/DateWindowsEditor'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { InPlaceFade } from '../components/InPlaceFade'
import {
  dateArrangement,
  Moved,
  MoveScope,
  useErrorLine
} from '../components/Moved'
import { useKeptDialog } from '../components/PickerDialog'
import { Reveal } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useLatestSave } from '../hooks/useLatestSave'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FieldPickerScene } from './FieldPickerScene'
import { practiceSettingsSettled } from './practiceSettingsWrites'

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`
}

/** The practices row's subtitle: how many practice date windows the division has. */
function practiceWindowsText(count: number): string {
  return count === 0 ? 'No date windows yet' : plural(count, 'date window')
}

/** What the practices row says of the division's practice settings. */
interface PracticesSummary {
  /** How many practice date windows the division has. */
  windows: number
  /** How many other teams may share a team's practice slot. */
  shareTeams: number
}

/**
 * The practices row's whole subtitle: its date windows, then, when the
 * division's teams share practice slots, how many teams a slot holds.
 */
function practicesText({ windows, shareTeams }: PracticesSummary): string {
  const text = practiceWindowsText(windows)
  return shareTeams > 0 ? `${text} · ${1 + shareTeams} teams per slot` : text
}

/**
 * The division's last step, Schedule practices: one row, which opens Schedule
 * Practices, its subtitle the count of the division's practice date windows
 * and, when its teams share practice slots, how many teams a slot holds.
 * They are read on mount and again each time Schedule Practices, pushed
 * over this screen, pops; a save that screen sent as it closed answers first,
 * and its answer is what the row says. The row shows its title alone while
 * the read is out or after it failed. The summary is this step's own, so
 * reading it draws this row alone.
 */
function PracticesStep({
  client,
  divisionId,
  step,
  onOpen
}: {
  client: TeamStationClient
  divisionId: string
  step: number | undefined
  onOpen: () => void
}): React.JSX.Element {
  const [summary, setSummary] = useState<PracticesSummary>()
  const reveals = useSceneReveals()
  const begin = useLatestRequest()
  useEffect(() => {
    const current = begin()
    setSummary(undefined)
    practiceSettingsSettled(client, divisionId)
      .then(async saved => {
        if (saved != null || !current()) return saved
        return await client.practiceSettings(divisionId)
      })
      .then(
        practices => {
          if (practices != null && current())
            setSummary({
              windows: practices.blocks.length,
              shareTeams: practices.shareTeams
            })
        },
        () => undefined
      )
  }, [client, divisionId, reveals, begin])
  return (
    <>
      <StepHeader step={step} title="Schedule practices" />
      <CardThemeScope>
        <ListCard>
          <ListRow
            title="Schedule practices"
            subtitle={summary == null ? undefined : practicesText(summary)}
            onPress={onOpen}
          />
        </ListCard>
      </CardThemeScope>
    </>
  )
}

/**
 * A change of the division's settings, or one worked out from the settings as
 * they are when it is written, so one that waited behind another write
 * builds on that write.
 */
type Changes =
  | Partial<ScheduleSettings>
  | ((current: ScheduleSettings) => Partial<ScheduleSettings>)

const ignore = (): void => undefined

/** What a failed write says. */
function failureText(failure: unknown): string {
  return failure instanceof Error && failure.message !== ''
    ? failure.message
    : 'That could not be saved. Try again.'
}

/**
 * One division of a league's next schedule: its game windows, which can
 * change on dates during the division, its blackout days, and which of its
 * teams are exhibition teams.
 */
export function ScheduleDivisionScreen({
  client,
  leagueId,
  divisionId,
  onOpenPractices,
  onNotice
}: {
  client: TeamStationClient
  leagueId: string
  divisionId: string
  onOpenPractices?: () => void
  /** A save went through: the shell's notice over the page. */
  onNotice?: (message: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [division, setDivision] = useState<SetupDivision | null>()
  const [error, setError] = useState('')
  const errorLine = useErrorLine(error, division != null)
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState<ScheduleSetup>()
  const [picking, setPicking] = useState(false)
  const currentDivision = useRef(division)
  currentDivision.current = division
  const active = useRef(true)
  const screenKey = `${leagueId}:${divisionId}`
  const currentKey = useRef(screenKey)
  currentKey.current = screenKey
  const writes = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [leagueId, divisionId])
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
            Division Scheduling Constraints
          </Text>
        </HandoffView>
      ),
      [progress, styles.headerTitle]
    )
  )
  const [revision, setRevision] = useState(0)
  // How many times another division's windows were copied here: the windows
  // editor takes each copy as new windows, in new cards, and a change asked
  // before the copy is drawn is dropped.
  const copies = useRef(0)
  const [copied, setCopied] = useState(0)
  // Sent one at a time, each built as it goes from the latest answered
  // settings, whether the screen is still mounted or not: a save asked as
  // it closes still goes. Only showing the answer waits on it being open.
  const persist = async (changes: Changes): Promise<ScheduleSettings> => {
    const pending = writes.current.then(async () => {
      const before = currentDivision.current
      if (currentKey.current !== screenKey || before?.id !== divisionId)
        throw new Error('This division is no longer open here.')
      const saved = await client.saveScheduleSettings(before.id, {
        ...before.settings,
        ...(typeof changes === 'function' ? changes(before.settings) : changes)
      })
      if (currentKey.current === screenKey) {
        // The answered settings, windows included, over the latest division,
        // so its teams stay as they are now.
        const answered = (
          latest: SetupDivision | null | undefined
        ): SetupDivision | null | undefined =>
          latest == null
            ? latest
            : { ...latest, saved: true, settings: saved.settings }
        currentDivision.current = answered(currentDivision.current)
        if (active.current) setDivision(answered)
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
  // The league's other divisions with game windows, newest first.
  const [sources, setSources] = useState<SetupDivision[]>([])
  const copying = useKeptDialog()
  const [replacing, setReplacing] = useState<SetupDivision | null>(null)
  // What the copy sheet last said while it was up.
  const copySheet = useRef<Pick<ChoiceSheetProps, 'title' | 'choices'>>({
    title: '',
    choices: []
  })
  const begin = useLatestRequest()
  useEffect(() => {
    const current = begin()
    setError('')
    setDivision(undefined)
    setBusy(false)
    const since = mark()
    client.scheduleSetup(leagueId).then(
      setup => {
        if (!current()) return
        setSetup(setup)
        const found = setup.divisions.find(item => item.id === divisionId)
        setDivision(found ?? null)
        if (found != null) outside({ windows: found.settings.windows }, since)
        setSources(
          setup.divisions
            .filter(
              item => item.id !== divisionId && item.settings.windows.length > 0
            )
            .sort((a, b) =>
              a.settings.startsOn === b.settings.startsOn
                ? compareNames(a.name, b.name)
                : b.settings.startsOn.localeCompare(a.settings.startsOn)
            )
        )
      },
      () => {
        if (current()) setError('The division could not load. Try again.')
      }
    )
  }, [client, leagueId, divisionId, revision, begin, mark, outside])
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
  if (division == null)
    return (
      // The loaded screen's own Screen, which keeps the scroll ref it
      // mounted with.
      <Screen scrollRef={page}>
        <View style={styles.page}>
          {division === null ? (
            <Text style={styles.meta}>
              This division is no longer part of the league.
            </Text>
          ) : error === '' ? (
            <ActivityIndicator accessibilityLabel="Loading the division" />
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
  const settings = division.settings
  // The windows as their latest save shows them, before it answers.
  const windows = windowsSave.latest?.windows ?? settings.windows
  const steps = stepNumbers([
    'windows',
    'blackouts',
    'size',
    'fields',
    'exhibition',
    ...(onOpenPractices != null ? (['practices'] as const) : [])
  ])
  // The fields the list draws: one with a size, or one already chosen,
  // which can still be removed.
  const listedFields =
    setup?.fields.filter(
      field =>
        field.sizes.length > 0 || settings.fieldIds?.includes(field.id) === true
    ) ?? []
  const addField = (): void => {
    setPicking(true)
  }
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
  const copyFrom = (source: SetupDivision): void => {
    // The copy keeps its place after this division's first window day, and is
    // cut only at the division's own last day: the windows it replaces don't
    // bound it.
    const periods = copyWindowPeriods(source.settings, {
      startsOn: settings.startsOn,
      endsOn: division.divisionDates?.endsOn ?? settings.endsOn
    })
    if (periods.length === 0) {
      setError(`${source.name}’s windows all fall after this division ends.`)
      return
    }
    if (!valid(periods)) return
    // The copy replaces every window, so it overtakes whatever a week was
    // still holding: the editor draws the copied hours in new cards, and a
    // save the old weeks ask as they go is dropped.
    const replace = (): void => {
      copies.current += 1
      setCopied(copies.current)
    }
    replace()
    // Refused, it leaves the windows as last saved, which replace the copied
    // ones in the same way.
    windowsSave
      .save({ windows: periods }, `Game windows copied from ${source.name}.`)
      .catch(() => {
        if (active.current) replace()
      })
  }
  // Drawn from its first opening on, so it slides out as it came, saying what
  // it last did.
  const sheetUp = copying.visible || replacing != null
  if (sheetUp)
    copySheet.current =
      replacing == null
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
            title: 'Replace this division’s game windows?',
            choices: [
              {
                label: 'Replace game windows',
                detail: `${replacing.name}’s windows take the place of this division’s ${plural(windows.length, 'period')}.`,
                destructive: true,
                onPress: () => {
                  copyFrom(replacing)
                }
              }
            ]
          }
  return (
    <Screen scrollRef={page} onScroll={handoff.handleScroll}>
      <MoveScope
        style={styles.page}
        arrangement={dateArrangement({
          error: errorLine,
          windows,
          blackouts: settings.blackouts,
          timedBlackouts: settings.timedBlackouts
        })}
      >
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Division Scheduling Constraints
          </Text>
          <Text style={styles.meta}>{division.name}</Text>
        </View>
        <Text style={styles.meta}>Times are local to each field.</Text>
        <Reveal resizes shown={errorLine !== ''} gapBefore={theme.rem(1)}>
          <InPlaceFade id={errorLine} hold>
            <Text accessibilityRole="alert" style={styles.error}>
              {errorLine}
            </Text>
          </InPlaceFade>
        </Reveal>
        <Moved style={styles.group}>
          <StepHeader
            step={steps.windows}
            title="Date windows"
            note={String(windows.length)}
          />
          <Text style={styles.meta}>
            When games may be played each week. A period is in force from its
            start through its end date or, with none, until the next period
            begins. Days no period covers have no games.
          </Text>
        </Moved>
        <DateWindowsEditor
          replaced={copied}
          label="Windows"
          value={windows}
          empty="No date windows. No games can be scheduled."
          today={settings.startsOn}
          // The division's own last day: its settings' dates are its windows'.
          endDate={division.divisionDates?.endsOn ?? settings.endsOn}
          requireEnd
          busy={busy}
          saving={windowsSave.pending != null}
          scrollToKeyboard={scrollToKeyboard}
          onChange={periods => {
            if (copies.current !== copied) return
            setWindows(periods, 'Time windows saved.')
          }}
        />
        <Moved style={styles.group}>
          {sources.length > 0 && (
            <View style={styles.copy}>
              <Button
                label="Copy from another division"
                kind="secondary"
                disabled={busy}
                // Only a write that is out holds it, so it looks as it did.
                style={styles.lit}
                onPress={copying.handleOpen}
              />
            </View>
          )}
          <StepHeader
            step={steps.blackouts}
            title="Blackout dates"
            note={String(
              settings.blackouts.length + (settings.timedBlackouts?.length ?? 0)
            )}
          />
        </Moved>
        <BlackoutDatesEditor
          value={settings.blackouts}
          timedValue={settings.timedBlackouts}
          onTimedChange={timedBlackouts => {
            save({ timedBlackouts }, 'Blackout days saved.')
          }}
          busy={busy}
          today={settings.startsOn}
          empty="No blackout days. Games may be played any day of the division."
          onChange={blackouts => {
            save({ blackouts }, 'Blackout days saved.')
          }}
        />
        <Moved style={styles.group}>
          <StepHeader step={steps.size} title="Choose required field size" />
          {/* The scope around the card, so the card draws its dividers
            between the rows. */}
          <CardThemeScope>
            <ListCard>
              {FIELD_SIZES.map(size => (
                <CheckRow
                  key={size}
                  role="radio"
                  label={fieldSizeLabel(size)}
                  accessibilityLabel={`Required field size ${fieldSizeLabel(size)}`}
                  checked={settings.fieldSize === size}
                  disabled={busy}
                  onToggle={() => {
                    // One size is chosen at a time: the chosen one stays.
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
              ))}
            </ListCard>
          </CardThemeScope>
          <StepHeader
            step={steps.fields}
            title="Select fields to use"
            actions={
              listedFields.length > 0
                ? [
                    {
                      label: 'Add field',
                      accessibilityLabel: 'Add a field from the registry',
                      onPress: addField
                    }
                  ]
                : undefined
            }
          />
          {setup == null || listedFields.length === 0 ? (
            // An empty list has no empty card, and its add is a pill of its own.
            <BluePillButton
              label="Add Field"
              accessibilityLabel="Add a field from the registry"
              onPress={addField}
            />
          ) : (
            <CardThemeScope>
              <ListCard>
                {listedFields.map(field => {
                  const compatible =
                    !field.deleted && field.sizes.includes(settings.fieldSize)
                  return (
                    <View
                      key={field.id}
                      style={!compatible ? styles.unavailable : undefined}
                    >
                      <CheckRow
                        label={placeLabel(field)}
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
                            accessibilityLabel={`Remove unavailable selection ${placeLabel(field)}`}
                            disabled={busy}
                            onPress={() => {
                              save(
                                current => ({
                                  fieldIds: (current.fieldIds ?? []).filter(
                                    id =>
                                      divisionFields(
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
                      {!field.ours &&
                        setup.addedFieldIds.includes(field.id) && (
                          <DangerText
                            label="Remove"
                            accessibilityLabel={`Remove ${placeLabel(field)} from the list`}
                            disabled={busy}
                            onPress={() => {
                              run(async () => {
                                await persist(current => ({
                                  fieldIds: (current.fieldIds ?? []).filter(
                                    id => id !== field.id
                                  )
                                }))
                                const next = await client.saveScheduleSetup(
                                  leagueId,
                                  {
                                    divisionIds: setup.divisionIds,
                                    fieldIds: liveFieldIds(setup).filter(
                                      id => id !== field.id
                                    ),
                                    // Named, so another admin's added field stays.
                                    removedFieldIds: [field.id]
                                  }
                                )
                                if (
                                  active.current &&
                                  currentKey.current === screenKey
                                )
                                  setSetup(next)
                              }, 'Field removed.').catch(() => undefined)
                            }}
                          />
                        )}
                    </View>
                  )
                })}
              </ListCard>
            </CardThemeScope>
          )}
          <StepHeader
            step={steps.exhibition}
            title="Select exhibition teams"
            note={String(division.exhibitionTeams)}
          />
          <Text style={styles.meta}>
            Check the teams that play only exhibition games. Each other team
            plays its exhibition games against them.
          </Text>
          {division.teams.length === 0 ? (
            <Text style={styles.meta}>This division has no teams yet.</Text>
          ) : (
            <CardThemeScope>
              <ListCard>
                {division.teams.map(team => (
                  <CheckRow
                    key={team.id}
                    label={team.name}
                    detail={team.exhibition ? 'Exhibition team' : 'Participant'}
                    checked={team.exhibition}
                    disabled={busy}
                    onToggle={() => {
                      run(async () => {
                        await client.setExhibitionTeam(
                          division.id,
                          team.id,
                          !team.exhibition
                        )
                        const teams = division.teams.map(item =>
                          item.id === team.id
                            ? { ...item, exhibition: !team.exhibition }
                            : item
                        )
                        const flagged = teams.filter(
                          item => item.exhibition
                        ).length
                        if (!active.current || currentKey.current !== screenKey)
                          return
                        setDivision({
                          ...currentDivision.current!,
                          teams,
                          exhibitionTeams: flagged,
                          participants: teams.length - flagged
                        })
                      }, `${team.name} saved.`).catch(() => undefined)
                    }}
                  />
                ))}
              </ListCard>
            </CardThemeScope>
          )}
          {onOpenPractices != null && (
            <PracticesStep
              client={client}
              divisionId={divisionId}
              step={steps.practices}
              onOpen={onOpenPractices}
            />
          )}
        </Moved>
      </MoveScope>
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
                divisionIds: setup.divisionIds,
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
        Picking a source over windows the division has turns this same sheet
        into the confirmation, rather than closing it and opening another:
        iOS presents one modal at a time, and won't present a second while
        the first is still sliding away.
      */}
      {copying.opening > 0 && (
        <ChoiceSheet
          key={copying.opening}
          visible={sheetUp}
          title={copySheet.current.title}
          choices={
            sheetUp
              ? copySheet.current.choices
              : // A press on it as it leaves does nothing.
                copySheet.current.choices.map(choice => ({
                  ...choice,
                  onPress: ignore
                }))
          }
          onClose={() => {
            copying.handleClose()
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
  lit: { opacity: 1 },
  group: { gap: theme.rem(1) },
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
