import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { SetupDivision, SetupField } from '../../common/divisionScheduling'
import {
  asPracticeSettings,
  MAX_SHARE_TEAMS,
  PRACTICE_MINUTES,
  type PracticeBlock,
  type PracticeSettings,
  WINDOW_PRACTICE,
  type WindowPractice
} from '../../common/practiceSettings'
import { namedByVenue, placeLabel } from '../../common/venues'
import { Button, ListRow, Screen, StepHeader, stepNumbers } from '../components'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { BluePillButton } from '../components/BluePillButton'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import {
  allDay,
  type DateWindowRange,
  DateWindowsEditor,
  sameJson
} from '../components/DateWindowsEditor'
import { FieldRowsCard } from '../components/FieldRowsCard'
import { InPlaceFade } from '../components/InPlaceFade'
import {
  dateArrangement,
  Moved,
  MoveScope,
  useErrorLine
} from '../components/Moved'
import { NameLine } from '../components/NameLine'
import { useKeptDialog } from '../components/PickerDialog'
import { PreferredTimesTable } from '../components/PreferredTimesTable'
import { Reveal } from '../components/Reveal'
import { scrollPageToKeyboard } from '../components/revealAboveKeyboard'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { markLeagueChanged } from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FieldPickerScene } from './FieldPickerScene'
import {
  savePracticeDraft,
  waitForPracticeSettings
} from './practiceSettingsWrites'

type Field = Pick<
  SetupField,
  'id' | 'name' | 'venueName' | 'byVenue' | 'deleted'
>

const lengths = Array.from(
  { length: (PRACTICE_MINUTES.max - PRACTICE_MINUTES.min) / 30 + 1 },
  (_, i) => PRACTICE_MINUTES.min + i * 30
)

/** How many other teams may share a team's practice slot: none up to the most. */
const shares = Array.from({ length: MAX_SHARE_TEAMS + 1 }, (_, i) => i)

/** `shown` when `next` says the same, so what draws it does not draw again. */
function kept<T>(shown: T, next: T): T {
  return sameJson(shown, next) ? shown : next
}

/**
 * `next` with the blackouts and each team's preferred times `shown` has when
 * they say the same: an edit elsewhere, or a save's answer (the server's
 * parse, all new objects), draws none of them. The windows' editor keeps its
 * windows itself.
 */
function keepUnchanged(
  shown: PracticeSettings,
  next: PracticeSettings
): PracticeSettings {
  return {
    ...next,
    blackouts: kept(shown.blackouts, next.blackouts),
    timedBlackouts: kept(shown.timedBlackouts, next.timedBlackouts),
    teamPreferences: Object.fromEntries(
      Object.entries(next.teamPreferences).map(([teamId, days]) => {
        const before = shown.teamPreferences[teamId] ?? []
        return [
          teamId,
          days.map(day => {
            const was = before.find(({ weekday }) => weekday === day.weekday)
            return was == null ? day : kept(was, day)
          })
        ]
      })
    )
  }
}

/**
 * A window the calendar adds: every day on, all day, one weekday practice, and
 * the practice length, same day and sharing of the window before it.
 */
function makeBlock(
  range: DateWindowRange,
  blocks: PracticeBlock[]
): PracticeBlock {
  const { practiceMinutes, sameSlot, shareTeams }: WindowPractice =
    blocks.filter(({ from }) => from < range.from).at(-1) ?? WINDOW_PRACTICE
  return {
    ...allDay(range),
    // The calendar always gives a practice window its last day.
    until: range.until!,
    weekdayPractices: 1,
    weekendPractices: 0,
    practiceMinutes,
    sameSlot,
    shareTeams
  }
}

/** Throws why a division's practices can't keep these windows. */
function checkBlocks(blocks: PracticeBlock[]): void {
  asPracticeSettings({ blocks })
}

type UpdateBlock = (patch: Partial<PracticeBlock>) => void

/** The window whose practice length is being chosen, and how it is set. */
interface LengthChoice {
  minutes: number
  update: UpdateBlock
}

/**
 * A window's own rows: how many practices a week it holds, how long they are,
 * whether they keep to a day and how many teams share one.
 */
