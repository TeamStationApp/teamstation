import React, { useContext, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, type TextStyle, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { GameState } from '../../common/scoring/state'
import { FadeLayers, Fades } from '../components/FadeLayers'
import { Reveal, useLeaving } from '../components/Reveal'
import { CrossFade } from '../components/Swapped'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTheme } from '../theme/ThemeContext'
import { BatIcon } from './BatIcon'
import { CardGrid, useSameIds } from './CardGrid'
import {
  DEFENSE_CONTROL_ROW,
  DefensiveField,
  FIELD_HEIGHT
} from './DefensiveField'
import { rosterSlotMs } from './RosterCardSlot'
import { RosterDrag, RosterGrip, RosterScrollArea } from './RosterDrag'
import {
  RosterContext,
  RosterDragGroup,
  RosterGoingContext,
  RosterLiftedContext,
  useListMoves
} from './RosterDragContext'
import { ROSTER_CARD_GAP, ROSTER_COLUMN_GAP } from './rosterLayout'
import { RosterName } from './RosterName'
import { byJersey } from './rosterOrder'
import { RosterRemoveButton } from './RosterRemoveButton'
import { scoringPlayerCardStyle } from './ScoringPlayerCard'
import type { Position } from './scoringTypes'
import { SettledList } from './SettledList'
import { MOVE } from './useSettledCards'

type Names = GameState['gameData']['players']
type Team = GameState['liveData']['boxscore']['teams']['home']

/**
 * The complete field takes priority when a wrapping error leaves less list room.
 * The field's least is its 60-point viewport plus the row Help and Clear take
 * above a field that short. On the scoring screen the sheet's content ends
 * above the notice band, whether or not a notice shows, so
 * in a short window the roster's scroll area is what gives way: shorter by
 * the band, it ends above Cancel and Save Rosters instead of running under
 * them.
 */
export function defenseRosterMinimum(
  areaHeight: number,
  dense: boolean
): number {
  const preferred = dense ? 64 : 88
  return areaHeight <= 0
    ? preferred
    : Math.min(
        preferred,
        Math.max(0, areaHeight - 60 - DEFENSE_CONTROL_ROW - (dense ? 2 : 8))
      )
}

/**
 * A column's cards by player: one that comes grows in, and one that goes
 * shrinks, closing its gap, takes no taps and is no drop target. A drop
 * (`atOnce`) lands in the space the drag held open, and grows nothing.
 */
export function LeavingCards({
  ids,
  atOnce,
  gap,
  children
}: {
  ids: readonly number[]
  atOnce: boolean
  /** The column's own gap, which each card takes away with it. */
  gap: number
  /** Draws a player on the list: one who has left stays as he was drawn. */
  children: (id: number) => React.ReactNode
}): React.ReactElement {
  const { entries, gone } = useLeaving(useSameIds(ids), String, atOnce)
  useListMoves(ids.join(), MOVE.duration, atOnce)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }) => (
        <RosterGoingContext.Provider key={key} value={!shown}>
          <Reveal
            shown={shown}
            appear={fresh}
            gapAfter={gap}
            // The gap as a view, not as padding: a card lifted by a drag closes
            // its gap with its slot, which padding would not give, and its
            // place would close to two gaps, not one.
            style={{ paddingBottom: 0 }}
            onGone={() => {
              gone(key)
            }}
          >
            {shown ? <SpacedCard gap={gap}>{children(item)}</SpacedCard> : null}
          </Reveal>
        </RosterGoingContext.Provider>
      ))}
    </>
  )
}

/**
 * A card over its column's gap, which closes and opens with the slot of the
 * card (`RosterCardSlot`): at once only where a dropped card took a new place.
 * A list with no drag, as the pick of the next batter, only holds the gap.
 */
function SpacedCard({
  gap,
  children
}: {
  gap: number
  children: React.ReactNode
}): React.ReactElement {
  const engine = useContext(RosterContext)
  const reduced = useMotionPreference()
  const [lifted, setLifted] = useState(false)
  const wasLifted = useRef(false)
  const height = useSharedValue(gap)
  useLayoutEffect(() => {
    const to = lifted ? 0 : gap
    const moves =
      wasLifted.current !== lifted && (lifted || engine?.restores === true)
    wasLifted.current = lifted
    height.value = moves
      ? withTiming(to, {
          duration: rosterSlotMs(reduced),
          reduceMotion: ReduceMotion.Never
        })
      : to
  }, [height, engine, gap, lifted, reduced])
  const room = useAnimatedStyle(() => ({ height: height.value }))
  return (
    <>
      <RosterLiftedContext.Provider value={setLifted}>
        {children}
      </RosterLiftedContext.Provider>
      <Animated.View style={room} />
    </>
  )
}

/** What the two lists change, on the team shown. */
export interface RosterMoves {
  /** Into slot `index`, or before the `boundary` between two, on a drop. */
  place: (
    id: number,
    index: number,
    how?: { boundary?: boolean; dropped?: boolean }
  ) => void
  /** Dropped on slot `index` once the order is locked. */
  replace: (id: number, index: number) => void
  remove: (id: number, dropped?: boolean) => void
  clearLineup: () => void
  field: (id: number, position: Position) => void
  unfield: (position: Position) => void
  clearDefense: () => void
}

