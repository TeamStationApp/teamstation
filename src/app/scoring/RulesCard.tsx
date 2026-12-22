import React, { useRef, useState } from 'react'
import { ScrollView, Text, useWindowDimensions, View } from 'react-native'
import { initialWindowMetrics } from 'react-native-safe-area-context'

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
import { FadeOnChange } from '../components/FadeOnChange'
import { FadeView } from '../components/FadeView'
import { Reveal } from '../components/Reveal'
import { SectionHeader } from '../components/SectionHeader'
import type { StringKey } from '../locales/en_US'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import {
  NOTICE_CARD_GAP,
  NoticeCardAction,
  NoticeCardActions
} from './NoticeCardActions'
import { RULE_GROUPS, ruleLabel, ruleValue } from './ruleLabels'
import { ScoringRadioRow } from './ScoringRadioRow'
import {
  ScoringError,
  ScoringSheet,
  ScoringSheetPresence
} from './ScoringSheet'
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
  // limits it gave: the home team's where one limit holds for both. Limits
  // that differ are each team's own, which the summary above already names
  // side by side, so this line leaves them out.
  const homeRuns: GameChoices['homeRuns'] | undefined =
    rules.choices.homeRuns ??
    (rules.pending.includes('homeRuns') || limits.home !== limits.away
      ? undefined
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
    rulesSummary(rules.rules, rules.homeRunLimit),
    sprintf(
      lstrings.scoring_rules_card_rules,
      PRESETS[rules.presetId].label,
      teamOf(teams.home, rules.divisions.home),
      teamOf(teams.away, rules.divisions.away)
    ),
    ...(pair == null ? [] : [pair])
  ]
}

/** The room the card leaves below it, above the phone's home indicator. */
const BELOW_CARD = 12 + (initialWindowMetrics?.insets.bottom ?? 0)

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
 * stands. It never runs past the bottom of the screen: at a large text size
 * its lines scroll inside it, and its actions, below them, wrap to rows of
 * their own and stay in view.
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
  /**
   * Where the card starts: below ☰ (`toastTopBelow`), which a phone's status
   * bar moves down; the web's 62 by default.
   */
  top?: number
}): React.ReactElement {
  const theme = useTheme()
  const { height } = useWindowDimensions()
  const [open, setOpen] = useState<'all' | 'game' | null>(null)
  // The lines' scroller, its height and its content's: lines cut off flash
  // the scroll indicator once as the card comes up, so it shows there is more.
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const sizes = useRef({ box: 0, content: 0, flashed: false })
  const flashIfCut = (): void => {
    const now = sizes.current
    if (now.flashed || now.box <= 0 || now.content <= now.box + 1) return
    now.flashed = true
    scroller.current?.flashScrollIndicators()
  }
  // Drawn while up, and while it fades out after.
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  const [first, second, pair] = rulesCardLines(rules, teams)
  const line = (words: string): React.ReactElement => (
    // A line the rules change cross-fades where it stands.
    <FadeOnChange value={words}>
      <Text
        style={{
          fontFamily: theme.regularTextFont,
          color: theme.scoringInstructionText,
          fontSize: 14
        }}
      >
        {words}
      </Text>
    </FadeOnChange>
  )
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
            sizes.current = { box: 0, content: 0, flashed: false }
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
              gap: NOTICE_CARD_GAP,
              // The window less the card's top and the room below it; none
              // while the window's height is not known yet.
              maxHeight:
                height > 0 ? Math.max(0, height - top - BELOW_CARD) : undefined
            }}
          >
            {/* A line that re-wraps eases the card to its new height, and
                the pair's line grows in or out with its gap: the card never
                takes a new height in one frame. Past the card's height the
                lines scroll; the actions stay below them. */}
            <ScrollView
              ref={scroller}
              testID="rulesCardLines"
              style={{ flexGrow: 0, flexShrink: 1 }}
              contentContainerStyle={{ gap: NOTICE_CARD_GAP }}
              showsVerticalScrollIndicator
              persistentScrollbar
              onLayout={event => {
                sizes.current.box = event.nativeEvent.layout.height
                flashIfCut()
              }}
              onContentSizeChange={(_width, contentHeight) => {
                sizes.current.content = contentHeight
                flashIfCut()
              }}
            >
              <Reveal resizes>
                <FadeOnChange value={first}>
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
                </FadeOnChange>
              </Reveal>
              <Reveal resizes>{line(second)}</Reveal>
              <Reveal resizes shown={pair != null} gapBefore={NOTICE_CARD_GAP}>
                {pair == null ? null : line(pair)}
              </Reveal>
            </ScrollView>
            <NoticeCardActions testID="rulesCardActions">
              <NoticeCardAction
                label={lstrings.scoring_rules_dismiss}
                onPress={onDismiss}
              />
              <NoticeCardAction
                label={lstrings.scoring_rules_all}
                onPress={() => {
                  setOpen('all')
                }}
              />
              {editable && (
                <NoticeCardAction
                  filled
                  label={lstrings.scoring_rules_game}
                  onPress={() => {
                    setOpen('game')
                  }}
                />
              )}
            </NoticeCardActions>
          </View>
        </FadeView>
      )}
      {/* Each sheet leaves the way it came, drawn as it last was. */}
      <ScoringSheetPresence open={shown && open === 'all'}>
        {() => (
          <AllRulesSheet
            rules={rules}
            onClose={() => {
              setOpen(null)
            }}
          />
        )}
      </ScoringSheetPresence>
      <ScoringSheetPresence open={shown && open === 'game' && editable}>
        {() => (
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
      </ScoringSheetPresence>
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
            {/* The app's section label, set apart from the rows under it. */}
            <View accessibilityRole="header">
              <SectionHeader title={lstrings[group.title]} uppercase={false} />
            </View>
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
