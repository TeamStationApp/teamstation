import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import {
  type AgeBand,
  ageOn,
  type BirthMonth,
  parseBirthMonth
} from '../../common/age'
import type { Guardian, RosterEntry, TeamStationClient } from '../../common/api'
import { isRefusal } from '../../common/errors'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { rosterFullName } from '../../common/names'
import { playerFormError, type PlayerFormValue } from '../../common/playerForm'
import {
  type PlayerPosition,
  playerPositionsFor,
  type PlayerSettings,
  STORED_PLAYER_POSITIONS
} from '../../common/playerSettings'
import { Button, Card, SectionHeader } from '../components'
import { DisabledFade } from '../components/DisabledFade'
import { GuardiansModal, kindLabel } from '../components/GuardiansModal'
import { useModalShown } from '../components/Modal'
import { PlayerForm, type PlayerFormFields } from '../components/PlayerForm'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useEasedPill } from '../components/useEased'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { readWithRetry } from '../retryRead'
import { HeldSheet } from '../scoring/useHeldSheet'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { PlayerCannotLoad } from './PlayerCannotLoad'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

export interface PlayerSettingsTabProps {
  client: TeamStationClient
  /**
   * The team the page was opened for: whose jersey and positions these are.
   * Without one, the form is how the player bats and throws instead.
   */
  teamId?: string
  userId: string
  /**
   * Whether to ask the team's roster for the player's whole name, and offer
   * it to edit: the viewer manages that roster (`managesRoster`), which a
   * guardian alone does not. Asked for by default.
   */
  fullNames?: boolean
  /**
   * How they bat and throw after a save, so the page can redraw, and, saved
   * on a team, the player's roster entry there as it now reads.
   */
  onSaved?: (
    hands: Pick<RosterEntry, 'bats' | 'throws'>,
    entry?: RosterEntry
  ) => void
  /**
   * Something in it came, went or changed height, called in the step that
   * draws it so: with Reduce Motion on, what a page draws below takes its new
   * place in that same render (`useMovedTransition`).
   */
  onArranged?: () => void
  /**
   * Whether the viewer may read the player at all is still being asked, or
   * could not be: it reads nothing and draws no form, only the loading card
   * or the error. Absent once they may.
   */
  access?: 'asking' | 'failed'
  /**
   * Told of every Try again, whether `access` had failed or the form's own
   * read: the page reads again whatever it failed to read itself.
   */
  onRetry?: () => void
  /** Whether its error with Try again is on show, told as that changes. */
  onFailing?: (failing: boolean) => void
}

/** What a team with no rules read offers: the nine and DH. */
const BASEBALL_POSITIONS = playerPositionsFor(BASEBALL_GAME_RULES.rules)

/** What the form starts from: a roster entry, or the person away from one. */
type Saved = Pick<
  RosterEntry,
  | 'jersey'
  | 'positions'
  | 'bats'
  | 'throws'
  | 'nameDetails'
  | 'shortName'
  | 'ownIdentity'
>

interface Draft {
  name?: PlayerSettings['name']
  jersey: string
  positions: PlayerPosition[]
  bats: RosterEntry['bats']
  throws: RosterEntry['throws']
}

type Status = 'loading' | 'failed' | 'refused' | 'missing' | 'loaded'

/** How one read ended, and with a form to draw, what it starts from. */
interface Answer {
  /** What was asked: an answer to anything else is no answer. */
  asked: unknown
  status: Exclude<Status, 'loading'>
  entry?: Saved
  /** The positions the team fields, with the entry. */
  offered?: readonly PlayerPosition[]
}

/** One card, or one form, drawn in the tab's place until the next. */
interface Panel {
  key: number
  status: Status
  entry?: Saved
  offered?: readonly PlayerPosition[]
  /** Takes the place of a form that went at once: it only fades in. */
  still: boolean
}

const panelKey = (panel: Panel): string => String(panel.key)

