import React, { useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GameRulesForGame } from '../../common/gameRules/forGame'
import {
  PRESET_IDS,
  type PresetId,
  PRESETS
} from '../../common/gameRules/presets'
import type {
  GameChoices,
  StoredGameRules
} from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import { CrossFade } from '../components/CrossFade'
import { FadeView } from '../components/FadeView'
import type { StringKey } from '../locales/en_US'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { RULE_GROUPS, ruleLabel, ruleValue } from './ruleLabels'
import { ScoringRadioRow } from './ScoringRadioRow'
import { ScoringError, ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

/** A team as the card names it: "Hawks (C)", or the name alone with no division. */
const teamOf = (name: string, division: { class: string } | null): string =>
  division == null
    ? name
    : sprintf(lstrings.scoring_rules_card_team, name, division.class)

const PAIR_HOME_RUNS: Record<
  NonNullable<GameChoices['homeRuns']>,
  StringKey
> = {
  own: 'scoring_rules_pair_hr_own',
  home: 'scoring_rules_pair_hr_home',
  lower: 'scoring_rules_pair_hr_lower',
  higher: 'scoring_rules_pair_hr_higher'
}

/**
 * What a cross-division game's pair decided, as the card's third line says
 * it: "HR limit: home team's · Run limit 5 · Exhibition". Nothing for a game
 * inside one division.
 */
export function pairLine(rules: GameRulesForGame): string | undefined {
  const { home, away } = rules.divisions
  if (home == null || away == null || home.id === away.id) return undefined
  const parts: string[] = []
  const limits = rules.homeRunLimit
  // An answered choice names its rule; a pair's fixed rule shows only in the
  // limits it gave: each team's own where they differ, the home team's where
  // one limit holds for both.
  const homeRuns: GameChoices['homeRuns'] | undefined =
    rules.choices.homeRuns ??
    (rules.pending.includes('homeRuns')
      ? undefined
      : limits.home !== limits.away
        ? 'own'
        : limits.home != null
          ? 'home'
          : undefined)
  if (homeRuns != null) parts.push(lstrings[PAIR_HOME_RUNS[homeRuns]])
  if (rules.runsPerHalfInning != null)
    parts.push(
      sprintf(
        lstrings.scoring_rules_pair_run_limit,
        rules.runsPerHalfInning.runs
      )
    )
  if (rules.exhibition) parts.push(lstrings.scoring_rules_pair_exhibition)
  return parts.length === 0 ? undefined : parts.join(' · ')
}

/** The card's lines: the summary, whose rules and teams, and the pair's. */
export function rulesCardLines(
  rules: GameRulesForGame,
  teams: { home: string; away: string }
): string[] {
  const pair = pairLine(rules)
  return [
    rulesSummary(rules.rules),
    sprintf(
      lstrings.scoring_rules_card_rules,
      PRESETS[rules.presetId].label,
      teamOf(teams.home, rules.divisions.home),
      teamOf(teams.away, rules.divisions.away)
    ),
    ...(pair == null ? [] : [pair])
  ]
}

const problemOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * The card dropped from the top of the scoring screen when a game is not
 * played under Baseball's rules: what its rules change, whose rules they are
 * and, for a game between divisions, what their pair decided. Dismiss puts
 * it away; All rules lists every switch; Game rules, offered before the
 * first pitch to whoever may set the game's own rules, picks its preset.
 * It fades in and out where it stands, never changing its size or place,
 * taking no touch as it goes; a line the rules change cross-fades where it
 * stands.
 */
export function RulesCard({
  shown = true,
  rules,
  teams,
  editable,
  own,
  client,
  gameId,
  onDismiss,
  onAnswered,
  top = 62
}: {
  /** Whether it is up: turned off, it goes, and is drawn again when on. */
  shown?: boolean
  rules: GameRulesForGame
  teams: { home: string; away: string }
  /** Game rules is offered: the caller may set them, and nothing is pitched. */
  editable: boolean
  /** The game's own stored rules, whose overrides a new preset keeps. */
  own: StoredGameRules | null
  client: Pick<TeamStationClient, 'setGameRules'>
  gameId: string
  onDismiss: () => void
  onAnswered: (answer: GameRulesAnswer) => void
  top?: number
}): React.ReactElement {
  const theme = useTheme()
  const [open, setOpen] = useState<'all' | 'game' | null>(null)
  // Drawn while up, and while it fades out after.
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  const textButton = (
    label: string,
    onPress: () => void
  ): React.ReactElement => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
    >
      <Text
        style={{
          color: theme.scoringInstructionText,
          fontFamily: theme.semiBoldTextFont
        }}
      >
        {label}
      </Text>
    </Pressable>
  )
  const [first, ...rest] = rulesCardLines(rules, teams)
  return (
    <View
      // The card takes every touch on it while it is up, and none as it goes
      // (drawn then as it last was).
      pointerEvents={shown ? 'box-none' : 'none'}
      style={{ position: 'absolute', top, left: 12, right: 12, zIndex: 99 }}
    >
      {drawn && (
        <FadeView
          shown={shown}
          from={0}
          onHidden={() => {
            setDrawn(false)
          }}
        >
          <View
            testID="rulesCard"
            style={{
              borderRadius: theme.rem(theme.radiusRem),
              borderWidth: 2,
              borderColor: theme.scoringInstructionBorder,
              backgroundColor: theme.scoringInstructionBackground,
              padding: 12,
              gap: 6
            }}
          >
            <CrossFade value={first}>
              <Text
                accessibilityLiveRegion="polite"
                style={{
                  fontFamily: theme.semiBoldTextFont,
                  color: theme.scoringInstructionText,
                  fontSize: 16
                }}
              >
                {first}
              </Text>
            </CrossFade>
            {rest.map((line, index) => (
              // By its place, so a line the rules change cross-fades.
              <CrossFade key={index} value={line}>
                <Text
                  style={{
                    fontFamily: theme.regularTextFont,
                    color: theme.scoringInstructionText,
                    fontSize: 14
                  }}
                >
                  {line}
                </Text>
              </CrossFade>
            ))}
            <View
              testID="rulesCardActions"
              style={{
                flexDirection: 'row',
                justifyContent: 'flex-end',
                alignItems: 'center',
                gap: 12
              }}
            >
              {textButton(lstrings.scoring_rules_dismiss, onDismiss)}
              {textButton(lstrings.scoring_rules_all, () => {
                setOpen('all')
              })}
              {editable && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={lstrings.scoring_rules_game}
                  onPress={() => {
                    setOpen('game')
                  }}
                  style={{
                    minHeight: 44,
                    paddingHorizontal: 16,
                    borderRadius: theme.rem(theme.radiusRem),
                    backgroundColor: theme.scoringSafeColor,
                    justifyContent: 'center'
                  }}
                >
                  <Text
                    style={{
                      color: theme.scoringDecisionText,
                      fontFamily: theme.semiBoldTextFont
                    }}
                  >
                    {lstrings.scoring_rules_game}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        </FadeView>
      )}
      {shown && open === 'all' && (
        <AllRulesSheet
          rules={rules}
          onClose={() => {
            setOpen(null)
          }}
        />
      )}
      {shown && open === 'game' && editable && (
        <GameRulesSheet
          presetId={rules.presetId}
          own={own}
          client={client}
          gameId={gameId}
          onClose={() => {
            setOpen(null)
          }}
          onAnswered={answer => {
            setOpen(null)
            onAnswered(answer)
          }}
        />
      )}
    </View>
  )
}

/** Every switch of the game's rules, under its group's header. */
export function AllRulesSheet({
  rules,
  onClose
}: {
  rules: GameRulesForGame
  onClose: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const text = {
    color: theme.scoringSurface.text,
    fontFamily: theme.regularTextFont,
    fontSize: 16
  }
  return (
    <ScoringSheet
      title={lstrings.scoring_rules_all}
      fullScreen
      done
      onClose={onClose}
    >
      <View style={{ gap: 16 }}>
        {RULE_GROUPS.map(group => (
          <View key={group.title} style={{ gap: 4 }}>
            <Text
              accessibilityRole="header"
              style={{
                color: theme.scoringSurface.text,
                fontFamily: theme.boldTextFont,
                fontSize: 16
              }}
            >
              {lstrings[group.title]}
            </Text>
            {group.keys.map(key => {
              const label = ruleLabel(key)
              const value = ruleValue(key, rules.rules)
              return (
                <View
                  key={key}
                  accessible
                  accessibilityLabel={`${label}: ${value}`}
                  testID="ruleRow"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    minHeight: 48
                  }}
                >
                  {/* Label and value share the row: a long value wraps
                      rather than crushing its label. */}
                  <Text style={{ ...text, flex: 1 }}>{label}</Text>
                  <Text style={{ ...text, flex: 1, textAlign: 'right' }}>
                    {value}
                  </Text>
                </View>
              )
            })}
          </View>
        ))}
      </View>
    </ScoringSheet>
  )
}

