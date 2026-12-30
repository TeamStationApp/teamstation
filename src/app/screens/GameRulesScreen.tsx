import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  BETWEEN_DIVISIONS,
  type BetweenDivisions,
  type StoredGameRules
} from '../../common/gameRules/stored'
import {
  isSoftball,
  RULE_SETS,
  type RuleLevel,
  type SoftballRules
} from '../../common/gameRules/types'
import { Button, ListCard, Screen, SectionHeader } from '../components'
import { CancelAction } from '../components/CancelAction'
import { InPlaceFade } from '../components/InPlaceFade'
import { RadioRows } from '../components/RadioRows'
import { Reveal } from '../components/Reveal'
import { SettingRuleMeta } from '../components/settings/SettingRuleMeta'
import { SettingSegmentRow } from '../components/settings/SettingSegmentRow'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  controlValue,
  GAME_RULE_ROWS,
  type GameRuleRow,
  optionsFor,
  RULE_SET_NAMES,
  settingOf
} from './gameRuleRows'
import {
  type LevelRules,
  resolvedDraft,
  sameStored,
  sourceBadge,
  storedDraft,
  withoutRule,
  withRule
} from './gameRulesDraft'

const BETWEEN_LABELS: Record<BetweenDivisions, string> = {
  own: lstrings.game_rules_between_own,
  home: lstrings.game_rules_between_home,
  lower: lstrings.game_rules_between_lower,
  higher: lstrings.game_rules_between_higher,
  choose: lstrings.game_rules_between_choose
}

const PAGE_GAP_REM = 1.25

/**
 * A league's, division's or unattached team's Game Rules, from its settings:
 * the rule set and, for softball, its six settings, each saying where its
 * value comes from, with Reset where this level sets it. A softball league
 * also says whose home run limit a game between two of its divisions takes.
 * Save stores what the level sets itself, and the page stays.
 */
export function GameRulesScreen({
  client,
  level,
  id,
  onNotice,
  onCancel
}: {
  client: TeamStationClient
  level: RuleLevel
  id: string
  /** Says the rules were saved, over the page. */
  onNotice?: (message: string) => void
  onCancel: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const handoff = useTitleHandoff(lstrings.game_rules_title)
  /** What the level stores; null once read where it has no rules to set. */
  const [saved, setSaved] = useState<LevelRules | null>()
  const [draft, setDraft] = useState<StoredGameRules>({})
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  /** Bumped by Retry, to read again. */
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setLoadError('')
    client.group({ kind: level, id }).then(
      ({ canManage, gameRules, leagueGameRules }) => {
        if (!live) return
        const own = gameRules ?? null
        setSaved(
          canManage && gameRules !== undefined
            ? { own, league: leagueGameRules ?? null }
            : null
        )
        setDraft(own ?? {})
      },
      (caught: unknown) => {
        if (live)
          setLoadError(
            caught instanceof Error
              ? caught.message
              : lstrings.game_rules_cannot_load
          )
      }
    )
    return () => {
      live = false
    }
  }, [client, level, id, attempt])

  const changed = saved != null && !sameStored(draft, saved.own)
  const save = async (): Promise<void> => {
    if (saved == null || saving) return
    setSaving(true)
    setSaveError('')
    const own = storedDraft(draft)
    try {
      await client.updateGroup({ kind: level, id }, { gameRules: own })
      // Edits made meanwhile stay in the draft, still to be saved.
      setSaved({ ...saved, own })
      onNotice?.(lstrings.game_rules_saved)
    } catch (caught) {
      setSaveError(
        caught instanceof Error
          ? caught.message
          : lstrings.game_rules_cannot_save
      )
    } finally {
      setSaving(false)
    }
  }

  const done = (
    <Button
      label={lstrings.game_rules_done}
      kind="secondary"
      disabled={saving}
      onPress={onCancel}
    />
  )
  const page = (rules: LevelRules): React.ReactElement => (
    <View style={styles.page}>
      <RulesEditor
        level={level}
        league={rules.league}
        draft={draft}
        onChange={setDraft}
      />
      <View>
        <Reveal eases shown={saveError !== ''}>
          <Text accessibilityRole="alert" style={styles.error}>
            {saveError}
          </Text>
        </Reveal>
        <Button
          label={lstrings.game_rules_save}
          busy={saving}
          disabled={!changed}
          onPress={() => {
            save().catch(() => undefined)
          }}
        />
      </View>
      <InPlaceFade id={changed ? 'cancel' : 'done'}>
        {changed ? <CancelAction onPress={onCancel} disabled={saving} /> : done}
      </InPlaceFade>
    </View>
  )
  const state =
    loadError !== ''
      ? 'failed'
      : saved === undefined
        ? 'loading'
        : saved === null
          ? 'none'
          : 'page'
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false} style={styles.heading}>
          <Text style={styles.title} accessibilityRole="header">
            {lstrings.game_rules_title}
          </Text>
          <Text style={styles.hint}>{lstrings.game_rules_subtitle}</Text>
        </View>
        <InPlaceFade id={state}>
          {state === 'page' && saved != null ? (
            page(saved)
          ) : (
            <View style={styles.page}>
              {state === 'failed' ? (
                <>
                  <Text accessibilityRole="alert" style={styles.error}>
                    {loadError}
                  </Text>
                  <Button
                    label={lstrings.game_rules_retry}
                    onPress={() => {
                      setAttempt(count => count + 1)
                    }}
                  />
                </>
              ) : (
                <Text style={styles.hint}>
                  {state === 'loading'
                    ? lstrings.game_rules_loading
                    : lstrings.game_rules_not_available}
                </Text>
              )}
              {done}
            </View>
          )}
        </InPlaceFade>
      </View>
    </Screen>
  )
}