/**
 * The Lineup tab, the roster beside the batting order, or the Defense tab,
 * the field over the roster in two columns. Any change but a drop eases the
 * cards to their places.
 */
export function RosterLists({
  defense,
  team,
  names,
  fieldName,
  locked,
  dense,
  compact,
  roomToCome,
  atOnce,
  moves,
  positions,
  onHelp
}: {
  /** The Defense tab, rather than the Lineup tab. */
  defense: boolean
  team: Team
  names: Names
  /** A fielder's name as his square draws it. */
  fieldName: (id: number) => string
  /** From the first pitch a drop replaces a batter, and nobody is taken off. */
  locked: boolean
  dense: boolean
  compact: boolean
  /** `DefensiveField`'s own. */
  roomToCome?: () => number | undefined
  /** The team as it stands came of a drop. */
  atOnce: boolean
  moves: RosterMoves
  /** The game's positions, which the field draws. */
  positions: readonly Position[]
  onHelp: () => void
}): React.ReactElement {
  const theme = useTheme()
  // The area's height as it last changed what the list is given: it eases
  // past many more, and each one kept would draw every card again.
  const [areaHeight, setAreaHeight] = useState(0)
  const stands = (height: number): void => {
    setAreaHeight(held =>
      !defense ||
      [false, true].every(
        each =>
          defenseRosterMinimum(held, each) ===
          defenseRosterMinimum(height, each)
      )
        ? held
        : height
    )
  }
  const area = useRef<React.ComponentRef<typeof View>>(null)
  const areaNow = (): number =>
    (area.current as unknown as HTMLElement | null)?.getBoundingClientRect?.()
      .height ?? 0
  // Before the first frame, so a short window's list is not seen to shrink.
  const first = useRef(stands)
  useLayoutEffect(() => {
    const height = areaNow()
    if (height > 0) first.current(height)
  }, [])
  // Side by side, the Roster and Lineup columns are a rem apart.
  const gap = defense ? (dense ? 2 : 8) : ROSTER_COLUMN_GAP
  const leastRoster = defense ? defenseRosterMinimum(areaHeight, dense) : 0
  // Of the room still to come, the field's own: in a short window the list
  // under it takes the rest, up to its preferred height. In a tall one the
  // list has more than its least, and gives that up before the field does.
  const fieldRoomToCome = (): number | undefined => {
    const toCome = roomToCome == null ? 0 : roomToCome()
    const height = areaNow()
    if (toCome == null || height <= 0) return toCome
    const spare = Math.max(0, height - gap - FIELD_HEIGHT - leastRoster)
    return (
      toCome +
      spare +
      leastRoster -
      defenseRosterMinimum(height + toCome, dense)
    )
  }
  const text = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: 14
  }
  const assigned = defense ? Object.values(team.defense) : team.battingOrder
  const bench = byJersey(team.players, names).filter(
    id => !assigned.includes(id)
  )
  const benchCard = (id: number): React.ReactElement => (
    <RosterDrag
      playerId={id}
      label={
        defense ? names[id].fullName : `Add ${names[id].fullName} to Lineup`
      }
      onTap={
        defense
          ? undefined
          : () => {
              moves.place(id, team.battingOrder.length)
            }
      }
    >
      <View style={scoringPlayerCardStyle(theme)}>
        <RosterGrip label={`Drag ${names[id].fullName}`} color={text.color} />
        <RosterName player={names[id]} style={text} />
      </View>
    </RosterDrag>
  )
  return (
    <RosterDragGroup>
      <View
        ref={area}
        testID="Roster lists"
        onLayout={event => {
          stands(event.nativeEvent.layout.height)
        }}
        style={{
          flex: 1,
          minHeight: 0,
          flexDirection: defense ? 'column' : 'row',
          gap
        }}
      >
        {defense && (
          <DefensiveField
            defense={team.defense}
            positions={positions}
            compact={compact}
            roomToCome={fieldRoomToCome}
            display={fieldName}
            // Short on the card, in full to a screen reader.
            spoken={id =>
              `${names[id].jersey === '' ? '' : `#${names[id].jersey} `}${names[id].fullName}`
            }
            atOnce={atOnce}
            onPlace={(id, position) => {
              moves.field(id, position)
            }}
            onClear={position => {
              moves.unfield(position)
            }}
            onHelp={onHelp}
            onClearAll={() => {
              moves.clearDefense()
            }}
          />
        )}
        <View
          style={{
            flex: 1,
            minHeight: leastRoster,
            gap: 6
          }}
        >
          {/* Defense's list needs no title: its Clear is on the field. */}
          {!defense && (
            <Text
              style={{
                ...text,
                fontWeight: '700',
                // Level with the Lineup header beside it.
                lineHeight: dense ? 20 : 28
              }}
            >
              Roster
            </Text>
          )}
          <RosterScrollArea
            name="Roster players"
            // The cards run from the margin, under their header, on
            // Lineup as on Defense.
            inset={0}
          >
            <RosterDrag
              targetId="roster"
              onDropPlayer={
                defense || locked
                  ? undefined
                  : id => {
                      moves.remove(id, true)
                      // One of the bench is only put back.
                      return team.battingOrder.includes(id)
                    }
              }
            >
              {defense ? (
                <CardGrid
                  ids={bench}
                  atOnce={atOnce}
                  testID="Defense roster grid"
                >
                  {benchCard}
                </CardGrid>
              ) : (
                <SettledList atOnce={atOnce}>
                  <View style={{ gap: ROSTER_CARD_GAP }}>
                    <LeavingCards
                      ids={bench}
                      atOnce={atOnce}
                      gap={ROSTER_CARD_GAP}
                    >
                      {benchCard}
                    </LeavingCards>
                  </View>
                </SettledList>
              )}
              <Reveal shown={!defense && !locked}>
                <Text
                  style={{
                    ...text,
                    color: theme.secondaryTextColor,
                    padding: 12
                  }}
                >
                  Drop here to remove
                </Text>
              </Reveal>
            </RosterDrag>
          </RosterScrollArea>
        </View>
        {!defense && (
          <BattingOrder
            team={team}
            names={names}
            locked={locked}
            dense={dense}
            atOnce={atOnce}
            moves={moves}
            text={text}
          />
        )}
      </View>
    </RosterDragGroup>
  )
}

