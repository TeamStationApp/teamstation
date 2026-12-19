import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Switch, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type { DivisionPair } from '../../common/gameRules/pairs'
import type { SeasonDetail, SeasonDivision } from '../../common/seasons'
import { Button, ListCard, ListRow, SectionHeader } from '../components'
import { useMovedTransition } from '../components/presenceMotion'
import { RadioRows } from '../components/RadioRows'
import { Reveal } from '../components/Reveal'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { noteGameRulesWrite } from './gameRulesWrites'

/** What a pair of divisions sets, without the divisions. */
type PairRules = Pick<DivisionPair, 'homeRuns' | 'runLimit' | 'exhibition'>

const DEFAULT_RULES: PairRules = {
  homeRuns: 'own',
  runLimit: 'off',
  exhibition: false
}

/** The key of two divisions, in either order. */
export const pairKey = (a: string, b: string): string =>
  JSON.stringify([a, b].sort())

const HOME_RUNS: Array<{ id: DivisionPair['homeRuns']; label: string }> = [
  { id: 'own', label: lstrings.game_rules_pair_home_own },
  { id: 'home', label: lstrings.game_rules_pair_home_home },
  { id: 'lower', label: lstrings.game_rules_pair_home_lower },
  { id: 'higher', label: lstrings.game_rules_pair_home_higher },
  { id: 'choose', label: lstrings.game_rules_pair_home_choose }
]

type RunStep = 'off' | 'choose' | number

const runStep = (limit: DivisionPair['runLimit']): RunStep =>
  typeof limit === 'string' ? limit : limit.runs

/** Off, At game start, 3 … 10 runs, and a stored count outside them in order. */
export function runSteps(shown: RunStep): RunStep[] {
  const runs = Array.from({ length: 8 }, (unused, i) => i + 3)
  if (typeof shown === 'number' && !runs.includes(shown)) {
    runs.push(shown)
    runs.sort((a, b) => a - b)
  }
  return ['off', 'choose', ...runs]
}

const formatRunStep = (step: RunStep): string =>
  step === 'off'
    ? lstrings.game_rules_off
    : step === 'choose'
      ? lstrings.game_rules_pair_run_choose
      : sprintf(lstrings.game_rules_runs, step)

const sameRules = (a: PairRules, b: PairRules): boolean =>
  a.homeRuns === b.homeRuns &&
  a.exhibition === b.exhibition &&
  JSON.stringify(a.runLimit) === JSON.stringify(b.runLimit)

/**
 * The edits over `holds`, from edits over the pairs a save sent: a sent
 * pair with no edit keeps showing what was sent, and an entry equal to
 * what its pair holds is no edit, so the pair follows the next read.
 */
const rebase = (
  edits: ReadonlyMap<string, PairRules>,
  sent: ReadonlyMap<string, PairRules>,
  holds: ReadonlyMap<string, PairRules>
): Map<string, PairRules> => {
  const next = new Map<string, PairRules>()
  for (const [key, rules] of new Map([...sent, ...edits]))
    if (!sameRules(rules, holds.get(key) ?? DEFAULT_RULES)) next.set(key, rules)
  return next
}

/** The stored pairs by their key. */
const storedMap = (
  pairs: readonly DivisionPair[] | null | undefined
): Map<string, PairRules> =>
  new Map(
    (pairs ?? []).map(pair => [
      pairKey(pair.a, pair.b),
      {
        homeRuns: pair.homeRuns,
        runLimit: pair.runLimit,
        exhibition: pair.exhibition
      }
    ])
  )

