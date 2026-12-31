import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PixelRatio, Platform, Pressable, Text, View } from 'react-native'

import { isSelfPitch, SELF_PITCH } from '../../common/scoring/state'
import { FadingOver } from '../components/FadeLayers'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { DefensiveFieldArt } from './DefensiveFieldArt'
import { RosterDrag } from './RosterDrag'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { Position } from './scoringTypes'

/**
 * Position centres as percentages of the top-down field, on six rows (CF;
 * LF RF; SS 2B; 3B 1B; P; C) 16 apart, so no row of the nine ever holds
 * three cards. Softball's short fielder stands in shallow left-centre.
 */
export const DEFENSE_LOCATIONS: Record<Position, readonly [number, number]> = {
  CF: [50, 8],
  LF: [17, 24],
  RF: [83, 24],
  SS: [31, 40],
  '2B': [69, 40],
  '3B': [17, 56],
  '1B': [83, 56],
  P: [50, 73],
  C: [50, 90],
  SF: [34, 16]
}

/**
 * A ten-fielder field's places. Four 30% cards cannot stand in one row, so
 * the outfield takes two rows of two: SF left-centre and CF right-centre on
 * the top row, LF and RF below; the infield, P and C as the nine's. Six rows
 * (SF CF; LF RF; SS 2B; 3B 1B; P; C), none of three.
 */
export const TEN_FIELDER_LOCATIONS: Record<
  Position,
  readonly [number, number]
> = {
  ...DEFENSE_LOCATIONS,
  SF: [33, 8],
  CF: [67, 8]
}

/** Where a field of these positions draws its cards: the ten's places when SF fields. */
export function fieldLocations(
  positions: readonly Position[]
): Record<Position, readonly [number, number]> {
  return positions.includes('SF') ? TEN_FIELDER_LOCATIONS : DEFENSE_LOCATIONS
}

/** How far above its centre a card's top sits, in percent of the field. */
export const CARD_TOP_OFFSET = 7
/** The field's height, where its room leaves it that. */
export const FIELD_HEIGHT = 330
/** Longer than the time between two heights told while its room eases. */
const SETTLED_MS = 100
/** A height as `onLayout` tells it: whole in a browser, on a phone in its pixels. */
const asTold = (height: number): number =>
  Platform.OS === 'web'
    ? Math.round(height)
    : PixelRatio.roundToNearestPixel(height)
/** A card is this share of the field's height, at most `MAX_CARD_HEIGHT`. */
const CARD_HEIGHT_RATIO = 0.14
const MAX_CARD_HEIGHT = 46
/** Field names are 25% larger than the scoring sheet's 11- and 10-point text. */
export const FIELD_NAME_SCALE = 1.25
const TWO_LINE_FONT = 11 * FIELD_NAME_SCALE
const SINGLE_LINE_FONT = 10 * FIELD_NAME_SCALE
const CARD_PADDING = 2
const CARD_BORDER = 1
const lineHeightOf = (fontSize: number): number => Math.round(fontSize * 1.2)
/** Two lines, their padding and the border. */
const TWO_LINE_CARD =
  2 * lineHeightOf(TWO_LINE_FONT) + 2 * CARD_PADDING + 2 * CARD_BORDER
/** One line, its padding and the border. */
const SINGLE_LINE_CARD =
  lineHeightOf(SINGLE_LINE_FONT) + 2 * CARD_PADDING + 2 * CARD_BORDER

export interface FieldCardMetrics {
  cardHeight: number
  /** "P · Name" on one line, rather than the position above the name. */
  singleLine: boolean
  /** Too short for a name: the position alone, with no vertical padding. */
  positionOnly: boolean
  fontSize: number
  lineHeight: number
  /** What the card's text, padding and border need, never above `cardHeight`. */
  contentHeight: number
}