function practiceRows(
  block: PracticeBlock,
  update: UpdateBlock,
  chooseLength: (choice: LengthChoice) => void
): React.ReactElement[] {
  return [
    <SettingStepperRow
      key="weekday"
      label="Weekday practices per week"
      steps={[0, 1, 2, 3, 4, 5, 6, 7]}
      value={block.weekdayPractices}
      onChange={weekdayPractices => {
        update({ weekdayPractices })
      }}
    />,
    <SettingStepperRow
      key="weekend"
      label="Weekend practices per week"
      steps={[0, 1, 2]}
      value={block.weekendPractices}
      onChange={weekendPractices => {
        update({ weekendPractices })
      }}
    />,
    <PracticeLengthRow
      key="length"
      minutes={block.practiceMinutes}
      onPress={() => {
        chooseLength({ minutes: block.practiceMinutes, update })
      }}
    />,
    <SettingToggleRow
      key="same-day"
      label="Prefer same day each week"
      value={block.sameSlot}
      onChange={sameSlot => {
        update({ sameSlot })
      }}
    />,
    <SettingStepperRow
      key="share"
      label="Number of other teams to share practice time and field"
      steps={shares}
      value={block.shareTeams}
      onChange={shareTeams => {
        update({ shareTeams })
      }}
    />
  ]
}

const blockTestID = (index: number): string => `practice-block-${index + 1}`

/** Every step the screen shows, numbered in this order. */
const STEPS = stepNumbers(['fields', 'windows', 'blackouts', 'preferences'])

/**
 * The name of what opens the registry: the first step's header action while
 * it lists a field, or the pill under it while it lists none.
 */
const ADD_FIELD_NAME = 'Add a practice field from the registry'

