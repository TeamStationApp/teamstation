import React, { useRef, useState } from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { rulesOf } from '../../common/scoring/gameRules'
import { positionsFor } from '../../common/scoring/state'
import { useHoldVisible } from '../components/Modal'
import { Reveal } from '../components/Reveal'
import { CrossFade } from '../components/Swapped'
import { useEased, usePressedFill } from '../components/useEased'
import { lstrings } from '../locales/strings'
import { CardGrid } from './CardGrid'
import { defensiveRosterLabel, defensiveRosterName } from './currentSetup'
import { EasedMessage } from './EasedMessage'
import type { PlayerDraft } from './playerDraft'
import { PlayerEntrySheet } from './PlayerEntrySheet'
import { byJersey } from './rosterOrder'
import { ScoringPlayerCard, scoringPlayerCardStyle } from './ScoringPlayerCard'
import { ScoringButton, ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { Position, ScoringSessionState, Side } from './scoringTypes'
import { SettledItem, SettledList } from './SettledList'
import { HeldSheet } from './useHeldSheet'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

export const DEFENSIVE_POSITION_NAMES: Record<Position, string> = {
  P: 'pitcher',
  C: 'catcher',
  '1B': 'first base',
  '2B': 'second base',
  SS: 'shortstop',
  '3B': 'third base',
  LF: 'left field',
  CF: 'center field',
  RF: 'right field',
  SF: 'short fielder'
}

export function DefensiveRosterSheet({
  session,
  side,
  position,
  onClose,
  onChoose,
  onAddPlayer,
  onAddPlaceholders,
  onCancelCreate,
  onRefresh,
  selfPitch,
  busy = false,
  problem
}: {
  session: ScoringSessionState
  side: Side
  position: Position
  onClose: () => void
  onChoose: (id: number) => void
  onAddPlayer: (draft: PlayerDraft) => Promise<void>
  onAddPlaceholders: (count: number) => Promise<void>
  onCancelCreate?: () => void
  onRefresh: () => void
  /**
   * The team may pitch to itself, for the position being assigned: whether
   * it does now, and the choice of it.
   */
  selfPitch?: { chosen: boolean; onChoose: () => void }
  busy?: boolean
  problem?: string
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const { height } = useWindowDimensions()
  const [adding, setAdding] = useState(false)
  const shown = useRef(false)
  // On its way out it assigns nobody: the first choice closed it.
  const held = useHoldVisible()
  const refreshing = useEased(busy)
  const dimmed = useAnimatedStyle(() => ({
    opacity: 1 - 0.6 * refreshing.value
  }))
  const team = session.liveData.boxscore.teams[side]
  const names = session.gameData.players
  const fielding = positionsFor(rulesOf(session).rules)
  const fieldPosition = (id: number): Position | undefined =>
    fielding.find(slot => team.defense[slot] === id)
  // Going, the card is drawn as it last was.
  const lastSelfPitch = useRef(selfPitch)
  if (selfPitch != null) lastSelfPitch.current = selfPitch
  const ordered = byJersey(team.players, names)
  const groups = [
    { title: 'Bench', ids: ordered.filter(id => fieldPosition(id) == null) },
    { title: 'Fielders', ids: ordered.filter(id => fieldPosition(id) != null) }
  ]
  return (
    <ScoringSheet
      title={`Assign ${DEFENSIVE_POSITION_NAMES[position]}`}
      height={Math.round((height * 2) / 3)}
      appearance="scoring"
      compact={height < 650}
      textCancel
      scroll={false}
      onShow={() => {
        shown.current = true
      }}
      onBackdropPress={() => {
        if (shown.current) onClose()
      }}
      onClose={onClose}
    >
      <View style={{ flex: 1, gap: 12 }}>
        <EasedMessage
          message={problem}
          gapAfter={12}
          eases
          draw={words => (
            <Text accessibilityRole="alert" style={{ color: surface.danger }}>
              {words}
            </Text>
          )}
        />
        <Reveal eases shown={busy} gapAfter={12}>
          <Text style={{ color: surface.text }}>Refreshing game...</Text>
        </Reveal>
        <ScrollView
          accessibilityLabel="Defensive roster"
          style={{ flex: 1, minHeight: 0 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 18, paddingBottom: 8 }}
        >
          {/* A change of the game under the open sheet eases the cards to their
              places, and the fielders with them as the bench grows. */}
          <SettledList>
            <Reveal eases shown={selfPitch != null} gapAfter={18}>
              <SettledItem testID="Defensive self-pitch">
                <ScoringPlayerCard
                  label={`${lstrings.scoring_self_pitch}. ${lstrings.scoring_self_pitch_detail}`}
                  selected={lastSelfPitch.current?.chosen}
                  disabled={busy}
                  onPress={() => {
                    if (held) selfPitch?.onChoose()
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text
                      style={{
                        color: surface.text,
                        fontFamily: theme.semiBoldTextFont,
                        fontSize: 14
                      }}
                    >
                      {lstrings.scoring_self_pitch}
                    </Text>
                    <Text
                      style={{
                        color: surface.secondaryText,
                        fontFamily: theme.regularTextFont,
                        fontSize: 14
                      }}
                    >
                      {lstrings.scoring_self_pitch_detail}
                    </Text>
                  </View>
                </ScoringPlayerCard>
              </SettledItem>
            </Reveal>
            {groups.map(group => (
              <SettledItem
                key={group.title}
                testID={`Defensive ${group.title}`}
                style={{ gap: 8 }}
              >
                <Text
                  accessibilityRole="header"
                  style={{
                    color: surface.text,
                    fontFamily: theme.boldTextFont,
                    fontSize: 16,
                    textAlign: 'left'
                  }}
                >
                  {group.title}
                </Text>
                <Animated.View style={dimmed}>
                  <CardGrid
                    ids={group.ids}
                    atOnce={false}
                    gap={8}
                    cardWidth="48%"
                  >
                    {id => (
                      <SettledItem style={{ flexGrow: 1 }}>
                        <DefensiveCard
                          id={id}
                          player={names[id]}
                          position={position}
                          slot={fieldPosition(id)}
                          disabled={busy}
                          onPress={() => {
                            if (held) onChoose(id)
                          }}
                        />
                      </SettledItem>
                    )}
                  </CardGrid>
                </Animated.View>
              </SettledItem>
            ))}
          </SettledList>
        </ScrollView>
        <ScoringButton
          label="Create Player"
          color={surface.active}
          shape="pill"
          disabled={busy}
          onPress={() => {
            setAdding(true)
          }}
        />
      </View>
      <HeldSheet>
        {adding && (
          <PlayerEntrySheet
            onClose={() => {
              setAdding(false)
            }}
            onCancel={() => {
              onCancelCreate?.()
              setAdding(false)
              onRefresh()
            }}
            onAdd={async draft => {
              await onAddPlayer(draft)
            }}
            offeredPositions={fielding}
            onAddPlaceholders={onAddPlaceholders}
          />
        )}
      </HeldSheet>
    </ScoringSheet>
  )
}

/** A player who may take the position, with the one they play now. */
function DefensiveCard({
  id,
  player,
  position,
  slot,
  disabled,
  onPress
}: {
  id: number
  player: ScoringSessionState['gameData']['players'][number]
  /** The position being assigned. */
  position: Position
  /** The one they play. */
  slot: Position | undefined
  disabled: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const badge = surface.badges.green
  const { press, fill } = usePressedFill(false, [surface.idle, surface.active])
  const jersey = player.jersey.trim()
  return (
    <AnimatedPressable
      {...press}
      testID={`Defensive player ${id}`}
      accessibilityRole="button"
      disabled={disabled}
      accessibilityLabel={`Assign ${position} ${defensiveRosterLabel(player)}`}
      onPress={onPress}
      // As tall as the other card of its row.
      style={[scoringPlayerCardStyle(theme), { flexGrow: 1 }, fill]}
    >
      {slot != null && (
        <View
          testID={`Defensive position ${id}`}
          style={{
            width: 28,
            minHeight: 28,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: badge.border,
            backgroundColor: badge.background,
            justifyContent: 'center'
          }}
        >
          <CrossFade swapKey={slot}>
            <Text
              style={{
                color: badge.text,
                fontFamily: theme.boldTextFont,
                fontSize: 12,
                textAlign: 'center'
              }}
            >
              {slot}
            </Text>
          </CrossFade>
        </View>
      )}
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          color: surface.text,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 13
        }}
      >
        {defensiveRosterName(player)}
        {jersey === '' ? '' : ` #${jersey}`}
      </Text>
    </AnimatedPressable>
  )
}