/** A position card's size and text for a field viewport of this height. */
export function fieldCardMetrics(
  viewportHeight: number,
  compact: boolean
): FieldCardMetrics {
  const cardHeight =
    viewportHeight > 0
      ? Math.min(MAX_CARD_HEIGHT, viewportHeight * CARD_HEIGHT_RATIO)
      : MAX_CARD_HEIGHT
  if (cardHeight < SINGLE_LINE_CARD) {
    const lineHeight = Math.max(5, cardHeight - 2 * CARD_BORDER)
    return {
      cardHeight,
      singleLine: true,
      positionOnly: true,
      fontSize: lineHeight,
      lineHeight,
      contentHeight: lineHeight + 2 * CARD_BORDER
    }
  }
  if (compact || cardHeight < TWO_LINE_CARD)
    return {
      cardHeight,
      singleLine: true,
      positionOnly: false,
      fontSize: SINGLE_LINE_FONT,
      lineHeight: lineHeightOf(SINGLE_LINE_FONT),
      contentHeight: SINGLE_LINE_CARD
    }
  return {
    cardHeight,
    singleLine: false,
    positionOnly: false,
    fontSize: TWO_LINE_FONT,
    lineHeight: lineHeightOf(TWO_LINE_FONT),
    contentHeight: TWO_LINE_CARD
  }
}

/**
 * The cards whose vertical extents overlap, grouped top to bottom and each
 * group left to right, for a card `cardHeightPercent` of the field tall, one
 * card per position of `positions`.
 */
export function fieldRows(
  locations: Record<Position, readonly [number, number]>,
  cardHeightPercent: number,
  positions: readonly Position[]
): Position[][] {
  const cards = positions
    .map(position => {
      const [x, y] = locations[position]
      const top = y - CARD_TOP_OFFSET
      return { position, x, top, bottom: top + cardHeightPercent }
    })
    .sort((a, b) => (a.top === b.top ? a.x - b.x : a.top - b.top))
  const rows: Array<{ bottom: number; positions: Position[] }> = []
  for (const card of cards) {
    const row = rows[rows.length - 1]
    if (row != null && card.top < row.bottom) {
      row.positions.push(card.position)
      row.bottom = Math.max(row.bottom, card.bottom)
    } else rows.push({ bottom: card.bottom, positions: [card.position] })
  }
  return rows.map(row => row.positions)
}

/** Help's and Clear's height, and their inset from the field's corners. */
export const DEFENSE_CONTROL_HEIGHT = 22
export const DEFENSE_CONTROL_INSET = 4
/** The row Help and Clear take above a field too short for its corners. */
export const DEFENSE_CONTROL_ROW = 24
/**
 * The shortest field whose top corners hold Help and Clear: LF's and RF's
 * tops sit 17% down, 27 points here, clear of a 22-point control inset by 4.
 */
export const DEFENSE_CORNERS_MINIMUM = 160
/**
 * Where Help and Clear go: the field's top corners, over the outfield beside
 * CF, or a row of their own above a shorter field. A ten-fielder field's top
 * row (SF and CF) runs across the corners at every size, so there they
 * always take the row.
 */
export function defenseControlsPlacement(
  viewportHeight: number,
  positions: readonly Position[]
): 'corners' | 'row' {
  if (fieldLocations(positions) === TEN_FIELDER_LOCATIONS) return 'row'
  return viewportHeight >= DEFENSE_CORNERS_MINIMUM ? 'corners' : 'row'
}

/**
 * Every position remains visible while only the roster scrolls. An assigned
 * card drags with no hold, so its player moves to an empty position or swaps
 * with the fielder at an occupied one; a tap clears it. A team pitching to
 * itself reads "Team" at P, and nobody is there to drag.
 */
