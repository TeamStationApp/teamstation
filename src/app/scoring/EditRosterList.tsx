import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Switch,
  Text,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import { AddPersonGlyph } from '../components/AddPersonGlyph'
import { ButtonIcon } from '../components/ButtonIcon'
import { Reveal, useLeaving } from '../components/Reveal'
import { CrossFade, Swapped } from '../components/Swapped'
import { lstrings } from '../locales/strings'
import type { Theme } from '../theme/ThemeContext'
import { EasedMessage } from './EasedMessage'
import { LineupQrGlyph } from './LineupQrGlyph'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { ScoringPlayerCard } from './ScoringPlayerCard'
import type { EditRosterRow, LineupQrOffer } from './scoringRosterEdit'
import {
  editRosterLabel,
  JERSEY_BADGE_SIZE,
  rosterDetails
} from './scoringRosterEdit'
import { ScoringButton, ScoringError } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import { SettledList } from './SettledList'
import { ShimmerText } from './ShimmerText'
import { useSettledCards } from './useSettledCards'

/** The gap between the messages above the list, and to the list under them. */
const GAP = 8
/** Longer than a row takes to fade in. */
const RESTORED_MS = 250
const rowKey = (row: EditRosterRow): string => row.key

/** What the list's own cards and its players' are drawn with. */
function rowStyles(theme: Theme): {
  text: TextStyle
  title: TextStyle
  badge: Theme['scoringSurface']['badges']['green']
  badgeStyle: ViewStyle
} {
  const text = {
    color: theme.scoringSurface.text,
    fontFamily: theme.regularTextFont,
    fontSize: 14
  }
  const badge = theme.scoringSurface.badges.green
  const badgeStyle: ViewStyle = {
    width: JERSEY_BADGE_SIZE,
    height: JERSEY_BADGE_SIZE,
    flexShrink: 0,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: badge.border,
    backgroundColor: badge.background,
    alignItems: 'center',
    justifyContent: 'center'
  }
  const title = { ...text, fontFamily: theme.semiBoldTextFont }
  return { text, title, badge, badgeStyle }
}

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
  const { text, title, badge, badgeStyle } = rowStyles(theme)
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
  // As last given, for a card to call without being drawn again for them.
  const actions = useRef<RowActions>({})
  actions.current = { onEdit, onEditLocal, onRosteredChange }
  const initialOffset = useRef({ x: 0, y: initialScrollOffset ?? 0 })
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const restorePending = useRef(true)
  // Whether the list as last drawn could not put its position back yet. Not
  // `restorePending`, which on the phones waits for a layout that may not come.
  const waiting = useRef(true)
  // Whether what is drawn now may lose the position. A browser drops it with
  // `display: none`. On the phones it stands on the return: iOS takes the
  // hidden views away and makes the scroll view again at the offset in its own
  // state, and Android leaves it as it was, only not visible. Neither tells of
  // the return by a layout, as the list's own frame is the same.
  const losing =
    Platform.OS === 'web'
      ? !visible || loading === true
      : visible && loading === true
  const restoreScroll = useCallback(() => {
    if (!visible || loading === true || !restorePending.current) return
    if (rows.length === 0 && initialOffset.current.y !== 0) return
    scroll.current?.scrollTo({ ...initialOffset.current, animated: false })
    restorePending.current = false
  }, [visible, loading, rows.length])
  useLayoutEffect(() => {
    if (losing) restorePending.current = true
    else if (Platform.OS === 'web') restoreScroll()
    if (!visible || loading === true) waiting.current = true
    else if (rows.length > 0 || initialOffset.current.y === 0)
      waiting.current = false
  }, [losing, visible, loading, rows.length, restoreScroll])
  // The rows a read brings while a scroll position waits to be put back stand
  // at their full height as they fade in, so it is put back in their commit.
  // Rows that change while another tab is on show stand there when this one
  // comes, which only fades in.
  const { entries, gone } = useLeaving(rows, rowKey, !visible)
  // Asked only as the rows change, so that it ends however often the list is
  // drawn while its position waits, as behind another tab.
  const [seen, setSeen] = useState(rows)
  const [restoring, setRestoring] = useState<readonly EditRosterRow[]>()
  if (rows !== seen) {
    setSeen(rows)
    if (
      waiting.current &&
      initialOffset.current.y !== 0 &&
      entries.some(entry => entry.fresh)
    )
      setRestoring(rows)
  }
  useEffect(() => {
    if (restoring == null) return
    const timer = setTimeout(() => {
      setRestoring(undefined)
    }, RESTORED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [restoring])
  return (
    <View style={{ flex: 1, minHeight: 0, gap: GAP }}>
      <Reveal shown={loading === true} gapAfter={GAP}>
        <ActivityIndicator
          accessibilityLabel="Loading team roster"
          color={theme.scoringSurface.accent}
        />
      </Reveal>
      <Reveal
        shown={
          loading !== true &&
          onEdit == null &&
          rows.some(row => row.userId != null)
        }
        gapAfter={GAP}
      >
        <Text style={text}>{lstrings.scoring_roster_edit_unavailable}</Text>
      </Reveal>
      <EasedMessage
        message={error}
        gapAfter={GAP}
        draw={words => (
          <View style={{ gap: GAP }}>
            <ScoringError message={words} />
            {onRetry != null && (
              <ScoringButton label="Retry loading roster" onPress={onRetry} />
            )}
          </View>
        )}
      />
      <ScrollView
        ref={scroll}
        contentOffset={initialOffset.current}
        onLayout={restoreScroll}
        onContentSizeChange={restoreScroll}
        scrollEventThrottle={100}
        onScroll={event => {
          if (losing || restorePending.current) return
          initialOffset.current = { x: 0, y: event.nativeEvent.contentOffset.y }
          onScrollOffset?.(event.nativeEvent.contentOffset.y)
        }}
        testID="Edit roster players"
        style={{ flex: 1 }}
        // The cards stand a rem apart, as the Lineup tab's do, and a rem from
        // the window's sides, which is the screen's own padding.
        contentContainerStyle={{ gap: ROSTER_CARD_GAP, paddingVertical: 8 }}
        keyboardShouldPersistTaps="handled"
      >
        {onShareLineup != null && (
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
        <Reveal
          shown={rows.length === 0 && loading !== true}
          gapAfter={ROSTER_CARD_GAP}
        >
          <Text style={text}>{lstrings.scoring_roster_empty}</Text>
        </Reveal>
        <SettledList>
          {entries.map(({ key, item: row, shown, fresh }) => (
            <Reveal
              key={key}
              shown={shown}
              appear={fresh}
              still={restoring != null}
              gapAfter={ROSTER_CARD_GAP}
              onGone={() => {
                gone(key)
              }}
            >
              <SettledRow>
                <RosterRowCard
                  row={row}
                  rostered={
                    row.userId == null || onRosteredChange == null
                      ? undefined
                      : !unrostered.includes(row.id)
                  }
                  rosterBusy={rosterBusy}
                  disabled={
                    row.userId == null ? onEditLocal == null : onEdit == null
                  }
                  actions={actions}
                />
              </SettledRow>
            </Reveal>
          ))}
        </SettledList>
        {onCreatePlayer != null && (
          <>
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
          </>
        )}
      </ScrollView>
    </View>
  )
}

/** A row that eases to a new place in jersey order. */
function SettledRow(props: { children: React.ReactNode }): React.ReactElement {
  const { measured, style } = useSettledCards()
  return (
    <Animated.View ref={measured} style={style}>
      {props.children}
    </Animated.View>
  )
}

interface RowActions {
  onEdit?: (userId: string, name: string) => void
  onEditLocal?: (id: number) => void
  onRosteredChange?: (userId: string, rostered: boolean) => void
}

/**
 * A row's card, drawn again only when what it shows changes. The list is drawn
 * again as it scrolls, and each of a card's fades measures itself when drawn.
 */
const RosterRowCard = memo(function RosterRowCard({
  row,
  rostered,
  rosterBusy,
  disabled,
  actions
}: {
  row: EditRosterRow
  /** Whether he is in this game; without it the card has no switch. */
  rostered?: boolean
  rosterBusy: boolean
  disabled: boolean
  actions: React.RefObject<RowActions>
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const { text, title, badge, badgeStyle } = rowStyles(theme)
  return (
    <ScoringPlayerCard
      label={editRosterLabel(row)}
      trailing={
        rostered == null ? undefined : (
          <Switch
            accessibilityLabel="Rostered for this game"
            testID={`Rostered ${row.userId}`}
            value={rostered}
            disabled={rosterBusy}
            onValueChange={value => {
              actions.current.onRosteredChange?.(row.userId!, value)
            }}
          />
        )
      }
      disabled={disabled}
      onPress={() => {
        if (row.userId != null)
          actions.current.onEdit?.(row.userId, row.navigationTitle)
        else actions.current.onEditLocal?.(row.id)
      }}
    >
      <View testID={`Jersey badge ${row.key}`} style={badgeStyle}>
        {/* As wide as the badge, for the old number to leave
            from where it stood. */}
        <View style={{ alignSelf: 'stretch' }}>
          <CrossFade swapKey={row.jersey} style={{ alignItems: 'center' }}>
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
          </CrossFade>
        </View>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Swapped swapKey={row.name}>
          <Text style={title}>{row.name}</Text>
        </Swapped>
        <Swapped swapKey={rosterDetails(row)}>
          <Text
            style={{
              ...text,
              color: theme.scoringSurface.secondaryText
            }}
          >
            {rosterDetails(row)}
          </Text>
        </Swapped>
        {row.userId == null && (
          <Text
            style={{
              ...text,
              color: theme.scoringSurface.mutedText
            }}
          >
            Game-only player
          </Text>
        )}
      </View>
    </ScoringPlayerCard>
  )
})
