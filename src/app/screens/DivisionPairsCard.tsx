import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type { DivisionPair } from '../../common/gameRules/pairs'
import type { SeasonDetail, SeasonDivision } from '../../common/seasons'
import { Button, ListCard, SectionHeader } from '../components'
import { useGameRuleMotion } from '../components/settings/gameRuleMotion'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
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
      <ListCard>
        <SettingChoiceRow
          label={lstrings.game_rules_pair_home_runs}
          accessibilityLabel={named(lstrings.game_rules_pair_home_runs)}
          options={HOME_RUNS}
          selected={homeRuns}
          onSelect={next => {
            onChange(key, { ...rules, homeRuns: next })
          }}
        />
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
        <SettingToggleRow
          label={lstrings.game_rules_pair_exhibition}
          accessibilityLabel={named(lstrings.game_rules_pair_exhibition)}
          value={exhibition}
          onChange={next => {
            onChange(key, { ...rules, exhibition: next })
          }}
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
 */
export const DivisionPairsCard = React.memo(function DivisionPairsCard({
  client,
  seasonId,
  divisions,
  divisionPairs,
  onSaved
}: {
  client: TeamStationClient
  seasonId: string
  divisions: readonly SeasonDivision[]
  divisionPairs: readonly DivisionPair[] | null | undefined
  onSaved: (season: SeasonDetail) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const motion = useGameRuleMotion()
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
  /** What the season stores now, for an edit to compare with. */
  const storedNow = useRef(stored)
  storedNow.current = stored
  /** `sent`, for `onChange`, set as the save starts and settles. */
  const sending = useRef(sent)
  // A pair shows its edit, else what it holds: while a save is under way,
  // what the save sent for it, else what is stored. An edit back to what
  // the pair holds is no edit: the pair follows the next read, which a held
  // entry would hide and Save would then overwrite.
  const onChange = useCallback((key: string, rules: PairRules): void => {
    setNotice('')
    setEdits(current => {
      const next = new Map(current)
      const holds =
        sending.current?.get(key) ?? storedNow.current.get(key) ?? DEFAULT_RULES
      if (sameRules(rules, holds)) next.delete(key)
      else next.set(key, rules)
      return next
    })
  }, [])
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
    setError('')
    setNotice('')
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
      setNotice(lstrings.game_rules_pairs_saved)
      onSaved(season)
    } catch (caught) {
      // Not stored: each pair keeps what it shows, as an edit over the
      // store when it differs from what is stored.
      setEdits(current => rebase(current, out, storedNow.current))
      setError(
        caught instanceof Error
          ? caught.message
          : lstrings.game_rules_pairs_cannot_save
      )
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
          {error !== '' && (
            <Animated.Text
              accessibilityRole="alert"
              entering={motion.entering}
              exiting={motion.exiting}
              style={styles.error}
            >
              {error}
            </Animated.Text>
          )}
          <Animated.View layout={motion.layout}>
            <Button
              label={lstrings.game_rules_pairs_save}
              busy={busy}
              disabled={!changed || busy}
              onPress={() => {
                save().catch(() => undefined)
              }}
            />
          </Animated.View>
          {notice !== '' && (
            <Animated.Text
              accessibilityLiveRegion="polite"
              entering={motion.entering}
              exiting={motion.exiting}
              layout={motion.layout}
              style={styles.hint}
            >
              {notice}
            </Animated.Text>
          )}
        </>
      )}
    </View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  hint: {
    padding: theme.rem(0.5),
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
