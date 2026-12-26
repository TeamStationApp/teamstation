import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { LeagueFieldWindows } from '../../common/leagueFieldWindows'
import {
  type LeagueTimes,
  leagueWindowsEmpty,
  NO_LEAGUE_WINDOWS
} from '../../common/leagueTimesSummary'
import { placeWhere } from '../../common/venues'
import {
  Button,
  ListCard,
  Screen,
  StepHeader,
  stepNumbers
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { DateWindowsEditor } from '../components/DateWindowsEditor'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { dateArrangement, Moved, MoveScope } from '../components/Moved'
import {
  FADE_IN,
  FADE_OUT,
  useMovedTransition
} from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useLatestSave } from '../hooks/useLatestSave'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  editsLeague,
  handedLeagueTimes,
  takeHandedLeagueTimes
} from './leagueTimesHandoff'

type Times = Omit<LeagueFieldWindows, 'fieldId'>

/** A change made while stale times were read again, and the times it was made on. */
type Held = { change: Partial<Times>; on: Times } | undefined

/**
 * The parts of a held change still made on what the times answer: each whose
 * part of the times is as it was when the change was made. A week's change
 * also needs the league to keep hours of its own still, and `Use league
 * hours` turned off needs it to keep the field's times still, as the switch
 * did; a refusal as stale means the league's role changed, so that one
 * usually goes. The rest were made on times that have changed, and go.
 */
function stillMade(
  { change, on }: NonNullable<Held>,
  answered: Times,
  usesFieldTimes: boolean
): Partial<Times> {
  const kept: Partial<Times> = {}
  if (
    change.windows !== undefined &&
    (change.windows === null ? usesFieldTimes : answered.windows != null) &&
    sameTimes(on.windows, answered.windows)
  )
    kept.windows = change.windows
  if (
    change.blackouts !== undefined &&
    sameTimes(on.blackouts, answered.blackouts)
  )
    kept.blackouts = change.blackouts
  if (
    change.timedBlackouts !== undefined &&
    sameTimes(on.timedBlackouts, answered.timedBlackouts)
  )
    kept.timedBlackouts = change.timedBlackouts
  return kept
}