/** The Lineup column: the batters in order, under Clear. */
function BattingOrder({
  team,
  names,
  locked,
  dense,
  atOnce,
  moves,
  text
}: {
  team: Team
  names: Names
  locked: boolean
  dense: boolean
  atOnce: boolean
  moves: RosterMoves
  text: TextStyle & { color: string }
}): React.ReactElement {
  const theme = useTheme()
  const order = team.battingOrder
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 6 }}>
      <View
        testID="Lineup header"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          height: dense ? 20 : 28
        }}
      >
        <Text style={{ ...text, fontWeight: '700', flexShrink: 0 }}>
          Lineup
        </Text>
        <Fades shown={!locked}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear Lineup"
            hitSlop={8}
            onPress={() => {
              moves.clearLineup()
            }}
          >
            <Text
              selectable={false}
              style={{
                ...text,
                fontWeight: '700',
                flexShrink: 0,
                // The sheet's red, as the Plan and Defense tabs' Clear.
                color: theme.scoringSurface.danger
              }}
            >
              Clear
            </Text>
          </Pressable>
        </Fades>
      </View>
      {/* The cards end at the margin, under Clear and Save Rosters. */}
      <RosterScrollArea name="Batting lineup" inset={0}>
        <SettledList atOnce={atOnce}>
          <LeavingCards ids={order} atOnce={atOnce} gap={ROSTER_CARD_GAP}>
            {id => {
              const index = order.indexOf(id)
              const trailing = !locked
                ? 'remove'
                : index === team.battingIndex
                  ? 'bats'
                  : null
              return (
                <RosterDrag
                  playerId={id}
                  label={`Reorder ${names[id].fullName}`}
                  targetId={`lineup-${index}`}
                  insertion={locked ? undefined : 'row'}
                  onDropPlayer={(player, edge) => {
                    if (locked) {
                      moves.replace(player, index)
                      // Dropped on his own slot, he goes back to it.
                      return order[index] !== player
                    }
                    moves.place(player, index + (edge === 'after' ? 1 : 0), {
                      boundary: true,
                      dropped: true
                    })
                    return true
                  }}
                  onReorder={delta => {
                    moves.place(id, index + delta)
                  }}
                >
                  <View style={scoringPlayerCardStyle(theme)}>
                    <RosterGrip
                      label={`Drag ${names[id].fullName}`}
                      color={text.color}
                    />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      {/* A place in the order gives way to the next. */}
                      <CrossFade
                        swapKey={String(index)}
                        style={{ flexDirection: 'row' }}
                      >
                        <RosterName
                          player={names[id]}
                          prefix={`${index + 1}.`}
                          style={text}
                        />
                      </CrossFade>
                    </View>
                    <FadeLayers
                      layerKey={trailing}
                      style={{ width: 32, height: 32 }}
                    >
                      {trailing === 'remove' ? (
                        <RosterRemoveButton
                          label={`Remove ${names[id].fullName}`}
                          onPress={() => {
                            moves.remove(id)
                          }}
                        />
                      ) : (
                        <BatIcon
                          label={`${names[id].fullName} bats`}
                          color={theme.primaryTextColor}
                        />
                      )}
                    </FadeLayers>
                  </View>
                </RosterDrag>
              )
            }}
          </LeavingCards>
          <RosterDrag
            targetId="lineup-end"
            insertion="end"
            onDropPlayer={id => {
              moves.place(id, order.length, { boundary: true, dropped: true })
            }}
          >
            <Text
              style={{ ...text, color: theme.secondaryTextColor, padding: 18 }}
            >
              Drop at end of lineup
            </Text>
          </RosterDrag>
        </SettledList>
      </RosterScrollArea>
    </View>
  )
}
