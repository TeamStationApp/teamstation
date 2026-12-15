import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { DivisionPair } from '../../common/gameRules/pairs'
import type { SeasonDetail, SeasonDivision } from '../../common/seasons'
import { Button, ListCard, SectionHeader } from '../components'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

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
  a,
  b,
  rules,
  onChange
}: {
  a: SeasonDivision
  b: SeasonDivision
  rules: PairRules
  onChange: (key: string, rules: PairRules) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const key = pairKey(a.id, b.id)
  const named = (label: string): string =>
    sprintf(lstrings.game_rules_pair_row, label, a.name, b.name)
  const step = runStep(rules.runLimit)
  return (
    <View style={styles.section}>
      <SectionHeader
        title={sprintf(lstrings.game_rules_pair_title, a.name, b.name)}
        titleLines={2}
      />
      <ListCard>
        <SettingChoiceRow
          label={lstrings.game_rules_pair_home_runs}
          accessibilityLabel={named(lstrings.game_rules_pair_home_runs)}
          options={HOME_RUNS}
          selected={rules.homeRuns}
          onSelect={homeRuns => {
            onChange(key, { ...rules, homeRuns })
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
          value={rules.exhibition}
          onChange={exhibition => {
            onChange(key, { ...rules, exhibition })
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
 * from the defaults, and takes the season the answer gives. A pair being
 * edited keeps its edit when the season is read again.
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
  const stored = useMemo(() => storedMap(divisionPairs), [divisionPairs])
  const [draft, setDraft] = useState(stored)
  /** The pairs edited since the last save, which a new read leaves alone. */
  const edited = useRef(new Set<string>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lastStored = useRef(stored)
  useEffect(() => {
    if (lastStored.current === stored) return
    lastStored.current = stored
    setDraft(current => {
      const next = new Map(stored)
      for (const key of edited.current) {
        const kept = current.get(key)
        if (kept == null) next.delete(key)
        else next.set(key, kept)
      }
      return next
    })
  }, [stored])
  const onChange = useCallback((key: string, rules: PairRules): void => {
    edited.current.add(key)
    setNotice('')
    setDraft(current => new Map(current).set(key, rules))
  }, [])
  const pairs = useMemo(() => {
    const list: Array<[SeasonDivision, SeasonDivision]> = []
    for (let i = 0; i < divisions.length; i++)
      for (let j = i + 1; j < divisions.length; j++)
        list.push([divisions[i], divisions[j]])
    return list
  }, [divisions])
  const rulesOf = (map: Map<string, PairRules>, key: string): PairRules =>
    map.get(key) ?? DEFAULT_RULES
  const changed = pairs.some(
    ([a, b]) =>
      !sameRules(
        rulesOf(draft, pairKey(a.id, b.id)),
        rulesOf(stored, pairKey(a.id, b.id))
      )
  )
  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const kept = pairs.flatMap(([a, b]) => {
        const rules = rulesOf(draft, pairKey(a.id, b.id))
        return sameRules(rules, DEFAULT_RULES)
          ? []
          : [{ a: a.id, b: b.id, ...rules }]
      })
      const season = await client.updateSeason(seasonId, {
        divisionPairs: kept.length === 0 ? null : kept
      })
      edited.current.clear()
      setDraft(storedMap(season.divisionPairs))
      setNotice(lstrings.game_rules_pairs_saved)
      onSaved(season)
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : lstrings.game_rules_pairs_cannot_save
      )
    } finally {
      setBusy(false)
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
            return (
              <PairCard
                key={key}
                a={a}
                b={b}
                rules={rulesOf(draft, key)}
                onChange={onChange}
              />
            )
          })}
          {error !== '' && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
          <Button
            label={lstrings.game_rules_pairs_save}
            busy={busy}
            disabled={!changed || busy}
            onPress={() => {
              save().catch(() => undefined)
            }}
          />
          {notice !== '' && (
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              {notice}
            </Text>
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