const PairCard = React.memo(function PairCard({
  aId,
  bId,
  aName,
  bName,
  homeRuns,
  step,
  exhibition,
  onChange
}: {
  aId: string
  bId: string
  aName: string
  bName: string
  homeRuns: PairRules['homeRuns']
  step: RunStep
  exhibition: boolean
  onChange: (key: string, rules: PairRules) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const key = pairKey(aId, bId)
  const named = (label: string): string =>
    sprintf(lstrings.game_rules_pair_row, label, aName, bName)
  const rules: PairRules = {
    homeRuns,
    runLimit: typeof step === 'number' ? { runs: step } : step,
    exhibition
  }
  return (
    <View style={styles.section}>
      <SectionHeader
        title={sprintf(lstrings.game_rules_pair_title, aName, bName)}
        titleLines={2}
      />
      {/* Its choices are radio rows, under their name on the rows' inset;
          each is named with its pair, as every pair offers the same. */}
      <View style={styles.choice}>
        <Text style={styles.label}>{lstrings.game_rules_pair_home_runs}</Text>
        <RadioRows
          label={named(lstrings.game_rules_pair_home_runs)}
          choices={HOME_RUNS.map(({ id, label }) => ({
            key: id,
            label,
            accessibilityLabel: named(label)
          }))}
          value={homeRuns}
          onChoose={next => {
            if (next !== homeRuns) onChange(key, { ...rules, homeRuns: next })
          }}
        />
      </View>
      <ListCard>
        <SettingStepperRow<RunStep>
          label={lstrings.game_rules_pair_run_limit}
          accessibilityLabel={named(lstrings.game_rules_pair_run_limit)}
          steps={runSteps(step)}
          value={step}
          format={formatRunStep}
          onChange={next => {
            onChange(key, {
              ...rules,
              runLimit: typeof next === 'number' ? { runs: next } : next
            })
          }}
        />
        {/* The whole row is the switch. */}
        <ListRow
          title={lstrings.game_rules_pair_exhibition}
          titleNumberOfLines={0}
          accessibilityLabel={named(lstrings.game_rules_pair_exhibition)}
          toggle
          checked={exhibition}
          onPress={() => {
            onChange(key, { ...rules, exhibition: !exhibition })
          }}
          end={<Switch value={exhibition} />}
        />
      </ListCard>
    </View>
  )
})

/**
 * Season Settings' Games Between Divisions: for each pair of the season's
 * divisions, whose home-run limit applies, a run limit per half-inning, and
 * whether such games are exhibitions. Save stores every pair that differs
 * from the defaults, and takes the season the answer gives. Only the
 * admin's edits are held here, over what the season stores, so a pair being
 * edited keeps its edit when the season is read again, and an edit made
 * while a save is under way outlives it. Each card takes its pair's names
 * and values alone, so a read that changes none of them re-renders none.
 * Its refusal and its saved line grow in and collapse out, and it tells its
 * page when one comes, goes or changes (`onMoves`), in that same update, so
 * what stands below it moves as they do.
 */
export const DivisionPairsCard = React.memo(function DivisionPairsCard({
  client,
  seasonId,
  divisions,
  divisionPairs,
  onSaved,
  onMoves
}: {
  client: TeamStationClient
  seasonId: string
  divisions: readonly SeasonDivision[]
  divisionPairs: readonly DivisionPair[] | null | undefined
  onSaved: (season: SeasonDetail) => void
  /** Its refusal or saved line comes, goes or changes: what is below moves. */
  onMoves?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const stored = useMemo(() => storedMap(divisionPairs), [divisionPairs])
  /** The pairs edited since they were last saved, by their key. */
  const [edits, setEdits] = useState<ReadonlyMap<string, PairRules>>(
    () => new Map()
  )
  /** The edits a save under way sent: what those pairs hold once it answers. */
  const [sent, setSent] = useState<ReadonlyMap<string, PairRules> | null>(null)
  const busy = sent != null
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  /** The lines as last set, so a change can tell the page in its update. */
  const lines = useRef({ error, notice })
  const moves = useRef(onMoves)
  moves.current = onMoves
  const say = useCallback(
    (next: Partial<{ error: string; notice: string }>): void => {
      const was = lines.current
      const now = { ...was, ...next }
      lines.current = now
      if (now.error !== was.error || now.notice !== was.notice)
        moves.current?.()
      setError(now.error)
      setNotice(now.notice)
    },
    []
  )
  // With Reduce Motion, what the refusal moves cross-fades to its place.
  const saveMoved = useMovedTransition(error)
  /** What the season stores now, for an edit to compare with. */
  const storedNow = useRef(stored)
  storedNow.current = stored
  /** `sent`, for `onChange`, set as the save starts and settles. */
  const sending = useRef(sent)
  // A pair shows its edit, else what it holds: while a save is under way,
  // what the save sent for it, else what is stored. An edit back to what
  // the pair holds is no edit: the pair follows the next read, which a held
  // entry would hide and Save would then overwrite.
  const onChange = useCallback(
    (key: string, rules: PairRules): void => {
      say({ notice: '' })
      setEdits(current => {
        const next = new Map(current)
        const holds =
          sending.current?.get(key) ??
          storedNow.current.get(key) ??
          DEFAULT_RULES
        if (sameRules(rules, holds)) next.delete(key)
        else next.set(key, rules)
        return next
      })
    },
    [say]
  )
  const pairs = useMemo(() => {
    const list: Array<[SeasonDivision, SeasonDivision]> = []
    for (let i = 0; i < divisions.length; i++)
      for (let j = i + 1; j < divisions.length; j++)
        list.push([divisions[i], divisions[j]])
    return list
  }, [divisions])
  const storedRules = (key: string): PairRules =>
    stored.get(key) ?? DEFAULT_RULES
  const rulesOf = (key: string): PairRules =>
    edits.get(key) ?? sent?.get(key) ?? storedRules(key)
  const changed = [...edits].some(
    ([key, rules]) => !sameRules(rules, storedRules(key))
  )
  const save = async (): Promise<void> => {
    const out = edits
    sending.current = out
    setSent(out)
    say({ error: '', notice: '' })
    try {
      const kept = pairs.flatMap(([a, b]) => {
        const rules = rulesOf(pairKey(a.id, b.id))
        return sameRules(rules, DEFAULT_RULES)
          ? []
          : [{ a: a.id, b: b.id, ...rules }]
      })
      const season = await client.updateSeason(seasonId, {
        divisionPairs: kept.length === 0 ? null : kept
      })
      noteGameRulesWrite(client)
      // What the answer holds is stored now; an edit made since stays.
      const now = storedMap(season.divisionPairs)
      setEdits(current => rebase(current, out, now))
      say({ notice: lstrings.game_rules_pairs_saved })
      onSaved(season)
    } catch (caught) {
      // Not stored: each pair keeps what it shows, as an edit over the
      // store when it differs from what is stored.
      setEdits(current => rebase(current, out, storedNow.current))
      say({
        error:
          caught instanceof Error
            ? caught.message
            : lstrings.game_rules_pairs_cannot_save
      })
    } finally {
      sending.current = null
      setSent(null)
    }
  }
  return (
    <View testID="division-pairs" style={styles.section}>
      <SectionHeader title={lstrings.game_rules_pairs_title} />
      {divisions.length < 2 ? (
        <Text style={styles.hint}>
          {lstrings.game_rules_pairs_one_division}
        </Text>
      ) : (
        <>
          {pairs.map(([a, b]) => {
            const key = pairKey(a.id, b.id)
            const rules = rulesOf(key)
            return (
              <PairCard
                key={key}
                aId={a.id}
                bId={b.id}
                aName={a.name}
                bName={b.name}
                homeRuns={rules.homeRuns}
                step={runStep(rules.runLimit)}
                exhibition={rules.exhibition}
                onChange={onChange}
              />
            )
          })}
          <Reveal shown={error !== ''} gapBefore={theme.rem(SECTION_GAP_REM)}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          </Reveal>
          <Animated.View layout={saveMoved}>
            <Button
              label={lstrings.game_rules_pairs_save}
              busy={busy}
              disabled={!changed || busy}
              onPress={() => {
                save().catch(() => undefined)
              }}
            />
          </Animated.View>
          <Reveal
            shown={notice !== ''}
            gapBefore={theme.rem(SECTION_GAP_REM)}
            layout={saveMoved}
          >
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              {notice}
            </Text>
          </Reveal>
        </>
      )}
    </View>
  )
})

/** Between a section's parts. */
const SECTION_GAP_REM = 0.75

/** Notes, refusals and a choice's name sit on the rows' inset. */
const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(SECTION_GAP_REM) },
  choice: { gap: theme.rem(0.5) },
  label: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  hint: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
