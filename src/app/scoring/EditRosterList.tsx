import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef
} from 'react'
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Switch,
  Text,
  View
} from 'react-native'
import Animated from 'react-native-reanimated'

import { AddPersonGlyph } from '../components/AddPersonGlyph'
import { ButtonIcon } from '../components/ButtonIcon'
import { Expanding } from '../components/Expanding'
import { webStyle } from '../components/glass'
import { useMovedTransition } from '../components/presenceMotion'
import { StateCrossFade } from '../components/StateCrossFade'
import { MOVE_MS, useStateMotion } from '../components/stateMotion'
import { lstrings } from '../locales/strings'
import { LineupQrGlyph } from './LineupQrGlyph'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { ScoringPlayerCard } from './ScoringPlayerCard'
import type { EditRosterRow, LineupQrOffer } from './scoringRosterEdit'
import {
  editRosterLabel,
  JERSEY_BADGE_SIZE,
  rosterHand
} from './scoringRosterEdit'
import { ScoringButton, ScoringError } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import { ShimmerText } from './ShimmerText'

/**
 * The keys of `keys` that fade in as they are drawn: those not in `shown`,
 * the keys drawn when the list was first drawn, or last shown again, and
 * still drawn since. A card drawn with the list stands; one that comes
 * later (a player created or added, the rows after the spinner) fades in, as
 * does one that left and came back. The order of `keys` does not matter.
 */
export function enteringKeys(
  shown: ReadonlySet<string>,
  keys: readonly string[]
): Set<string> {
  return new Set(keys.filter(key => !shown.has(key)))
}

/**
 * The keys that moved from `before` to `after`: those in both orders but
 * outside a longest run they share in order. For one card re-sorted, that
 * card; for two neighbours swapped, one of them. Keys that join or leave are
 * not named: they fade, they do not travel.
 */
export function movedKeys(
  before: readonly string[],
  after: readonly string[]
): string[] {
  const inAfter = new Set(after)
  const inBefore = new Set(before)
  const a = before.filter(key => inAfter.has(key))
  const b = after.filter(key => inBefore.has(key))
  // The longest common subsequence's lengths, from the ends.
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0)
  )
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i][j] =
        a[i] === b[j]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1])
  const kept = new Set<string>()
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      kept.add(a[i])
      i++
      j++
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++
    else j++
  }
  return b.filter(key => !kept.has(key))
}

/** What `useCardLayout` remembers of one render. */
export interface CardRender {
  arrangement: string
  visible: boolean
}

/**
 * Whether the cards' wrappers take a layout transition in this render. Only
 * when the list showed in the last render as well as this one, so a tab
 * return, which shows it again, moves nothing. On the web only when the row
 * keys' arrangement changed too: the web animates a wrapper from its last
 * box, and draws one whose own height changed scaled, and one shown again
 * from a box of nothing.
 */
export function cardLayoutArranged(
  previous: CardRender | undefined,
  now: CardRender,
  web: boolean
): boolean {
  if (previous == null || !previous.visible || !now.visible) return false
  return !web || previous.arrangement !== now.arrangement
}

/** `cardLayoutArranged` for this render, against the last one. */
export function useCardLayout(arrangement: string, visible: boolean): boolean {
  const last = useRef<CardRender | undefined>(undefined)
  const previous = last.current
  useEffect(() => {
    last.current = { arrangement, visible }
  })
  return cardLayoutArranged(
    previous,
    { arrangement, visible },
    Platform.OS === 'web'
  )
}

/**
 * The keys that fade in as they are drawn (`enteringKeys`): the keys drawn
 * are retaken at the first draw and each time the list is shown again, so a
 * card drawn with the sheet or the tab stands, and a card that left is
 * forgotten, so it fades in when it comes back.
 */
function useEnteringKeys(
  keys: readonly string[],
  visible: boolean
): Set<string> {
  const shown = useRef<Set<string> | undefined>(undefined)
  const wasVisible = useRef(visible)
  if (shown.current == null || !visible || !wasVisible.current)
    shown.current = new Set(keys)
  wasVisible.current = visible
  const entering = enteringKeys(shown.current, keys)
  const now = new Set(keys)
  for (const key of shown.current) if (!now.has(key)) shown.current.delete(key)
  return entering
}

