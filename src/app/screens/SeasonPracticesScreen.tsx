import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { addDays } from '../../common/calendarDates'
import {
  asPracticeSettings,
  PRACTICE_MINUTES,
  type PracticeBlock,
  type PracticeSettings
} from '../../common/practiceSettings'
import type { SetupField } from '../../common/seasonScheduling'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { Button, ListCard, ListRow, Screen, SectionHeader } from '../components'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DangerText } from '../components/DangerText'
import { DateRangePicker } from '../components/DateRangePicker'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { PickerDialog } from '../components/PickerDialog'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from '../components/WeekScheduleBlocks'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FieldPickerScene } from './FieldPickerScene'
import {
  savePracticeDraft,
  waitForPracticeSettings
} from './practiceSettingsWrites'

type Field = Pick<SetupField, 'id' | 'name' | 'venueName' | 'deleted'>

const lengths = Array.from(
  { length: (PRACTICE_MINUTES.max - PRACTICE_MINUTES.min) / 30 + 1 },
  (_, i) => PRACTICE_MINUTES.min + i * 30
)

/** Whether a save the screen sent is unanswered: every window's week reads busy. */
const PracticeSaving = createContext(false)

/**
 * A window's week, which reads the screen's busy flag itself: a save going
 * out or answering draws the weeks, not their cards.
 */
function PracticeWeek(
  props: Pick<
    WeekScheduleBlocksProps,
    'value' | 'scrollToKeyboard' | 'onChange'
  >
): React.ReactElement {
  return (
    <WeekScheduleBlocks
      label="Practice hours"
      minuteStep={30}
      saving={useContext(PracticeSaving)}
      {...props}
    />
  )
}

/** Whether two plain values (JSON's kinds: records, arrays and scalars) are equal. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    )
  if (typeof a !== 'object' || typeof b !== 'object' || a == null || b == null)
    return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every(key => sameJson(left[key], right[key]))
  )
}

/** `shown` when `next` says the same, so what draws it does not draw again. */
function kept<T>(shown: T, next: T): T {
  return sameJson(shown, next) ? shown : next
}

/**
 * `next` with each window equal to the one `shown` has at its start kept as
 * `shown`'s, and each list equal to the shown one kept, a changed window's
 * hours and the blackouts alike: an edit, or a save's answer (the server's
 * parse, all new objects), gives an unchanged window's card and week, and
 * unchanged blackouts, the props they had.
 */
function keepUnchanged(
  shown: PracticeSettings,
  next: PracticeSettings
): PracticeSettings {
  return {
    ...next,
    blocks: next.blocks.map(block => {
      const before = shown.blocks.find(item => item.from === block.from)
      if (before == null) return block
      if (sameJson(before, block)) return before
      return { ...block, hours: kept(before.hours, block.hours) }
    }),
    blackouts: kept(shown.blackouts, next.blackouts),
    timedBlackouts: kept(shown.timedBlackouts, next.timedBlackouts)
  }
}

/**
 * One practice date window. Memoized, with callbacks the screen keeps per
 * window and each unchanged window kept as it was (`keepUnchanged`): an
 * edit draws only the card whose window changed, and a save going or
 * answering draws no card (its week reads busy through `PracticeSaving`).
 */
const PracticeBlockCard = React.memo(function PracticeBlockCard({
  block,
  index,
  scrollToKeyboard,
  update,
  remove
}: {
  block: PracticeBlock
  index: number
  scrollToKeyboard: WeekScheduleBlocksProps['scrollToKeyboard']
  update: (patch: Partial<PracticeBlock>) => void
  remove: () => void
}): React.ReactElement {
  const [dates, setDates] = useState(false)
  const styles = getStyles(useTheme())
  const changeHours = useCallback(
    (hours: PracticeBlock['hours']) => {
      update({ hours })
    },
    [update]
  )
  return (
    <View testID={`practice-block-${index + 1}`} style={styles.block}>
      <SectionHeader title={`Date window ${index + 1}`} />
      <ListCard>
        <ListRow
          title="Date range"
          accessibilityLabel="Date range"
          end={
            <Text style={[styles.value, styles.range]}>
              {formatDateRange(block.from, block.until)}
            </Text>
          }
          onPress={() => {
            setDates(true)
          }}
        />
        <SettingStepperRow
          label="Weekday practices per week"
          steps={[0, 1, 2, 3, 4, 5, 6, 7]}
          value={block.weekdayPractices}
          onChange={weekdayPractices => {
            update({ weekdayPractices })
          }}
        />
        <SettingStepperRow
          label="Weekend practices per week"
          steps={[0, 1, 2]}
          value={block.weekendPractices}
          onChange={weekendPractices => {
            update({ weekendPractices })
          }}
        />
      </ListCard>
      <PracticeWeek
        value={block.hours}
        scrollToKeyboard={scrollToKeyboard}
        onChange={changeHours}
      />
      <DangerText
        label="Remove date window"
        accessibilityLabel={`Remove date window ${index + 1}`}
        onPress={remove}
      />
      {dates && (
        <PickerDialog
          onClose={() => {
            setDates(false)
          }}
        >
          <DateRangePicker
            initial={{ startsOn: block.from, endsOn: block.until }}
            onChoose={({ startsOn, endsOn }) => {
              setDates(false)
              update({ from: startsOn, until: endsOn })
            }}
            onCancel={() => {
              setDates(false)
            }}
          />
        </PickerDialog>
      )}
    </View>
  )
})