/**
 * What a roster manager or a guardian sets for one player. Opened from a
 * team, the jersey number and the positions they play there, and the
 * player's name when the roster sent it (`fullNames`); opened from anywhere
 * else, how they bat and throw, which reads the same on every team. Never
 * both: a page opened for one team is about that team.
 *
 * The form starts from the player's roster entry on the team, or from the
 * player. A busy server or a lost signal is asked again by itself
 * (`readWithRetry`); when that does not help, the tab says so and offers Try
 * again. Each read that lands draws a form of its own, so nothing typed or
 * read for one player, or under one right to read it, is left in the next:
 * once anything else is asked for, or whether the viewer may read it is
 * (`access`), the form is gone in that same render.
 */
export function PlayerSettingsTab(
  props: PlayerSettingsTabProps
): React.ReactElement {
  const {
    client,
    teamId,
    userId,
    fullNames = true,
    onSaved,
    onArranged,
    access,
    onRetry,
    onFailing
  } = props
  const styles = getStyles(useTheme())
  const allowed = access == null

  const [tries, setTries] = useState(0)
  const asked = useMemo(
    () => ({ client, teamId, userId, fullNames, tries, allowed }),
    [client, teamId, userId, fullNames, tries, allowed]
  )
  const [answer, setAnswer] = useState<Answer | undefined>(undefined)
  const arranged = useRef(onArranged)
  arranged.current = onArranged

  useEffect(() => {
    const { client, teamId, userId, fullNames, allowed } = asked
    if (!allowed) return
    const land = (
      status: Answer['status'],
      entry?: Saved,
      offered?: readonly PlayerPosition[]
    ): void => {
      setAnswer({ asked, status, entry, offered })
      arranged.current?.()
    }
    // The team's own rules, read beside the roster once per asking: its
    // positions are what a coach may give here. Baseball's with no team, and
    // on any failure, thrown or refused.
    const fielded: Promise<readonly PlayerPosition[]> =
      teamId == null
        ? Promise.resolve(BASEBALL_POSITIONS)
        : Promise.resolve()
            .then(async () => await client.teamRules(teamId))
            .then(
              ({ rules }) => playerPositionsFor(rules),
              () => BASEBALL_POSITIONS
            )
    // The form waits for the player and the team's rules both, so that its
    // position picker is first drawn as the team fields and never redrawn.
    const read = async (): Promise<{
      entry: Saved | undefined
      offered: readonly PlayerPosition[]
    }> => {
      if (teamId == null) {
        const { bats, throws, name } = await client.player(userId)
        return {
          entry: {
            shortName: name,
            jersey: null,
            positions: [],
            bats,
            throws,
            nameDetails: undefined
          },
          offered: await fielded
        }
      }
      const roster = await client.roster(teamId, {
        includeFullNames: fullNames
      })
      return {
        entry: roster.find(
          row => String(row.userId) === userId && row.isPlayer
        ),
        offered: await fielded
      }
    }
    return readWithRetry(read, {
      loaded: ({ entry, offered }) => {
        land(entry == null ? 'missing' : 'loaded', entry, offered)
      },
      failed: error => {
        land(isRefusal(error) ? 'refused' : 'failed')
      }
    })
  }, [asked])

  // What is drawn follows from what was asked, in the render that asks it: a
  // form never stands a moment longer under another player or right.
  const now = answer?.asked === asked ? answer : undefined
  const status = access === 'failed' ? 'failed' : (now?.status ?? 'loading')
  const failing = status === 'failed'
  const tellFailing = useRef(onFailing)
  tellFailing.current = onFailing
  useEffect(() => {
    tellFailing.current?.(failing)
    return () => {
      tellFailing.current?.(false)
    }
  }, [failing])
  const [panels, setPanels] = useState<Panel[]>([
    { key: 0, status, still: false }
  ])
  const [panel] = panels
  if (panel.status !== status || panel.entry !== now?.entry)
    setPanels([
      {
        key: panel.key + 1,
        status,
        entry: now?.entry,
        offered: now?.offered,
        still: panel.status === 'loaded'
      }
    ])
  const { entries, gone } = useLeaving(panels, panelKey)

  return (
    <View>
      {entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          // It fades in where the form stood, and leaves as any card does.
          still={item.still && shown}
          leavesAtOnce={item.entry != null}
          onGone={() => {
            gone(key)
          }}
        >
          {item.entry != null ? (
            <SettingsForm
              client={client}
              teamId={teamId}
              userId={userId}
              entry={item.entry}
              offered={item.offered ?? BASEBALL_POSITIONS}
              onSaved={onSaved}
              onArranged={onArranged}
            />
          ) : item.status === 'loading' ? (
            <Card>
              <Text style={styles.muted}>{lstrings.player_loading}</Text>
            </Card>
          ) : (
            <PlayerCannotLoad
              message={
                item.status === 'missing'
                  ? lstrings.player_settings_not_on_team
                  : lstrings.player_settings_cannot_load
              }
              onRetry={
                item.status !== 'failed'
                  ? undefined
                  : () => {
                      onRetry?.()
                      if (access != null) return
                      setTries(count => count + 1)
                      onArranged?.()
                    }
              }
            />
          )}
        </Reveal>
      ))}
    </View>
  )
}