/** The rule set, and what comes with a softball one. */
function RulesEditor({
  level,
  league,
  draft,
  onChange
}: {
  level: RuleLevel
  league: StoredGameRules | null
  draft: StoredGameRules
  onChange: React.Dispatch<React.SetStateAction<StoredGameRules>>
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { rules, source } = resolvedDraft(level, { own: draft, league })
  const set = (key: keyof StoredGameRules, value: unknown): void => {
    onChange(current => withRule(current, key, value))
  }
  /** Reset for a rule this level sets itself. */
  const resetOf = (key: keyof StoredGameRules): (() => void) | undefined =>
    Object.hasOwn(draft, key)
      ? () => {
          onChange(current => withoutRule(current, key))
        }
      : undefined
  return (
    <View>
      <View style={styles.section}>
        <SectionHeader title={lstrings.game_rules_rule_set} />
        <RadioRows
          label={lstrings.game_rules_rule_set}
          choices={RULE_SETS.map(key => ({ key, label: RULE_SET_NAMES[key] }))}
          value={rules.set}
          onChoose={key => {
            set('set', key)
          }}
        />
        <SettingRuleMeta
          badge={sourceBadge(source.set, level)}
          resetLabel={lstrings.game_rules_rule_set}
          onReset={resetOf('set')}
        />
      </View>
      <Reveal
        eases
        shown={isSoftball(rules)}
        style={[styles.page, styles.after]}
      >
        {isSoftball(rules) && (
          <>
            <View style={styles.section}>
              <SectionHeader title={lstrings.game_rules_settings} />
              <ListCard>
                {GAME_RULE_ROWS.map(row => (
                  <View key={row.key} testID={`game-rule-${row.key}`}>
                    <SettingControl
                      row={row}
                      rules={rules}
                      onSet={value => {
                        set(row.key, value)
                      }}
                    />
                    <SettingRuleMeta
                      badge={sourceBadge(source[row.key] ?? null, level)}
                      explanation={row.explanation}
                      resetLabel={row.label}
                      onReset={resetOf(row.key)}
                    />
                  </View>
                ))}
              </ListCard>
            </View>
            {level === 'league' && (
              <View style={styles.section}>
                <SectionHeader
                  title={lstrings.game_rules_between_title}
                  titleLines={2}
                />
                <RadioRows
                  label={lstrings.game_rules_between_title}
                  choices={BETWEEN_DIVISIONS.map(key => ({
                    key,
                    label: BETWEEN_LABELS[key]
                  }))}
                  value={draft.betweenDivisions ?? 'own'}
                  onChoose={key => {
                    set('betweenDivisions', key)
                  }}
                />
              </View>
            )}
          </>
        )}
      </Reveal>
    </View>
  )
}

/** One setting's name and control. */
function SettingControl({
  row,
  rules,
  onSet
}: {
  row: GameRuleRow
  rules: SoftballRules
  onSet: (value: string | number | null) => void
}): React.ReactElement {
  const options = optionsFor(row, rules)
  const value = controlValue(rules, row.key)
  const choose = (next: string | number): void => {
    onSet(settingOf(next))
  }
  return row.control === 'stepper' ? (
    <SettingStepperRow
      label={row.label}
      steps={options.map(({ id }) => id)}
      value={value}
      format={step =>
        options.find(({ id }) => id === step)?.label ?? String(step)
      }
      onChange={choose}
    />
  ) : (
    <SettingSegmentRow
      label={row.label}
      options={options}
      selected={value}
      onSelect={choose}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(PAGE_GAP_REM) },
  /** The settings' room under the rule set, which comes and goes with them. */
  after: { paddingTop: theme.rem(PAGE_GAP_REM) },
  heading: { gap: theme.rem(0.25) },
  section: { gap: theme.rem(0.75) },
  title: {
    color: theme.primaryTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5)
  },
  hint: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  },
  error: {
    color: theme.dangerColor,
    fontFamily: theme.regularTextFont,
    paddingBottom: theme.rem(0.75)
  }
}))