/** Show edits immediately and save validated snapshots in order for each season. */
export function SeasonPracticesScreen({
  client,
  leagueId,
  seasonId
}: {
  client: TeamStationClient
  leagueId: string
  seasonId: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const handoff = useTitleHandoff('Practices')
  const [settings, setSettings] = useState<PracticeSettings>()
  const [fields, setFields] = useState<Field[]>([])
  const [season, setSeason] = useState<{ name: string; start: string }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [picking, setPicking] = useState(false)
  const [length, setLength] = useState(false)
  const session = useRef<
    | {
        /** The season it edits, which the screen may since have left. */
        seasonId: string
        saved: PracticeSettings
        draft: PracticeSettings
      }
    | undefined
  >(undefined)
  // The session the effect's cleanup closed, so a save asked in a cleanup
  // (a week's, as the screen goes) still goes out.
  const closed = useRef<typeof session.current>(undefined)
  // Each start a window's Date range moved, to the window's start now: a
  // week keyed by the old start still lands on its window.
  const [moved] = useState(() => new Map<string, string>())
  // A start the windows hold is a live window's, however it came there
  // (added, or another window's Date range): a week keyed by it is that
  // window's, so a move from there before no longer applies, and the week
  // of a window removed from it later is dropped, not landed on the moved one.
  useLayoutEffect(() => {
    for (const block of settings?.blocks ?? []) moved.delete(block.from)
  }, [settings, moved])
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
      waitForPracticeSettings(client, [seasonId]).then(
        async () => await client.practiceSettings(seasonId)
      )
    ])
      .then(([setup, { selectedFields, ...saved }]) => {
        if (!active) return
        const season = setup.seasons.find(item => item.id === seasonId)
        if (season == null)
          throw new Error('This season is no longer part of the league.')
        setSeason({
          name: season.name,
          start: season.seasonDates?.startsOn ?? season.settings.startsOn
        })
        setFields([
          ...new Map(
            [...setup.fields, ...selectedFields].map(field => [field.id, field])
          ).values()
        ])
        session.current = { seasonId, saved, draft: saved }
        moved.clear()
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
  }, [client, leagueId, seasonId, retry, moved])
  /**
   * Saves the draft with `change` made, whether the screen is still open
   * or not; a change that leaves the draft as it is saves nothing. Whether
   * the change was kept.
   */
  const persist = (
    change: (before: PracticeSettings) => PracticeSettings
  ): boolean => {
    const target = session.current ?? closed.current
    if (target == null) return false
    const showError = (cause: unknown): void => {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The practice settings could not be saved.'
      )
    }
    let next: PracticeSettings
    try {
      const changed = change(target.draft)
      if (changed === target.draft) return false
      next = keepUnchanged(target.draft, asPracticeSettings(changed))
    } catch (cause) {
      showError(cause)
      return false
    }
    target.draft = next
    setSettings(next)
    setError('')
    count(1)
    savePracticeDraft(client, target.seasonId, next).then(
      saved => {
        count(-1)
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
    return true
  }
  // By the window's start in the settings as they are now, or the start
  // its Date range moved it to; a removed window's change is dropped.
  const updateBlock = (from: string, patch: Partial<PracticeBlock>): void => {
    const kept = persist(before => {
      const start = before.blocks.some(item => item.from === from)
        ? from
        : moved.get(from)
      if (!before.blocks.some(item => item.from === start)) return before
      return {
        ...before,
        blocks: before.blocks.map(item =>
          item.from === start ? { ...item, ...patch } : item
        )
      }
    })
    if (kept && patch.from != null && patch.from !== from) {
      for (const [old, now] of moved)
        if (now === from) moved.set(old, patch.from)
      moved.set(from, patch.from)
    }
  }
  const removeBlock = (from: string): void => {
    persist(before => ({
      ...before,
      blocks: before.blocks.filter(item => item.from !== from)
    }))
  }
  const blockSteps = useRef({ updateBlock, removeBlock })
  blockSteps.current = { updateBlock, removeBlock }
  const [blockActions] = useState(
    () =>
      new Map<
        string,
        { update: (patch: Partial<PracticeBlock>) => void; remove: () => void }
      >()
  )
  /** A window's card's callbacks, kept per start for the screen's life. */
  const actionsOf = (
    from: string
  ): {
    update: (patch: Partial<PracticeBlock>) => void
    remove: () => void
  } => {
    let found = blockActions.get(from)
    if (found == null) {
      found = {
        update: patch => {
          blockSteps.current.updateBlock(from, patch)
        },
        remove: () => {
          blockSteps.current.removeBlock(from)
        }
      }
      blockActions.set(from, found)
    }
    return found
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
      <View style={styles.page}>
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Practices
          </Text>
          {season != null && <Text style={styles.meta}>{season.name}</Text>}
        </View>
        {error !== '' && (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        )}
        {settings == null || season == null ? (
          error === '' ? (
            <ActivityIndicator accessibilityLabel="Loading practice settings" />
          ) : (
            <Button
              label="Retry"
              onPress={() => {
                setRetry(n => n + 1)
              }}
            />
          )
        ) : (
          <>
            <SectionHeader
              title="Practice fields"
              actions={[
                {
                  label: 'Add field',
                  accessibilityLabel: 'Add a practice field from the registry',
                  onPress: () => {
                    setPicking(true)
                  }
                }
              ]}
            />
            <ListCard>
              {fields
                .filter(
                  field =>
                    !field.deleted || settings.fieldIds.includes(field.id)
                )
                .map(field => (
                  <CheckRow
                    key={field.id}
                    label={field.name}
                    detail={
                      field.deleted
                        ? `${field.venueName} · Unavailable`
                        : field.venueName
                    }
                    checked={settings.fieldIds.includes(field.id)}
                    onToggle={() => {
                      toggle(field)
                    }}
                  />
                ))}
            </ListCard>
            <ListCard>
              <ListRow
                title="Practice length"
                accessibilityLabel="Practice length"
                end={
                  <Text style={styles.value}>
                    {settings.practiceMinutes} minutes
                  </Text>
                }
                onPress={() => {
                  setLength(true)
                }}
              />
              <SettingToggleRow
                label="Prefer same night each week"
                value={settings.sameSlot}
                onChange={sameSlot => {
                  persist(before => ({ ...before, sameSlot }))
                }}
              />
            </ListCard>
            <SectionHeader
              title="Practice date windows"
              note={String(settings.blocks.length)}
            />
            <PracticeSaving.Provider value={unanswered > 0}>
              {settings.blocks.map((block, index) => (
                <PracticeBlockCard
                  key={block.from}
                  block={block}
                  index={index}
                  scrollToKeyboard={scrollToKeyboard}
                  {...actionsOf(block.from)}
                />
              ))}
            </PracticeSaving.Provider>
            <Button
              label="Add date window"
              kind="secondary"
              disabled={settings.blocks.length >= 20}
              onPress={() => {
                persist(before => {
                  const last = before.blocks.at(-1)
                  const from =
                    last == null ? season.start : addDays(last.until, 1)
                  return {
                    ...before,
                    blocks: [
                      ...before.blocks,
                      {
                        from,
                        until: from,
                        hours: [],
                        weekdayPractices: 1,
                        weekendPractices: 0
                      }
                    ]
                  }
                })
              }}
            />
            <SectionHeader
              title="Practice blackout dates"
              note={String(
                settings.blackouts.length + settings.timedBlackouts.length
              )}
            />
            <BlackoutDatesEditor
              today={season.start}
              value={settings.blackouts}
              timedValue={settings.timedBlackouts}
              onChange={blackouts => {
                persist(before => ({ ...before, blackouts }))
              }}
              onTimedChange={timedBlackouts => {
                persist(before => ({ ...before, timedBlackouts }))
              }}
            />
          </>
        )}
      </View>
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
      {length && (
        <ChoiceSheet
          title="Practice length"
          scrollable
          choices={lengths.map(minutes => ({
            label: `${minutes} minutes`,
            selected: settings?.practiceMinutes === minutes,
            onPress: () => {
              persist(before => ({ ...before, practiceMinutes: minutes }))
            }
          }))}
          onClose={() => {
            setLength(false)
          }}
        />
      )}
    </Screen>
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
  // A window's card is inset in its own box, narrower than the page's: the
  // range shares what the row leaves with the title's column, half each, so
  // the title stays whole on a phone and the range wraps in its own half.
  range: { flex: 1 },
  page: { gap: theme.rem(1) },
  block: {
    gap: theme.rem(0.75),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    borderRadius: theme.rem(0.75),
    padding: theme.rem(0.75)
  },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: { fontFamily: theme.regularTextFont, color: theme.secondaryTextColor },
  error: { color: theme.dangerColor }
}))