/**
 * The game's own preset, picked from every preset. A pick posts at once,
 * keeping the overrides the game holds, and closes the sheet; refused, the
 * sheet stays with the server's word pinned below the list.
 */
export function GameRulesSheet({
  presetId,
  own,
  client,
  gameId,
  onClose,
  onAnswered
}: {
  presetId: PresetId
  own: StoredGameRules | null
  client: Pick<TeamStationClient, 'setGameRules'>
  gameId: string
  onClose: () => void
  onAnswered: (answer: GameRulesAnswer) => void
}): React.ReactElement {
  const [posting, setPosting] = useState<PresetId | null>(null)
  const [problem, setProblem] = useState<string>()
  const pick = (preset: PresetId): void => {
    if (posting != null) return
    setPosting(preset)
    setProblem(undefined)
    client
      .setGameRules(gameId, {
        preset,
        ...(own?.overrides == null ? {} : { overrides: own.overrides })
      })
      .then(onAnswered)
      .catch((error: unknown) => {
        setProblem(problemOf(error))
        setPosting(null)
      })
  }
  return (
    <ScoringSheet
      title={lstrings.scoring_rules_game}
      fullScreen
      onClose={onClose}
      footer={problem == null ? undefined : <ScoringError message={problem} />}
    >
      {PRESET_IDS.map(id => (
        <ScoringRadioRow
          key={id}
          label={PRESETS[id].label}
          checked={(posting ?? presetId) === id}
          disabled={posting != null}
          onPress={() => {
            pick(id)
          }}
        />
      ))}
    </ScoringSheet>
  )
}