/**
 * The keys whose cards travel past others in this render's re-sort, raised
 * over the cards they pass for `MOVE_MS`, as a dropped card is raised.
 */
function useRaisedKeys(keys: readonly string[]): ReadonlySet<string> {
  const arrangement = keys.join(' ')
  const held = useRef<{
    arrangement: string
    keys: readonly string[]
    raised: ReadonlySet<string>
  }>(undefined)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  if (held.current == null)
    held.current = { arrangement, keys, raised: new Set() }
  else if (held.current.arrangement !== arrangement)
    held.current = {
      arrangement,
      keys,
      raised: new Set(movedKeys(held.current.keys, keys))
    }
  const { raised } = held.current
  useEffect(() => {
    if (raised.size === 0) return
    const timer = setTimeout(() => {
      if (held.current?.raised !== raised) return
      held.current = { ...held.current, raised: new Set() }
      redraw()
    }, MOVE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [raised])
  return raised
}

/** The keys of the rows that are not players. */
const SHARE_KEY = 'share'
const EMPTY_KEY = 'empty'
const CREATE_KEY = 'create'
const EXISTING_KEY = 'existing'

/** A raised card: over its neighbours, on Android by elevation too. */
const RAISED =
  Platform.OS === 'android' ? { zIndex: 1, elevation: 1 } : { zIndex: 1 }

/**
 * A card that fades in, on the web, until its fade starts. Reanimated starts
 * a web entering fade in the next animation frame and hides the view only in
 * its first render; a render before that frame (the list renders again as
 * the cards below it are laid out) would draw it whole for a frame. Held
 * through those renders, the style never changes, so React leaves the
 * visibility the fade sets as it starts.
 */
const UNSEEN =
  Platform.OS === 'web' ? webStyle({ visibility: 'hidden' }) : undefined

export function EditRosterList({
  rows,
  loading,
  error,
  onRetry,
  onEdit,
  onEditLocal,
  unrostered = [],
  rosterBusy = false,
  onRosteredChange,
  visible = true,
  initialScrollOffset,
  onScrollOffset,
  lineupOffer = 'both',
  onShareLineup,
  adding = 'enabled',
  onCreatePlayer,
  onAddExisting
}: {
  rows: readonly EditRosterRow[]
  loading?: boolean
  error?: string
  onRetry?: () => void
  onEdit?: (userId: string, name: string) => void
  onEditLocal?: (id: number) => void
  unrostered?: readonly number[]
  rosterBusy?: boolean
  onRosteredChange?: (userId: string, rostered: boolean) => void
  visible?: boolean
  initialScrollOffset?: number
  onScrollOffset?: (offset: number) => void
  /**
   * Share his own lineup, scan the opponent's, or choose either. The row's
   * words and icon follow it. The row leads the list when `onShareLineup`
   * is given.
   */
  lineupOffer?: LineupQrOffer
  /** Opens the lineup QR for this side. */
  onShareLineup?: () => void
  /** Whether the add rows may be pressed: not while the roster is busy. */
  adding?: 'enabled' | 'disabled'
  /**
   * Opens Create Player. With it, the list ends with Create Player and Add
   * Existing Player, which `onAddExisting` opens.
   */
  onCreatePlayer?: () => void
  onAddExisting?: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const text = {
    color: theme.scoringSurface.text,
    fontFamily: theme.regularTextFont,
    fontSize: 14
  }
  const badge = theme.scoringSurface.badges.green
  const badgeStyle = {
    width: JERSEY_BADGE_SIZE,
    height: JERSEY_BADGE_SIZE,
    flexShrink: 0,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: badge.border,
    backgroundColor: badge.background,
    alignItems: 'center',
    justifyContent: 'center'
  } as const
  const title = { ...text, fontFamily: theme.semiBoldTextFont }
  const lineupLabel =
    lineupOffer === 'share'
      ? lstrings.lineupQr_shareOwn
      : lineupOffer === 'scan'
        ? lstrings.lineupQr_scanOpponent
        : lstrings.lineupQr_shareRow
  const lineupGlyph = lineupOffer === 'scan' ? 'scan' : 'qr'
  const chevron = (
    <ButtonIcon name="chevron_right">
      <Text
        style={{
          ...text,
          fontSize: 22,
          paddingRight: 4,
          color: theme.scoringSurface.chevronActive
        }}
      >
        ›
      </Text>
    </ButtonIcon>
  )
  const initialOffset = useRef({ x: 0, y: initialScrollOffset ?? 0 })
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const restorePending = useRef(true)
  const restoreScroll = useCallback(() => {
    if (!visible || loading === true || !restorePending.current) return
    if (rows.length === 0 && initialOffset.current.y !== 0) return
    scroll.current?.scrollTo({ ...initialOffset.current, animated: false })
    restorePending.current = false
  }, [visible, loading, rows.length])
  useLayoutEffect(() => {
    if (!visible || loading === true) restorePending.current = true
    else if (Platform.OS === 'web') restoreScroll()
  }, [visible, loading, restoreScroll])
  const empty = rows.length === 0 && loading !== true
  const keys = [
    ...(onShareLineup != null ? [SHARE_KEY] : []),
    ...(empty ? [EMPTY_KEY] : []),
    ...rows.map(row => row.key),
    ...(onCreatePlayer != null ? [CREATE_KEY, EXISTING_KEY] : [])
  ]
  const arrangement = keys.join(' ')
  const motion = useStateMotion()
  // Called on every render, so the hooks stay in order as Reduce Motion
  // changes; it answers only under Reduce Motion.
  const moved = useMovedTransition(arrangement)
  const arranged = useCardLayout(arrangement, visible)
  const entering = useEnteringKeys(keys, visible)
  const raised = useRaisedKeys(keys)
  const layout = !arranged
    ? undefined
    : motion.reducedMotion
      ? moved
      : motion.layout
  /** One row of the list, which fades in or out and moves as rows change. */
  const card = (key: string, node: React.ReactNode): React.ReactElement => (
    <Animated.View
      key={key}
      entering={entering.has(key) ? motion.entering : undefined}
      exiting={motion.exiting}
      layout={layout}
      style={[raised.has(key) && RAISED, entering.has(key) && UNSEEN]}
    >
      {node}
    </Animated.View>
  )
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 8 }}>
      <Expanding open={loading === true} gap={8}>
        <ActivityIndicator
          accessibilityLabel="Loading team roster"
          color={theme.scoringSurface.accent}
        />
      </Expanding>
      <Expanding
        open={
          loading !== true &&
          onEdit == null &&
          rows.some(row => row.userId != null)
        }
        gap={8}
      >
        <Text style={text}>{lstrings.scoring_roster_edit_unavailable}</Text>
      </Expanding>
      <Expanding open={error != null} gap={8}>
        <View style={{ gap: 8 }}>
          <ScoringError message={error} />
          {onRetry != null && (
            <ScoringButton label="Retry loading roster" onPress={onRetry} />
          )}
        </View>
      </Expanding>
      <ScrollView
        ref={scroll}
        contentOffset={initialOffset.current}
        onLayout={restoreScroll}
        onContentSizeChange={restoreScroll}
        scrollEventThrottle={100}
        onScroll={event => {
          if (!visible || loading === true || restorePending.current) return
          initialOffset.current = { x: 0, y: event.nativeEvent.contentOffset.y }
          onScrollOffset?.(event.nativeEvent.contentOffset.y)
        }}
        testID="Edit roster players"
        style={{ flex: 1 }}
        // The Lineup and Defense columns' geometry: the cards a rem apart,
        // running from the sheet's own padding on both sides.
        contentContainerStyle={{ gap: ROSTER_CARD_GAP, paddingVertical: 8 }}
        keyboardShouldPersistTaps="handled"
      >
        {onShareLineup != null &&
          card(
            SHARE_KEY,
            <ScoringPlayerCard label={lineupLabel} onPress={onShareLineup}>
              <View testID="Share lineup badge" style={badgeStyle}>
                {/* The QR squares fill the middle two thirds of the box, so one
                    as wide as the badge's inside leaves 9pt around them. The
                    scan brackets use that same box. */}
                <ButtonIcon>
                  <LineupQrGlyph
                    kind={lineupGlyph}
                    color={badge.text}
                    size={JERSEY_BADGE_SIZE - 2}
                  />
                </ButtonIcon>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <ShimmerText
                  testID="Share lineup title"
                  text={lineupLabel}
                  active={visible}
                  color={theme.scoringSurface.text}
                  highlight={badge.text}
                  style={{
                    ...text,
                    fontFamily: theme.boldTextFont,
                    fontWeight: '700'
                  }}
                />
              </View>
              {chevron}
            </ScoringPlayerCard>
          )}
        {empty &&
          card(
            EMPTY_KEY,
            <Text style={text}>{lstrings.scoring_roster_empty}</Text>
          )}
        {rows.map(row =>
          card(
            row.key,
            // What a card says changes in place: a new number or hand fades
            // in over the old as the card slides to its new place, never
            // swapped in one frame (the switch's state is not part of it).
            // A new name draws the card afresh with no fading copy, so a name
            // made private is never drawn again, not even fading out.
            <StateCrossFade key={row.name} id={editRosterLabel(row)}>
              <ScoringPlayerCard
                label={editRosterLabel(row)}
                trailing={
                  row.userId == null || onRosteredChange == null ? undefined : (
                    <Switch
                      accessibilityLabel="Rostered for this game"
                      testID={`Rostered ${row.userId}`}
                      value={!unrostered.includes(row.id)}
                      disabled={rosterBusy}
                      onValueChange={value => {
                        onRosteredChange(row.userId!, value)
                      }}
                    />
                  )
                }
                disabled={
                  row.userId == null ? onEditLocal == null : onEdit == null
                }
                onPress={() => {
                  if (row.userId != null)
                    onEdit?.(row.userId, row.navigationTitle)
                  else onEditLocal?.(row.id)
                }}
              >
                <View testID={`Jersey badge ${row.key}`} style={badgeStyle}>
                  <Text
                    style={{
                      ...text,
                      fontSize: 21,
                      color: badge.text,
                      fontFamily: theme.semiBoldTextFont
                    }}
                  >
                    {row.jersey === '' ? '—' : `#${row.jersey}`}
                  </Text>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <Text style={title}>{row.name}</Text>
                  <Text
                    style={{
                      ...text,
                      color: theme.scoringSurface.secondaryText
                    }}
                  >
                    {[
                      `B:${rosterHand(row.bats)}`,
                      `T:${rosterHand(row.throws)}`,
                      ...row.positions
                    ].join(' · ')}
                  </Text>
                  {row.userId == null && (
                    <Text
                      style={{ ...text, color: theme.scoringSurface.mutedText }}
                    >
                      Game-only player
                    </Text>
                  )}
                </View>
              </ScoringPlayerCard>
            </StateCrossFade>
          )
        )}
        {onCreatePlayer != null &&
          card(
            CREATE_KEY,
            <ScoringPlayerCard
              label="Create Player"
              disabled={adding === 'disabled'}
              onPress={onCreatePlayer}
            >
              <View testID="Create Player badge" style={badgeStyle}>
                {/* The badge is translucent; the ring and plus take the
                    card's own colour so they read against the head. */}
                <ButtonIcon>
                  <AddPersonGlyph
                    color={badge.text}
                    background={theme.scoringSurface.idle}
                    size={JERSEY_BADGE_SIZE - 14}
                  />
                </ButtonIcon>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={title}>Create Player</Text>
              </View>
              {chevron}
            </ScoringPlayerCard>
          )}
        {onCreatePlayer != null &&
          card(
            EXISTING_KEY,
            <ScoringPlayerCard
              label="Add Existing Player"
              disabled={adding === 'disabled' || onAddExisting == null}
              onPress={() => {
                onAddExisting?.()
              }}
            >
              <View testID="Add Existing Player badge" style={badgeStyle}>
                <ButtonIcon name="search" size={1.75} color={badge.text} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={title}>Add Existing Player</Text>
              </View>
              {chevron}
            </ScoringPlayerCard>
          )}
      </ScrollView>
    </View>
  )
}