/**
 * The form one read drew, with the sections under it. Save is offered only
 * once something differs from what was read, and sends only what differs, so
 * two coaches changing two different things do not undo each other. A refusal
 * stays on the form, beside what was typed, rather than throwing it away.
 * Everything it holds ends with it: a save answered after it went changes no
 * later form, and still tells `onSaved`.
 */
function SettingsForm(props: {
  client: TeamStationClient
  teamId?: string
  userId: string
  entry: Saved
  /** The positions the team fields (`playerPositionsFor` of its rules). */
  offered: readonly PlayerPosition[]
  onSaved?: PlayerSettingsTabProps['onSaved']
  onArranged?: () => void
}): React.ReactElement {
  const {
    client,
    teamId,
    userId,
    entry: read,
    offered,
    onSaved,
    onArranged
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const [saved, setSaved] = useState(read)
  const [draft, setDraft] = useState(() => draftOf(read))
  const [error, setError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const told = useRef(onArranged)
  told.current = onArranged
  const rearranged = useCallback(() => {
    if (live.current) told.current?.()
  }, [])
  // How often the birth month's section changed the height of what stands
  // above the guardians.
  const [births, setBirths] = useState(0)
  const birthArranged = useCallback(() => {
    setBirths(count => count + 1)
    rearranged()
  }, [rearranged])

  const changes = changesOf(saved, draft, offered)
  const changed = Object.keys(changes).length > 0
  const problem = problemOf(saved, draft, offered)
  const shownError = error ?? problem
  const note = done && !changed ? lstrings.player_settings_saved : undefined
  const lines = `${shownError ?? ''} ${note ?? ''}`
  const movedByLines = useMovedTransition(lines)
  const movedByBirth = useMovedTransition(`${lines} ${births}`)

  const edit = (next: Partial<Draft>): void => {
    if (busy) return
    const edited = { ...draft, ...next }
    setDraft(edited)
    setDone(false)
    if (
      note != null ||
      (error ?? problemOf(saved, edited, offered)) !== shownError
    )
      rearranged()
  }

  const onShow = useModalShown()
  const save = (): void => {
    if (!onShow) return
    setBusy(true)
    setError(undefined)
    if (error != null) rearranged()
    const stored: Promise<{ saved: Saved; entry?: RosterEntry }> =
      teamId == null
        ? client
            .setPlayerBatsThrows(userId, changes)
            .then(({ bats, throws }) => ({ saved: { ...saved, bats, throws } }))
        : client
            .setPlayerSettings(teamId, userId, changes)
            .then(entry => ({ saved: entry, entry }))
    stored
      .then(({ saved: now, entry }) => {
        setSaved(now)
        setDraft(draftOf(now))
        setDone(true)
        rearranged()
        onSaved?.({ bats: now.bats, throws: now.throws }, entry)
      })
      .catch((caught: unknown) => {
        setError(
          caught instanceof Error && caught.message !== ''
            ? caught.message
            : lstrings.player_settings_cannot_save
        )
        rearranged()
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const fields: PlayerFormFields =
    teamId == null
      ? { name: 'hidden', hands: 'edit', jersey: false, positions: false }
      : {
          name: draft.name == null ? 'hidden' : 'edit',
          hands: saved.ownIdentity === true ? 'readOnly' : 'edit',
          jersey: true,
          positions: true
        }
  return (
    <View style={styles.sections}>
      <Card style={styles.form}>
        <PlayerForm
          value={formValueOf(draft)}
          fields={fields}
          disabled={busy}
          offeredPositions={offered}
          onChange={next => {
            edit({
              ...(draft.name == null
                ? {}
                : {
                    name: { firstName: next.firstName, lastName: next.lastName }
                  }),
              jersey: next.jersey,
              // In the stored order, so positions compare as a set and a
              // picked SF stays.
              positions: STORED_PLAYER_POSITIONS.filter(position =>
                next.positions.includes(position)
              ),
              bats: next.bats,
              throws: next.throws
            })
          }}
        />

        <Lines
          error={shownError}
          note={note}
          gapBefore={theme.rem(theme.spaceMdRem)}
        />

        <Animated.View layout={movedByLines}>
          <DisabledFade disabled={busy || !changed || problem != null}>
            <Button
              label={lstrings.player_settings_save}
              accessibilityLabel={lstrings.player_settings_save}
              busy={busy}
              disabled={!changed || problem != null}
              style={styles.lit}
              onPress={save}
            />
          </DisabledFade>
        </Animated.View>
      </Card>
      <BirthMonthSection
        client={client}
        userId={userId}
        layout={movedByLines}
        onArranged={birthArranged}
      />
      {teamId != null && saved.ownIdentity !== true && (
        <Animated.View layout={movedByBirth}>
          <GuardiansSection
            client={client}
            teamId={teamId}
            userId={userId}
            playerName={saved.shortName}
            onArranged={rearranged}
          />
        </Animated.View>
      )}
    </View>
  )
}

/** The draft as the player form holds it. */
function formValueOf(draft: Draft): PlayerFormValue {
  return {
    firstName: draft.name?.firstName ?? '',
    lastName: draft.name?.lastName ?? '',
    jersey: draft.jersey,
    throws: draft.throws,
    bats: draft.bats,
    positions: draft.positions
  }
}

/** Why the changes cannot be sent, if there are any and they cannot. */
function problemOf(
  saved: Saved,
  draft: Draft,
  offered: readonly PlayerPosition[]
): string | undefined {
  const changes = changesOf(saved, draft, offered)
  if (Object.keys(changes).length === 0) return undefined
  const value = formValueOf(draft)
  // A jersey stored before the form checked jerseys is the player's until
  // somebody changes it: only an edited one is held to the digits rule.
  return playerFormError(
    { ...value, jersey: 'jersey' in changes ? value.jersey : '' },
    { nameRequired: draft.name != null }
  )
}

/**
 * An error and a note in a card, each coming and going with its gap, and one
 * text leaving as another takes its place.
 */
function Lines(props: {
  error?: string
  note?: string
  gapBefore?: number
  gapAfter?: number
  leavesAtOnce?: boolean
}): React.ReactElement {
  const { error, note, ...reveal } = props
  const styles = getStyles(useTheme())
  const lines = useMemo(
    () => [
      ...(error == null ? [] : [{ text: error, isError: true }]),
      ...(note == null ? [] : [{ text: note, isError: false }])
    ],
    [error, note]
  )
  const { entries, gone } = useLeaving(lines, lineKey)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          {...reveal}
          shown={shown}
          appear={fresh}
          onGone={() => {
            gone(key)
          }}
        >
          <Text
            accessibilityRole={item.isError ? 'alert' : undefined}
            style={item.isError ? styles.error : styles.muted}
          >
            {item.text}
          </Text>
        </Reveal>
      ))}
    </>
  )
}

const lineKey = (line: { text: string; isError: boolean }): string =>
  `${line.isError ? 'error' : 'note'} ${line.text}`

/** A month and a year of birth, never a day, with the age it makes today. */
function BirthMonthSection(props: {
  client: TeamStationClient
  userId: string
  /** Its own move, when what is above it comes or goes (`Reveal`). */
  layout?: BaseAnimationBuilder
  /** It came, or a line in it came or went. */
  onArranged: () => void
}): React.ReactElement {
  const { client, userId, layout, onArranged } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(theme.spaceMdRem)
  const reduced = useMotionPreference(true)
  /** Undefined while loading, and for somebody not shown it at all. */
  const [saved, setSaved] = useState<BirthMonth | null | undefined>(undefined)
  const [month, setMonth] = useState<number | null>(null)
  const [year, setYear] = useState(new Date().getUTCFullYear() - 12)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [mayClear, setMayClear] = useState(false)
  const [band, setBand] = useState<AgeBand>('unknown')

  const show = (birth: BirthMonth | null): void => {
    setSaved(birth)
    setMonth(birth?.month ?? null)
    if (birth != null) setYear(birth.year)
  }

  useEffect(() => {
    let live = true
    client
      .player(userId)
      .then(player => {
        if (!live || player.birthMonth === undefined) return
        setMayClear(player.mayClearAge)
        setBand(player.ageBand ?? 'unknown')
        show(parseBirthMonth(player.birthMonth) ?? null)
        onArranged()
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, userId, onArranged])
  const moved = useMovedTransition(`${error ?? ''} ${note ?? ''}`)
  // A guardian changes an age the person gave, among the bands a guardian may
  // move it to (13 to 17 and under 13); a site administrator changes any.
  const editable = mayClear || band === 'minor' || band === 'under13'

  const thisYear = new Date().getUTCFullYear()
  const changed =
    month != null && (saved?.month !== month || saved?.year !== year)
  const onShow = useModalShown()
  const send = (birth: BirthMonth | null): void => {
    if (!onShow) return
    setBusy(true)
    setError(undefined)
    setNote(undefined)
    if (error != null || note != null) onArranged()
    client
      .setAge(userId, birth)
      .then(answer => {
        setBand(answer.band)
        show(parseBirthMonth(answer.birthMonth) ?? null)
        setNote(
          birth == null
            ? lstrings.player_birth_cleared
            : lstrings.player_birth_saved
        )
        onArranged()
      })
      .catch((caught: unknown) => {
        setError(
          caught instanceof Error && caught.message !== ''
            ? caught.message
            : lstrings.player_settings_cannot_save
        )
        onArranged()
      })
      .finally(() => {
        setBusy(false)
      })
  }
  const choose = (next: { month?: number; year?: number }): void => {
    if (next.month != null) setMonth(next.month)
    if (next.year != null) setYear(next.year)
    setNote(undefined)
    if (note != null) onArranged()
  }

  return (
    <Reveal
      shown={saved !== undefined}
      leavesAtOnce
      gapBefore={theme.rem(theme.spaceLgRem)}
      layout={layout}
      style={styles.section}
    >
      <SectionHeader title={lstrings.player_birth} />
      <Card style={styles.form}>
        <Lines
          note={
            saved == null
              ? band === 'adult'
                ? lstrings.player_birth_adult
                : lstrings.player_birth_none
              : sprintf(
                  lstrings.player_birth_shown,
                  monthName(saved.month),
                  saved.year,
                  ageOn(saved.year, saved.month, new Date())
                )
          }
          gapAfter={gap}
          // Private: with Reduce Motion on, a fade would outlast the form.
          leavesAtOnce={reduced}
        />
        <Text style={styles.muted}>{lstrings.player_birth_detail}</Text>
        {/* Private, as the line above is, and so gone at once as that is. */}
        <Reveal
          shown={editable}
          leavesAtOnce={reduced}
          gapBefore={gap}
          style={styles.form}
        >
          <Text style={styles.label}>
            {lstrings.player_birth_month.toUpperCase()}
          </Text>
          <View
            style={styles.chips}
            accessibilityRole="radiogroup"
            accessibilityLabel={lstrings.player_birth_month}
          >
            {MONTHS.map(number => (
              <Chip
                key={number}
                label={monthName(number).slice(0, 3)}
                accessibilityLabel={`${lstrings.player_birth_month} ${monthName(number)}`}
                role="radio"
                on={month === number}
                disabled={busy}
                onPress={() => {
                  choose({ month: number })
                }}
              />
            ))}
          </View>

          <Text style={styles.label}>
            {lstrings.player_birth_year.toUpperCase()}
          </Text>
          <View style={styles.stepper}>
            <Chip
              label="−"
              accessibilityLabel={lstrings.player_birth_year_earlier}
              role="button"
              on={false}
              disabled={busy || year <= EARLIEST_YEAR}
              onPress={() => {
                choose({ year: year - 1 })
              }}
            />
            <Text
              style={styles.year}
              accessibilityLabel={`${lstrings.player_birth_year} ${year}`}
            >
              {year}
            </Text>
            <Chip
              label="+"
              accessibilityLabel={lstrings.player_birth_year_later}
              role="button"
              on={false}
              disabled={busy || year >= thisYear}
              onPress={() => {
                choose({ year: year + 1 })
              }}
            />
          </View>

          <Lines error={error} note={note} gapBefore={gap} />
          <Animated.View layout={moved} style={styles.form}>
            <DisabledFade disabled={busy || !changed}>
              <Button
                label={lstrings.player_birth_save}
                accessibilityLabel={lstrings.player_birth_save}
                busy={busy}
                disabled={!changed}
                style={styles.lit}
                onPress={() => {
                  if (month != null) send({ year, month })
                }}
              />
            </DisabledFade>
            {mayClear && (
              <DisabledFade disabled={busy || band === 'unknown'}>
                <Button
                  label={lstrings.player_birth_clear}
                  accessibilityLabel={lstrings.player_birth_clear}
                  kind="text"
                  disabled={busy || band === 'unknown'}
                  style={styles.lit}
                  onPress={() => {
                    send(null)
                  }}
                />
              </DisabledFade>
            )}
          </Animated.View>
        </Reveal>
        <Lines
          note={
            editable
              ? undefined
              : band === 'unknown'
                ? lstrings.player_birth_unknown
                : lstrings.player_birth_adult_fixed
          }
          gapBefore={gap}
          leavesAtOnce={reduced}
        />
      </Card>
    </Reveal>
  )
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const EARLIEST_YEAR = 1900

/** `March`, from 3. */
function monthName(month: number): string {
  return (lstrings as Record<string, string>)[`month_${month}`] ?? String(month)
}

const NO_GUARDIANS: Guardian[] = []

const guardianKey = (guardian: Guardian): string => guardian.userId

/** `Guardian · pat@example.test`. */
const guardianDetail = (guardian: Guardian): string =>
  [kindLabel(guardian.kind), guardian.email]
    .filter(item => item != null)
    .join(' \u00b7 ')

/** One of the player's guardians, coming to and leaving a list on show. */
function GuardianRow(props: {
  guardian: Guardian
  shown: boolean
  appear: boolean
  /**
   * What the rows above it say. Only a change of theirs moves it: one below
   * can shorten the page enough to scroll it, which is no move of its own.
   */
  above: string
  onGone: () => void
}): React.ReactElement {
  const { guardian, above, ...row } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const moved = useMovedTransition(above)
  return (
    <Reveal
      {...row}
      leavesAtOnce={reduced}
      gapAfter={theme.rem(theme.spaceMdRem)}
      layout={moved}
    >
      <Text style={styles.name}>{guardian.name}</Text>
      <Text style={styles.muted}>{guardianDetail(guardian)}</Text>
    </Reveal>
  )
}

/**
 * The player's guardians and adult family members, and the way to change
 * them: `GuardiansModal`. One taken off there shrinks and fades away, as the
 * viewer may still see them; the whole form goes at once with the right to
 * (`PlayerSettingsTab`).
 */
function GuardiansSection(props: {
  client: TeamStationClient
  teamId: string
  userId: string
  playerName: string
  /** What its card lists came, went or changed. */
  onArranged: () => void
}): React.ReactElement {
  const { client, teamId, userId, playerName, onArranged } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(theme.spaceMdRem)
  const reduced = useMotionPreference(true)
  const [guardians, setGuardians] = useState<Guardian[] | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let live = true
    client
      .guardians(teamId, userId)
      .then(list => {
        if (!live) return
        setGuardians(list)
        onArranged()
      })
      .catch(() => {
        if (!live) return
        setFailed(true)
        onArranged()
      })
    return () => {
      live = false
    }
  }, [client, teamId, userId, onArranged])
  const listed = !failed && guardians != null ? guardians : NO_GUARDIANS
  // Every change of the list, whose rows change the height above Manage.
  const [changes, setChanges] = useState(0)
  const moved = useMovedTransition(
    `${failed} ${guardians == null} ${listed.length} ${changes}`
  )
  const rows = useLeaving(listed, guardianKey)
  // Rows that come with the list come as part of it; only one that joins a
  // list already drawn grows in on its own.
  const wasListed = useRef(false)
  useEffect(() => {
    wasListed.current = listed.length > 0
  })

  return (
    <View style={styles.section}>
      <SectionHeader title={lstrings.guardians_title} />
      <Card style={styles.form}>
        <Reveal shown={!failed && guardians == null} gapAfter={gap}>
          <Text style={styles.muted}>{lstrings.player_loading}</Text>
        </Reveal>
        <Reveal shown={failed} gapAfter={gap}>
          <Text accessibilityRole="alert" style={styles.error}>
            {lstrings.guardians_cannot_load}
          </Text>
        </Reveal>
        <Reveal
          shown={!failed && guardians != null && listed.length === 0}
          gapAfter={gap}
        >
          <Text style={styles.muted}>{lstrings.guardians_none}</Text>
        </Reveal>
        <Reveal
          shown={listed.length > 0}
          // Private: with Reduce Motion on, a fade would outlast the form.
          leavesAtOnce={reduced}
          gapAfter={gap}
          style={styles.form}
        >
          {rows.entries.map(({ key, item: guardian, shown, fresh }, index) => (
            <GuardianRow
              key={key}
              guardian={guardian}
              shown={shown}
              appear={fresh && wasListed.current}
              above={rows.entries
                .slice(0, index)
                .filter(entry => entry.shown)
                .map(({ item }) => `${item.name} ${guardianDetail(item)}`)
                .join('\n')}
              onGone={() => {
                rows.gone(key)
              }}
            />
          ))}
        </Reveal>
        <Animated.View layout={moved}>
          <Button
            label={lstrings.guardians_manage}
            accessibilityLabel={lstrings.guardians_manage}
            kind="secondary"
            onPress={() => {
              setOpen(true)
            }}
          />
        </Animated.View>
      </Card>
      <HeldSheet>
        {open && (
          <GuardiansModal
            client={client}
            teamId={teamId}
            playerId={userId}
            playerName={playerName}
            onChanged={list => {
              setGuardians(list)
              setChanges(count => count + 1)
              onArranged()
            }}
            onClose={() => {
              setOpen(false)
            }}
          />
        )}
      </HeldSheet>
    </View>
  )
}

/** The form's starting point: what the roster, or the player, says now. */
function draftOf(entry: Saved): Draft {
  const details = entry.nameDetails
  let name: PlayerSettings['name']
  if (details != null) {
    const first = details.firstName?.trim() ?? ''
    const last = details.lastName?.trim() ?? ''
    const full = rosterFullName({ id: 0, ...details })
    // Legacy imports sometimes stored only one part. Preserve the full label
    // when constructing the two edit fields instead of dropping its surname.
    if (first !== '' && last !== '') name = { firstName: first, lastName: last }
    else if (first !== '' && (full === first || full.startsWith(first + ' '))) {
      name = { firstName: first, lastName: full.slice(first.length).trim() }
    } else if (last !== '' && (full === last || full.endsWith(' ' + last))) {
      name = { firstName: full.slice(0, -last.length).trim(), lastName: last }
    } else {
      const [firstName, ...rest] = full.split(/\s+/)
      name = { firstName, lastName: rest.join(' ') }
    }
  }
  return {
    name,
    jersey: entry.jersey ?? '',
    positions: STORED_PLAYER_POSITIONS.filter(position =>
      entry.positions.includes(position)
    ),
    bats: entry.bats,
    throws: entry.throws
  }
}

/**
 * The fields that differ from the roster entry, and nothing else. An emptied
 * jersey field is no number; positions compare as a set. `offered` is what
 * the team fields (`playerPositionsFor` of its rules).
 */
export function changesOf(
  saved: Saved,
  draft: Draft,
  offered: readonly PlayerPosition[]
): PlayerSettings {
  const changes: PlayerSettings = {}
  const previousName = draftOf(saved).name
  if (draft.name != null && previousName != null) {
    const name = {
      firstName: draft.name.firstName.trim(),
      lastName: draft.name.lastName.trim()
    }
    if (
      name.firstName !== previousName.firstName ||
      name.lastName !== previousName.lastName
    )
      changes.name = name
  }
  const jersey = draft.jersey.trim() === '' ? null : draft.jersey.trim()
  if (jersey !== saved.jersey) changes.jersey = jersey
  // The request replaces every position, so a stored one this editor does
  // not offer (SF on a Baseball team, EF) goes back as it was; only an
  // offered one can change.
  const positions = STORED_PLAYER_POSITIONS.filter(position =>
    offered.includes(position)
      ? draft.positions.includes(position)
      : saved.positions.includes(position)
  )
  if (draftOf(saved).positions.join(' ') !== positions.join(' '))
    changes.positions = positions
  if (draft.bats !== saved.bats) changes.bats = draft.bats
  if (draft.throws !== saved.throws) changes.throws = draft.throws
  return changes
}

/** One choice: a position to tick, or a hand to pick. */
function Chip(props: {
  label: string
  accessibilityLabel?: string
  role: 'radio' | 'button'
  on: boolean
  disabled: boolean
  onPress: () => void
}): React.ReactElement {
  const { label, role, on, disabled, onPress } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const eased = useEasedPill(
    on,
    [theme.pillBackground, theme.pillActiveBackground],
    [theme.pillTextColor, theme.pillActiveTextColor]
  )
  return (
    <AnimatedPressable
      accessibilityRole={role}
      accessibilityLabel={props.accessibilityLabel ?? label}
      accessibilityState={{
        checked: role === 'radio' ? on : undefined,
        selected: role === 'button' ? on : undefined,
        disabled
      }}
      // react-native-web does not render `aria-checked` from
      // `accessibilityState`, so the web says it directly.
      aria-checked={role === 'radio' ? on : undefined}
      aria-pressed={role === 'button' ? on : undefined}
      disabled={disabled}
      onPress={onPress}
      style={[styles.chip, eased.fill]}
    >
      <Animated.Text style={[styles.chipLabel, eased.label]}>
        {label}
      </Animated.Text>
    </AnimatedPressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  sections: {
    gap: theme.rem(theme.spaceLgRem)
  },
  section: {
    gap: theme.rem(theme.spaceSmRem)
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem)
  },
  year: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '600',
    color: theme.primaryTextColor,
    minWidth: theme.rem(3.5),
    textAlign: 'center'
  },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  form: {
    gap: theme.rem(theme.spaceMdRem)
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '600',
    letterSpacing: theme.rem(0.04),
    color: theme.secondaryTextColor
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.rem(theme.spaceSmRem)
  },
  chip: {
    minHeight: theme.rem(2.75),
    minWidth: theme.rem(3),
    paddingHorizontal: theme.rem(theme.spaceMdRem),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radiusPill
  },
  chipLabel: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600'
  },
  /** In a `DisabledFade`, which owns the button's opacity. */
  lit: { opacity: 1 },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