/** Whether two answers' parts read the same. */
function sameTimes(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The league's blackouts, which it never shares with the field's. */
const NO_LEAGUE_BLACKOUTS = 'No blackout days for this league.'

/** A save refused because the league's role changed since its times were read. */
const STALE =
  'The league’s times for this field changed. Check them and try again.'

/** Nothing to do: a read-only editor's changes go nowhere. */
const ignore = (): void => undefined

/**
 * One league's times for a field: its date windows and blackout dates,
 * which its admins change here and everyone else reads. Opening it as one of
 * the league's admins stores the league's own copy of the owners' times first
 * when it keeps none and does not keep the field's own times. A save that
 * fails says so in the shell's toast, over the page.
 */
export function LeagueFieldTimesScreen({
  client,
  venueId,
  fieldId,
  leagueId,
  onNotice
}: {
  client: TeamStationClient
  venueId: string
  fieldId: string
  leagueId: string
  /** A passing notice, in the shell's toast; a failure has the error tone. */
  onNotice?: (message: string, tone?: 'error') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  // Opened from the field's list, it draws what the list read at once.
  const [times, setTimes] = useState<LeagueTimes | undefined>(() =>
    handedLeagueTimes(venueId, fieldId)
  )
  // Whether the league keeps the field's own times, as its copy answered;
  // each save sends it, so one from before the league's role changed is
  // refused.
  const [usesFieldTimes, setUsesFieldTimes] = useState<boolean>()
  const uses = useRef<boolean>(undefined)
  const [error, setError] = useState('')
  const [missing, setMissing] = useState(false)
  const [revision, setRevision] = useState(0)
  // A save refused because the league's role changed since its times were
  // read reads them again, and no change is sent until they come. One made
  // meanwhile is held with the times it was made on (`held`), and sent once
  // they come for each part they answer unchanged.
  const [stale, setStale] = useState(false)
  const held = useRef<Held>(undefined)
  // Counts the reloads that dropped a held change: the windows come in new
  // cards from the answer, which a week's own typing would otherwise outlast.
  const [redrawn, setRedrawn] = useState(0)
  const staleNow = useRef(false)
  // Every write, each the whole record built from the last answer as it
  // goes, so a blackout save and a week save never undo each other.
  const league = useLatestSave<LeagueFieldWindows, Partial<Times>>({
    apply: (record, change) => ({ ...record, ...change }),
    send: async (change, record) =>
      await client.saveLeagueFieldHours(leagueId, fieldId, {
        windows: record.windows,
        blackouts: record.blackouts,
        timedBlackouts: record.timedBlackouts,
        ...change,
        usesFieldTimes: uses.current
      }),
    onFailure: failure => {
      if (failure instanceof HttpError && failure.code === 'conflict') {
        staleNow.current = true
        setStale(true)
        onNotice?.(STALE, 'error')
      } else
        onNotice?.(
          'The league’s changes could not be saved. Try again.',
          'error'
        )
    }
  })
  const { mark, outside, save: send } = league
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  const begin = useLatestRequest()
  /** The league's times as one of its admins opens them. */
  const copy = useCallback(
    async (current: () => boolean): Promise<void> => {
      const since = mark()
      const answer = await client.copyLeagueFieldHours(leagueId, fieldId)
      if (!current()) return
      uses.current = answer.usesFieldTimes
      setUsesFieldTimes(answer.usesFieldTimes)
      const answered = {
        fieldId: answer.fieldId,
        windows: answer.windows,
        blackouts: answer.blackouts,
        timedBlackouts: answer.timedBlackouts
      }
      outside(answered, since)
      staleNow.current = false
      setStale(false)
      const waiting = held.current
      held.current = undefined
      if (waiting == null) return
      const kept = stillMade(waiting, answered, answer.usesFieldTimes)
      if (Object.keys(kept).length > 0) send(kept).catch(() => undefined)
      if (Object.keys(kept).length < Object.keys(waiting.change).length)
        setRedrawn(count => count + 1)
    },
    [client, leagueId, fieldId, mark, outside, send]
  )
  useEffect(() => {
    const current = begin()
    setError('')
    // Opened from the field's list, an admin's copy starts at once, beside
    // the read, rather than after it; a link reads first.
    const known = takeHandedLeagueTimes(venueId, fieldId)
    const early =
      known != null && editsLeague(known, leagueId) ? copy(current) : undefined
    // A copy the read then finds the viewer may not make is not theirs to
    // see fail.
    early?.catch(() => undefined)
    async function load(): Promise<void> {
      const answer = await client.leagueTimes(venueId, fieldId, leagueId)
      if (!current()) return
      setTimes(answer)
      if (editsLeague(answer, leagueId)) await (early ?? copy(current))
    }
    load().catch((failure: unknown) => {
      if (!current()) return
      if (failure instanceof HttpError && failure.code === 'notFound')
        setMissing(true)
      else setError('The league’s times could not load.')
    })
  }, [begin, client, venueId, fieldId, leagueId, revision, copy])
  useEffect(() => {
    if (!stale) return
    const current = begin()
    copy(current).catch(() => {
      if (current()) setError('The league’s times could not load.')
    })
  }, [begin, stale, copy])

  const row = times?.leagues.find(item => item.leagueId === leagueId)
  const viewerLeague = times?.viewerLeagues.find(
    item => item.leagueId === leagueId
  )
  const named = row ?? viewerLeague ?? times?.asked ?? undefined
  const title = missing
    ? 'Field not found'
    : times == null
      ? ''
      : (named?.name ?? 'League not found')
  const handoff = useTitleHandoff(title)
  const editable = row?.canEdit ?? viewerLeague != null
  const record = league.latest
  const headed = times != null || missing
  const loading =
    !missing &&
    error === '' &&
    (times == null || (editable && (record == null || usesFieldTimes == null)))
  // What can come and go above the spinner, the week and the blackouts.
  const above = `${headed} ${usesFieldTimes === true} ${record?.windows == null}`
  const moved = useMovedTransition(above)
  const arrangement = `${above}\n${dateArrangement({
    windows: record?.windows ?? [],
    blackouts: record?.blackouts ?? [],
    timedBlackouts: record?.timedBlackouts
  })}`
  const steps = stepNumbers(editable ? (['windows', 'blackouts'] as const) : [])
  const save = (change: Partial<Times>): void => {
    if (staleNow.current) {
      const on = held.current?.on ?? league.snapshot()
      if (on != null)
        held.current = { change: { ...held.current?.change, ...change }, on }
      return
    }
    send(change).catch(() => undefined)
  }
  const header = (
    <View ref={handoff.ref}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {times != null && !missing && (
        <Text style={styles.sentence}>
          {`Times for ${placeWhere({ name: times.fieldName, venueName: times.venueName, byVenue: times.byVenue })}`}
        </Text>
      )}
    </View>
  )
  const body = ((): React.ReactNode => {
    if (missing) return null
    if (error !== '')
      return (
        <Animated.View
          key="error"
          entering={FADE_IN}
          exiting={FADE_OUT}
          style={styles.page}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Button
            label="Retry"
            onPress={() => {
              setRevision(value => value + 1)
            }}
          />
        </Animated.View>
      )
    if (loading || named == null || times == null) return null
    if (!editable) {
      // What the league schedules on: its own times, or with none of its
      // own the field's windows and no blackouts of its own.
      const shown: Times = row ?? {
        windows: times.fieldWindows,
        blackouts: [],
        timedBlackouts: []
      }
      return (
        <Animated.View key="read" entering={FADE_IN} style={styles.page}>
          <Text style={styles.sentence}>
            {`Only ${named.name}’s admins can change these times.`}
          </Text>
          <StepHeader title="Date windows" />
          {shown.windows == null ? (
            <Text style={styles.sentence}>{leagueWindowsEmpty(null)}</Text>
          ) : (
            <DateWindowsEditor
              label="League hours"
              value={shown.windows}
              empty={NO_LEAGUE_WINDOWS}
              disabled
              readOnly
              onChange={ignore}
            />
          )}
          <StepHeader title="Blackout dates" />
          <BlackoutDatesEditor
            value={shown.blackouts}
            timedValue={shown.timedBlackouts}
            empty={NO_LEAGUE_BLACKOUTS}
            disabled
            onChange={ignore}
          />
        </Animated.View>
      )
    }
    // Use league hours swaps the week for one sentence, and back, and a
    // reload can add or take away Use league hours: each grows or shrinks as
    // it fades, and the blackouts below move to their new place.
    return (
      <Animated.View key="edit" entering={FADE_IN} style={styles.page}>
        <StepHeader step={steps.windows} title="Date windows" />
        {/* One setting, on or off and saved at once, over the windows it governs. */}
        <Reveal shown={usesFieldTimes === true} gapBefore={gap}>
          <CardThemeScope>
            <ListCard>
              <SettingToggleRow
                label="Use league hours"
                subtitle="Limit when this league can schedule on the field."
                value={record!.windows != null}
                onChange={on => {
                  // On, the league starts from when the field is open.
                  save({ windows: on ? times.fieldWindows : null })
                }}
              />
            </ListCard>
          </CardThemeScope>
        </Reveal>
        {/* The sentence and the week take each other's place. */}
        <Reveal
          shown={record!.windows == null}
          gapBefore={gap}
          layout={moved}
          gentle
        >
          <Text style={styles.sentence}>{leagueWindowsEmpty(null)}</Text>
        </Reveal>
<<<<<<< origin/develop
        <Reveal
          shown={record!.windows != null}
          gapBefore={gap}
          layout={moved}
          resizes
          gentle
        >
=======
        {/* The editor's own cards and pill move and ease their heights. */}
        <Reveal shown={record!.windows != null} gapBefore={gap}>
>>>>>>> paul/schedulingImprovements
          {record!.windows != null && (
            <DateWindowsEditor
              replaced={redrawn}
              label="League hours"
              value={record!.windows}
              empty={NO_LEAGUE_WINDOWS}
              saving={league.pending != null && 'windows' in league.pending}
              scrollToKeyboard={scrollToKeyboard}
              onChange={windows => {
                // Once Use league hours is off, a save its week asks is
                // dropped.
                if (league.snapshot()?.windows == null) return
                save({ windows })
              }}
            />
          )}
        </Reveal>
        <View style={styles.page}>
          <Moved>
            <StepHeader step={steps.blackouts} title="Blackout dates" />
          </Moved>
          <BlackoutDatesEditor
            replaced={redrawn}
            value={record!.blackouts}
            timedValue={record!.timedBlackouts}
            empty={NO_LEAGUE_BLACKOUTS}
            onChange={blackouts => {
              save({ blackouts })
            }}
            onTimedChange={timedBlackouts => {
              save({ timedBlackouts })
            }}
          />
        </View>
      </Animated.View>
    )
  })()
  return (
    <Screen scrollRef={page} onScroll={handoff.handleScroll}>
      <MoveScope style={styles.page} arrangement={arrangement}>
        <Reveal shown={headed} gapAfter={gap}>
          {header}
        </Reveal>
        {/* Carried down by the title as it comes, it fades where it stands
            then, as the steps take its place. */}
        <Reveal still appear shown={loading} layout={moved}>
          <ActivityIndicator accessibilityLabel="Loading league times" />
        </Reveal>
        {body}
      </MoveScope>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  sentence: {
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