export function DefensiveField({
  defense,
  positions,
  compact = false,
  roomToCome,
  display,
  spoken = display,
  atOnce = false,
  onPlace,
  onClear,
  onHelp,
  onClearAll
}: {
  defense: Partial<Record<Position, number | null>>
  /** The game's positions, one card each. */
  positions: readonly Position[]
  compact?: boolean
  /**
   * How much taller its room is still easing to be: its cards and controls
   * are laid out for that height at once, and do not change on the way.
   * None for a field on its way out, which keeps the layout it had.
   */
  roomToCome?: () => number | undefined
  display: (id: number) => string
  /**
   * What a screen reader says for a fielder; the drawn name by default. A
   * short drawn name can be said in full.
   */
  spoken?: (id: number) => string
  /** This change of the defense is a drop's, which settles at once. */
  atOnce?: boolean
  onPlace: (id: number, position: Position) => void
  onClear: (position: Position) => void
  /** Help, at the field's top left, which opens the tab's help. */
  onHelp?: () => void
  /** Clear, at the field's top right, which empties every position. */
  onClearAll?: () => void
}): React.ReactElement {
  const { scoringSurface: surface } = useScoringSheetTheme()
  const [viewportHeight, setViewportHeight] = useState(0)
  const viewport = useRef<React.ComponentRef<typeof View>>(null)
  const laidOut = useRef(false)
  const held = useRef(0)
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined)
  const heightNow = (): number =>
    (
      viewport.current as unknown as HTMLElement | null
    )?.getBoundingClientRect?.().height ?? 0
  // Hidden, as in a kept tab, it has no height, and stays as it was. A height
  // is told rounded and the room to come is not, so while room is to come, a
  // sum within a point of the height held keeps it. Once none is, or its height
  // has stood for a while (`settled`), it takes the height it has. That is read
  // with the room to come: a busy phone can tell a height after both changed.
  const fitTo = (height: number, settled = false): void => {
    clearTimeout(settling.current)
    if (height <= 0) return
    const toCome = roomToCome == null ? 0 : roomToCome()
    if (toCome == null) return
    const next = Math.min(FIELD_HEIGHT, asTold(height + toCome))
    if (toCome !== 0 && !settled) {
      settling.current = setTimeout(() => {
        const now = heightNow()
        latestFit.current(now, asTold(now) === asTold(height))
      }, SETTLED_MS)
      if (Math.abs(next - held.current) <= 1) return
    }
    held.current = next
    setViewportHeight(next)
  }
  const latestFit = useRef(fitTo)
  latestFit.current = fitTo
  useEffect(
    () => () => {
      clearTimeout(settling.current)
    },
    []
  )
  // `onLayout` can come a frame after the field is drawn, and its cards would
  // be seen to change size as its tab fades in. Until it does, the height is
  // read in the commit itself, on the web and the phones alike.
  useLayoutEffect(() => {
    if (laidOut.current) return
    fitTo(heightNow())
  })
  const { cardHeight, singleLine, positionOnly, fontSize, lineHeight } =
    fieldCardMetrics(viewportHeight, compact)
  // Unmeasured, the nine's field is taken to be tall enough for its corners.
  const corners =
    defenseControlsPlacement(
      viewportHeight === 0 ? DEFENSE_CORNERS_MINIMUM : viewportHeight,
      positions
    ) === 'corners'
  const locations = fieldLocations(positions)
  const controls = (
    <>
      {onHelp != null && (
        <FieldControl
          label={lstrings.roster_help}
          accessibilityLabel={lstrings.roster_defense_help_label}
          side="left"
          corner={corners}
          onPress={onHelp}
        />
      )}
      {onClearAll != null && (
        <FieldControl
          label={lstrings.roster_clear}
          accessibilityLabel={lstrings.roster_clear_defense}
          side="right"
          corner={corners}
          onPress={onClearAll}
        />
      )}
    </>
  )
  return (
    <>
      {!corners && (
        <View
          testID="Defense controls row"
          style={{
            height: DEFENSE_CONTROL_ROW,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          {controls}
        </View>
      )}
      <View
        ref={viewport}
        testID="Defensive field viewport"
        style={{
          flexBasis: FIELD_HEIGHT,
          flexGrow: 0,
          flexShrink: 1,
          minHeight: 60
        }}
        onLayout={event => {
          const { height } = event.nativeEvent.layout
          if (height > 0) laidOut.current = true
          fitTo(height)
        }}
      >
        <View
          testID="Defensive field"
          style={{
            flex: 1,
            minHeight: 0,
            backgroundColor: surface.canvas,
            borderRadius: 8
          }}
        >
          <DefensiveFieldArt />
          {positions.map(position => {
            const id = defense[position]
            const [x, y] = locations[position]
            const assigned = id != null
            const named = (of: (id: number) => string): string =>
              !assigned
                ? 'Unassigned'
                : isSelfPitch(id)
                  ? SELF_PITCH.fullName
                  : of(id)
            const name = named(display)
            const said = named(spoken)
            const textColor = assigned
              ? surface.activeText
              : surface.badges.red.text
            const card = (
              <View
                testID={`Defense ${position} card`}
                style={{
                  height: cardHeight,
                  paddingHorizontal: singleLine ? 1 : 3,
                  paddingVertical: positionOnly ? 0 : CARD_PADDING,
                  borderWidth: CARD_BORDER,
                  borderStyle: assigned ? 'solid' : 'dashed',
                  borderColor: assigned
                    ? surface.accent
                    : surface.badges.red.border,
                  borderRadius: 5,
                  backgroundColor: assigned
                    ? surface.active
                    : surface.badges.red.background,
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                {positionOnly ? (
                  <Text
                    numberOfLines={1}
                    accessibilityLabel={`${position} · ${said}`}
                    style={{
                      color: textColor,
                      fontSize,
                      lineHeight,
                      fontWeight: '700',
                      width: '100%',
                      textAlign: 'center'
                    }}
                  >
                    {position}
                  </Text>
                ) : singleLine ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: textColor,
                      fontSize,
                      lineHeight,
                      width: '100%',
                      textAlign: 'center'
                    }}
                  >
                    {`${position} · ${name}`}
                  </Text>
                ) : (
                  <>
                    <Text
                      style={{
                        color: textColor,
                        fontSize,
                        lineHeight,
                        fontWeight: '700'
                      }}
                    >
                      {position}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: textColor,
                        fontSize,
                        lineHeight,
                        width: '100%',
                        textAlign: 'center'
                      }}
                    >
                      {name}
                    </Text>
                  </>
                )}
              </View>
            )
            return (
              <View
                key={position}
                style={{
                  position: 'absolute',
                  width: '30%',
                  left: `${x - 15}%`,
                  top: `${y - CARD_TOP_OFFSET}%`
                }}
              >
                <RosterDrag
                  targetId={`defense-${position}`}
                  playerId={assigned && !isSelfPitch(id) ? id : undefined}
                  immediate
                  fixed
                  value={assigned ? said : undefined}
                  label={assigned ? `Clear ${position}` : `Assign ${position}`}
                  onTap={
                    assigned
                      ? () => {
                          onClear(position)
                        }
                      : undefined
                  }
                  onDropPlayer={player => {
                    onPlace(player, position)
                    // Put down on his own position, he goes back to it.
                    return defense[position] !== player
                  }}
                >
                  {card}
                </RosterDrag>
                {/* Another player here, or none, or his name or jersey
                    corrected: the old card fades out over the new one. */}
                <FadingOver layerKey={`${id ?? ''}:${name}`} atOnce={atOnce}>
                  {card}
                </FadingOver>
              </View>
            )
          })}
          {corners && controls}
        </View>
      </View>
    </>
  )
}

/**
 * Help (blue) or Clear (red), as words: at one of the field's top corners,
 * over the outfield, or at one end of the row above a short field.
 */
function FieldControl({
  label,
  accessibilityLabel,
  side,
  corner,
  onPress
}: {
  label: string
  accessibilityLabel: string
  side: 'left' | 'right'
  corner: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  const surface = theme.scoringSurface
  return (
    <Pressable
      testID={`${accessibilityLabel} control`}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      onPress={onPress}
      style={{
        height: DEFENSE_CONTROL_HEIGHT,
        paddingHorizontal: 4,
        justifyContent: 'center',
        ...(corner
          ? {
              position: 'absolute',
              top: DEFENSE_CONTROL_INSET,
              [side]: DEFENSE_CONTROL_INSET
            }
          : {})
      }}
    >
      <Text
        selectable={false}
        style={{
          fontFamily: theme.regularTextFont,
          fontSize: 14,
          fontWeight: '700',
          // The sheet's link blue and red, as the Plan tab's Help and Clear.
          color: side === 'left' ? surface.link : surface.danger
        }}
      >
        {label}
      </Text>
    </Pressable>
  )
}