/** Show edits immediately and save validated snapshots in order for each division. */
export function DivisionPracticesScreen({
  client,
  leagueId,
  runLeagueId,
  divisionId,
  onNotice
}: {
  client: TeamStationClient
  leagueId: string
  /**
   * The league whose Auto-Scheduler opened this, when it is another one: a
   * save here has it read this league's setup again.
   */
  runLeagueId?: string
  divisionId: string
  /** What a paste left out: the shell's notice over the page. */
  onNotice?: (message: string, tone?: 'error') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const handoff = useTitleHandoff('Schedule Practices')
  const [settings, setSettings] = useState<PracticeSettings>()
  const [fields, setFields] = useState<Field[]>([])
  const [division, setDivision] = useState<{
    name: string
    start: string
    teams: SetupDivision['teams']
  }>()
  const [error, setError] = useState('')
  const errorLine = useErrorLine(error, settings != null && division != null)
  const [retry, setRetry] = useState(0)
  const [picking, setPicking] = useState(false)
  const lengthSheet = useKeptDialog()
  // What the length sheet last chose for, which it says until it has gone.
  const [length, setLength] = useState<LengthChoice>()
  const { handleOpen: openLength } = lengthSheet
  // The same on every render: a new one draws every window's card.
  const rows = useCallback(
    (block: PracticeBlock, update: UpdateBlock) =>
      practiceRows(block, update, choice => {
        setLength(choice)
        openLength()
      }),
    [openLength]
  )
  const session = useRef<
    | {
        /** The division it edits, which the screen may since have left. */
        divisionId: string
        saved: PracticeSettings
        draft: PracticeSettings
        /** The fields its edits chose that no answer has listed yet. */
        added: string[]
      }
    | undefined
  >(undefined)
  // The session the effect's cleanup closed, so a save asked in a cleanup
  // (a week's, as the screen goes) still goes out.
  const closed = useRef<typeof session.current>(undefined)
  // How many saves sent from this screen are unanswered: the weeks read busy
  // until none is.
  const [unanswered, setUnanswered] = useState(0)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  const count = (step: number): void => {
    if (open.current) setUnanswered(sent => sent + step)
  }
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  useEffect(() => {
    let active = true
    setSettings(undefined)
    setError('')
    Promise.all([
      client.scheduleSetup(leagueId),
      waitForPracticeSettings(client, [divisionId]).then(
        async () => await client.practiceSettings(divisionId)
      )
    ])
      .then(([setup, { selectedFields, ...saved }]) => {
        if (!active) return
        const division = setup.divisions.find(item => item.id === divisionId)
        if (division == null)
          throw new Error('This division is no longer part of the league.')
        setDivision({
          name: division.name,
          start: division.divisionDates?.startsOn ?? division.settings.startsOn,
          teams: division.teams
        })
        setFields([
          ...new Map(
            [...setup.fields, ...selectedFields].map(field => [field.id, field])
          ).values()
        ])
        session.current = { divisionId, saved, draft: saved, added: [] }
        setSettings(saved)
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : 'The practice settings could not load.'
          )
      })
    return () => {
      active = false
      closed.current = session.current
      session.current = undefined
    }
  }, [client, leagueId, divisionId, retry])
  /** Saves the draft with `change` made, whether the screen is still open or not. */
  const persist = (
    change: (before: PracticeSettings) => PracticeSettings
  ): void => {
    const target = session.current ?? closed.current
    if (target == null) return
    const showError = (cause: unknown): void => {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The practice settings could not be saved.'
      )
    }
    let next: PracticeSettings
    try {
      next = keepUnchanged(
        target.draft,
        asPracticeSettings(change(target.draft))
      )
    } catch (cause) {
      showError(cause)
      return
    }
    // The fields an edit chose join the league's list with the save. One
    // the screen held from before is not named, so one another admin turned
    // off since stays off: the answer leaves it out, and so does the screen.
    target.added = [
      ...target.added,
      ...next.fieldIds.filter(
        id => !target.draft.fieldIds.includes(id) && !target.added.includes(id)
      )
    ]
    const addedFieldIds = next.fieldIds.filter(id => target.added.includes(id))
    target.draft = next
    setSettings(next)
    setError('')
    count(1)
    // The field priorities are the priority table's own: left out, they stay
    // as stored, whatever this screen last read.
    const { fieldRanks: _kept, ...sent } = next
    savePracticeDraft(client, target.divisionId, sent, addedFieldIds).then(
      saved => {
        count(-1)
        if (runLeagueId != null) markLeagueChanged(client, leagueId)
        target.added = target.added.filter(id => !saved.fieldIds.includes(id))
        target.saved = keepUnchanged(target.draft, saved)
        if (session.current === target && target.draft === next) {
          target.draft = target.saved
          setSettings(target.saved)
        }
      },
      (cause: unknown) => {
        count(-1)
        if (session.current === target && target.draft === next) {
          target.draft = target.saved
          setSettings(target.saved)
          showError(cause)
        }
      }
    )
  }
  // A field gone from the registry stays listed while it is still chosen, so
  // it can be let go.
  const fieldIds = settings?.fieldIds
  const listed = useMemo(
    () =>
      fields.filter(
        field => !field.deleted || fieldIds?.includes(field.id) === true
      ),
    [fields, fieldIds]
  )
  const pickField = (): void => {
    setPicking(true)
  }
  const toggle = (field: Field): void => {
    const id = field.id
    persist(before => ({
      ...before,
      fieldIds: before.fieldIds.includes(id)
        ? before.fieldIds.filter(
            selected =>
              selected !== id &&
              (!field.deleted ||
                fields.some(other => other.id === selected && !other.deleted))
          )
        : [...before.fieldIds, id]
    }))
  }
  return (
    <Screen scrollRef={page} onScroll={handoff.handleScroll}>
      <MoveScope
        style={styles.page}
        arrangement={[
          dateArrangement({
            error: errorLine,
            windows: settings?.blocks ?? [],
            blackouts: settings?.blackouts ?? [],
            timedBlackouts: settings?.timedBlackouts
          }),
          listed.map(field => field.id).join(' ')
        ].join('\n')}
      >
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Schedule Practices
          </Text>
          <NameLine name={division?.name ?? ''} style={styles.meta} />
        </View>
        <Reveal resizes shown={errorLine !== ''} gapBefore={gap}>
          <InPlaceFade id={errorLine} hold>
            <Text accessibilityRole="alert" style={styles.error}>
              {errorLine}
            </Text>
          </InPlaceFade>
        </Reveal>
        {/* Over the spinner, which its press brings and must not move it. */}
        <Reveal shown={settings == null && error !== ''} gapBefore={gap}>
          <Button
            label="Retry"
            onPress={() => {
              setRetry(n => n + 1)
            }}
          />
        </Reveal>
        {/* The spinner fades where it stands as what it waited for fades in. */}
        <Reveal
          still
          appear
          shown={settings == null && error === ''}
          gapBefore={gap}
        >
          <ActivityIndicator accessibilityLabel="Loading practice settings" />
        </Reveal>
        {settings != null && division != null && (
          <Reveal still appear style={styles.page}>
            <Moved>
              <StepHeader
                step={STEPS.fields}
                title="Select practice fields"
                titleLines={2}
                // With no row, the pill below adds the first field.
                actions={
                  listed.length > 0
                    ? [
                        {
                          label: 'Add field',
                          accessibilityLabel: ADD_FIELD_NAME,
                          onPress: pickField
                        }
                      ]
                    : undefined
                }
              />
            </Moved>
            <Reveal shown={listed.length > 0} gapBefore={gap}>
              <FieldRowsCard
                fields={listed}
                row={field => (
                  <CheckRow
                    label={placeLabel(field)}
                    // The label names the venue, so a live field needs no
                    // detail.
                    detail={field.deleted ? 'Unavailable' : undefined}
                    checked={settings.fieldIds.includes(field.id)}
                    onToggle={() => {
                      toggle(field)
                    }}
                  />
                )}
              />
            </Reveal>
            <Reveal shown={listed.length === 0} gapBefore={gap}>
              <Moved>
                <BluePillButton
                  label="Add Field"
                  accessibilityLabel={ADD_FIELD_NAME}
                  onPress={pickField}
                />
              </Moved>
            </Reveal>
            <Moved>
              <StepHeader
                step={STEPS.windows}
                title="Date windows"
                note={String(settings.blocks.length)}
              />
            </Moved>
            <DateWindowsEditor
              label="Date window"
              today={division.start}
              value={settings.blocks}
              empty="No date windows. No practices can be scheduled."
              requireEnd
              minuteStep={30}
              make={range => makeBlock(range, settings.blocks)}
              validate={checkBlocks}
              rows={rows}
              testID={blockTestID}
              saving={unanswered > 0}
              scrollToKeyboard={scrollToKeyboard}
              onChange={blocks => {
                persist(before => ({ ...before, blocks }))
              }}
            />
            <Moved>
              <StepHeader
                step={STEPS.blackouts}
                title="Blackout dates"
                note={String(
                  settings.blackouts.length + settings.timedBlackouts.length
                )}
              />
            </Moved>
            <BlackoutDatesEditor
              today={division.start}
              value={settings.blackouts}
              timedValue={settings.timedBlackouts}
              onChange={blackouts => {
                persist(before => ({ ...before, blackouts }))
              }}
              onTimedChange={timedBlackouts => {
                persist(before => ({ ...before, timedBlackouts }))
              }}
            />
            <Moved style={styles.page}>
              <StepHeader
                step={STEPS.preferences}
                title="Preferred practice times"
                note={String(division.teams.length)}
              />
              <Text style={styles.note}>
                {division.teams.length === 0
                  ? 'This division has no teams yet.'
                  : 'Preferences, not promises: the scheduler uses them when it can and cannot guarantee them.'}
              </Text>
            </Moved>
            {division.teams.length > 0 && (
              <PreferredTimesTable
                teams={division.teams}
                value={settings.teamPreferences}
                onNotice={onNotice}
                scrollToKeyboard={scrollToKeyboard}
                onChange={change => {
                  persist(before => ({
                    ...before,
                    teamPreferences: change(before.teamPreferences)
                  }))
                }}
              />
            )}
          </Reveal>
        )}
      </MoveScope>
      {picking && (
        <FieldPickerScene
          client={client}
          onClose={() => {
            setPicking(false)
          }}
          onChooseField={(field, venue) => {
            setPicking(false)
            setFields(previous =>
              previous.some(item => item.id === field.id)
                ? previous
                : [
                    ...previous,
                    {
                      id: field.id,
                      name: field.name,
                      venueName: venue.name,
                      byVenue: namedByVenue(field, venue.fields),
                      deleted: false
                    }
                  ]
            )
            persist(before => ({
              ...before,
              fieldIds: [...new Set([...before.fieldIds, field.id])]
            }))
          }}
        />
      )}
      {length != null && lengthSheet.opening > 0 && (
        <ChoiceSheet
          key={lengthSheet.opening}
          visible={lengthSheet.visible}
          title="Practice length"
          scrollable
          choices={lengths.map(minutes => ({
            label: `${minutes} minutes`,
            selected: length.minutes === minutes,
            onPress: () => {
              // A press on it as it leaves does nothing.
              if (lengthSheet.visible)
                length.update({ practiceMinutes: minutes })
            }
          }))}
          onClose={lengthSheet.handleClose}
        />
      )}
    </Screen>
  )
}

/**
 * The practice length's row, its value drawn in the colours of the card it
 * sits on rather than the screen's.
 */
function PracticeLengthRow({
  minutes,
  onPress
}: {
  minutes: number
  onPress: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <ListRow
      title="Practice length"
      accessibilityLabel="Practice length"
      end={<Text style={styles.value}>{minutes} minutes</Text>}
      onPress={onPress}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  value: {
    maxWidth: '60%' as const,
    textAlign: 'right' as const,
    color: theme.linkTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1)
  },
  page: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: { fontFamily: theme.regularTextFont, color: theme.secondaryTextColor },
  error: { color: theme.dangerColor },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
