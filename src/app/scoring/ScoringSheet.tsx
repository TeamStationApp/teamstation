import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView as WebSafeAreaView,
  ScrollView,
  StatusBar,
  type StyleProp,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import {
  GestureDetector,
  GestureHandlerRootView,
  type PanGestureConfig,
  usePanGesture
} from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import {
  initialWindowMetrics,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  SafeAreaView
} from 'react-native-safe-area-context'
import { scheduleOnRN } from 'react-native-worklets'

import { Expanding } from '../components/Expanding'
import { Modal } from '../components/Modal'
import { DISMISS_MS, useModalMayOpen } from '../components/modalPresence'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  easeOutCubic,
  MOVE_MS,
  REDUCED_MS,
  useHeld,
  useLastDefined,
  useStateMotion
} from '../components/stateMotion'
import { ScopedThemeProvider, useTheme } from '../theme/ThemeContext'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import { useScoringSheetTheme } from './scoringSheetTheme'

/**
 * A sheet's outermost view, which makes room for a phone's keyboard. A
 * browser does that itself; there it is a plain view, whose ref is the page's
 * own node and so can be made `inert`.
 */
const SheetBody = (
  Platform.OS === 'web' ? View : KeyboardAvoidingView
) as typeof KeyboardAvoidingView

export function ScoringButton({
  label,
  text,
  secondaryLabel,
  onPress,
  disabled = false,
  color,
  row = false,
  decision = false,
  menuText = false,
  shape,
  submenu = false,
  hint
}: {
  label: string
  /** Read after the label: why a disabled button is disabled, say. */
  hint?: string
  text?: string
  secondaryLabel?: string
  onPress: () => void
  disabled?: boolean
  color?: string
  row?: boolean
  decision?: boolean
  menuText?: boolean
  shape?: 'pill' | 'circle'
  submenu?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const pill = shape != null || theme.scoringSheet === true
  const [active, setActive] = useState(false)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      disabled={disabled}
      onHoverIn={() => {
        setActive(true)
      }}
      onHoverOut={() => {
        setActive(false)
      }}
      onFocus={() => {
        setActive(true)
      }}
      onBlur={() => {
        setActive(false)
      }}
      onPressIn={() => {
        setActive(true)
      }}
      onPressOut={() => {
        setActive(false)
      }}
      style={({ pressed }) => ({
        shadowColor: row ? undefined : theme.buttonShadowColor,
        shadowOpacity: row ? 0 : 1,
        shadowRadius: row ? 0 : pressed ? 4 : 8,
        shadowOffset: { width: 0, height: pressed ? 1 : 3 },
        elevation: row ? 0 : pressed ? 1 : 3,
        minHeight: decision ? 66 : 44,
        padding: 10,
        paddingHorizontal: pill && shape !== 'circle' && !row ? 22 : 10,
        justifyContent: 'center',
        borderRadius: pill
          ? theme.radiusPill
          : row
            ? 0
            : theme.rem(theme.radiusRem),
        width: shape === 'circle' ? 44 : undefined,
        borderBottomWidth: row ? 1 : 0,
        borderBottomColor: theme.defaultBorderColor,
        backgroundColor:
          color ??
          (row
            ? (pressed || active) && !disabled
              ? theme.scoringMenuActiveBackground
              : theme.backgroundColor
            : theme.primaryButtonColor),
        opacity: disabled ? 0.4 : 1
      })}
      onPress={onPress}
    >
      <Text
        selectable={false}
        style={{
          fontFamily: theme.semiBoldTextFont,
          fontSize: decision ? 21 : menuText ? 16.8 : undefined,
          fontWeight: decision || menuText ? '700' : undefined,
          color:
            color != null
              ? theme.scoringDecisionText
              : row
                ? active && !disabled
                  ? theme.scoringMenuActiveText
                  : theme.primaryTextColor
                : theme.buttonTextColor,
          textAlign: row ? 'left' : 'center'
        }}
      >
        {submenu ? '‹  ' : ''}
        {text ?? label}
      </Text>
      {secondaryLabel != null && (
        <Text
          selectable={false}
          style={{
            textAlign: 'center',
            fontFamily: theme.semiBoldTextFont,
            fontSize: 10.5,
            lineHeight: 14,
            color: theme.scoringDecisionText
          }}
        >
          {secondaryLabel}
        </Text>
      )}
    </Pressable>
  )
}
export const ScoringSheetHeight = createContext<number | undefined>(undefined)

/** How far, or how fast, a sheet must be pulled down to close. */
const SWIPE_CLOSE_PX = 120
const SWIPE_CLOSE_SPEED = 0.8
/** Whether a pull that ended here closes the sheet. */
export function swipeCloses(dy: number, vy: number): boolean {
  'worklet'
  return dy > SWIPE_CLOSE_PX || (dy > 20 && vy > SWIPE_CLOSE_SPEED)
}
// eslint-disable-next-line @typescript-eslint/no-deprecated -- Web implementation uses CSS env() and avoids measuring a sliding portal. Native uses safe-area-context.
const SheetArea = Platform.OS === 'web' ? WebSafeAreaView : SafeAreaView

/**
 * How long a sheet that has closed is kept drawn: until its slide has ended,
 * which on iOS starts only once a sheet closed with it, over it, has gone.
 */
const leaveMs = (): number =>
  Platform.OS === 'ios' ? DISMISS_MS * 2 : DISMISS_MS

/**
 * Keeps a sheet drawn while it slides out: `children` draws the sheet for
 * `of`, told whether it is open, and goes on being asked for the last value
 * once `of` is cleared, until the slide has ended on any platform. Each
 * opening is a new sheet, so its fields start fresh.
 */
export function KeptWhileLeaving<T>({
  of,
  children
}: {
  /** What the sheet is open for; `undefined` or `null` closes it. */
  of: T | undefined | null
  children: (value: T, visible: boolean) => React.ReactNode
}): React.ReactElement | null {
  const held = useHeld(of, leaveMs())
  const open = of != null
  const opening = useRef({ open: false, count: 0 })
  if (open !== opening.current.open)
    opening.current = { open, count: opening.current.count + (open ? 1 : 0) }
  if (held == null) return null
  return (
    <React.Fragment key={opening.current.count}>
      {children(held, open)}
    </React.Fragment>
  )
}

interface SheetTurn<T> {
  count: number
  key: string
  of: T
  open: boolean
}

/**
 * Sheets of which one is up at a time. `children` draws the one asked for,
 * and each one that was, told that it is not `visible`, until its slide has
 * ended. A new `keyOf` is a new sheet: the one before it slides out, and it
 * opens as soon as no modal is on its way out, since iOS drops a modal
 * presented while another is being dismissed. A modal that stays holds it up
 * for `leaveMs` at most.
 */
export function SheetTurns<T>({
  of,
  keyOf,
  children
}: {
  /** What to draw a sheet for; `undefined` or `null` closes it. */
  of: T | undefined | null
  keyOf: (value: T) => string
  children: (value: T, visible: boolean) => React.ReactNode
}): React.ReactElement {
  const [turns, setTurns] = useState<Array<SheetTurn<T>>>([])
  const [waited, setWaited] = useState(false)
  const count = useRef(0)
  const mayOpen = useModalMayOpen()
  const key = of == null ? undefined : keyOf(of)
  const up = turns.find(turn => turn.open)
  /** What the open sheet was last drawn for, which it shows as it leaves. */
  const latest = useRef(of)
  if (up != null && up.key !== key) {
    const left = latest.current ?? up.of
    setTurns(
      turns.map(turn => (turn === up ? { ...up, of: left, open: false } : turn))
    )
  } else if (up == null && of != null && key != null && (mayOpen || waited))
    setTurns([...turns, { count: ++count.current, key, of, open: true }])
  if (up != null && up.key === key) latest.current = of
  const waiting = of != null && up == null
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => {
      setWaited(true)
    }, leaveMs())
    return () => {
      clearTimeout(timer)
      setWaited(false)
    }
  }, [waiting])
  const leaving = turns
    .filter(turn => !turn.open)
    .map(turn => turn.count)
    .join()
  useEffect(() => {
    if (leaving === '') return
    const going = leaving.split(',').map(Number)
    const timer = setTimeout(() => {
      setTurns(now => now.filter(turn => !going.includes(turn.count)))
    }, leaveMs())
    return () => {
      clearTimeout(timer)
    }
  }, [leaving])
  return (
    <>
      {turns.map(turn => (
        <React.Fragment key={turn.count}>
          {children(turn === up && of != null ? of : turn.of, turn.open)}
        </React.Fragment>
      ))}
    </>
  )
}

/** Whether the sheet around has closed and is on its way out. */
const SheetLeaving = createContext(false)

/**
 * The scoring screen's sheet. From the moment `visible` turns false it takes
 * no press and closes nothing, and it slides out showing what it last showed,
 * unless it is `live`.
 */
export function ScoringSheet({
  live = false,
  ...props
}: React.ComponentProps<typeof SheetContent> & {
  /**
   * Draws its content anew while it leaves: for one whose content does work
   * of its own, which must end as the sheet closes.
   */
  live?: boolean
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const { visible = true } = props
  const open = useLastDefined(visible ? props : undefined)
  const shown =
    visible || live || open == null ? props : { ...open, visible: false }
  return (
    <ScopedThemeProvider theme={theme}>
      <SheetLeaving.Provider value={!visible}>
        <SheetContent {...shown} hidden={props.hidden} over={props.over} />
      </SheetLeaving.Provider>
    </ScopedThemeProvider>
  )
}

/**
 * An item of a wrapping list, in a sheet or not: it fades in and out, and
 * eases to its new place when others come or go, unless `still`. In a sheet
 * that is leaving it has no exit of its own: a browser draws an exit over the
 * page, where the item would show again once its sheet has faded away.
 */
export function SheetListItem({
  still = false,
  style,
  children
}: {
  still?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const motion = useStateMotion()
  const leaving = useContext(SheetLeaving)
  return (
    <Animated.View
      entering={motion.entering}
      exiting={leaving ? undefined : motion.exiting}
      layout={still ? undefined : motion.layout}
      style={style}
    >
      {children}
    </Animated.View>
  )
}

/**
 * The handle and title of a sheet that can be pulled down: the sheet follows
 * the finger, on the UI thread, and never above its place. Let go early it
 * eases back; past `swipeCloses`' limits it closes from where it was left.
 */
function PullHandle({
  pulled,
  onClose,
  children
}: {
  pulled: SharedValue<number>
  onClose: () => void
  children: React.ReactElement
}): React.ReactElement {
  const { reducedMotion } = useStateMotion()
  const duration = reducedMotion ? REDUCED_MS : MOVE_MS
  // Kept between renders: gesture handler sets a gesture up again whenever
  // its options change.
  const options = useMemo<PanGestureConfig>(
    () => ({
      activeOffsetY: 4,
      onUpdate: event => {
        'worklet'
        pulled.value = Math.max(0, event.translationY)
      },
      onDeactivate: event => {
        'worklet'
        if (
          !event.canceled &&
          swipeCloses(event.translationY, event.velocityY / 1000)
        )
          scheduleOnRN(onClose)
        else
          pulled.value = withTiming(0, {
            duration,
            easing: easeOutCubic,
            reduceMotion: ReduceMotion.Never
          })
      }
    }),
    [pulled, onClose, duration]
  )
  return (
    <GestureDetector gesture={usePanGesture(options)}>
      {children}
    </GestureDetector>
  )
}

function SheetContent({
  visible = true,
  compact = false,
  placement = 'bottom',
  title,
  contentId,
  headerless = false,
  textCancel = true,
  fullScreen: fullScreenAsked = false,
  tall: tallAsked = false,
  maxWidth,
  height,
  appearance = 'scoring',
  done = false,
  swipeToDismiss = false,
  scroll = true,
  scrollReset = 0,
  onShow,
  onBackdropPress,
  onClose,
  keyboardVerticalOffset,
  notice,
  footer,
  over,
  hidden = false,
  children
}: {
  visible?: boolean
  /**
   * Draws nothing while the sheet stays open: what replaces the screen under
   * it is drawn in the next frame, and a sheet taken away with that screen
   * would slide down over it first (a phone's modal animates out).
   */
  hidden?: boolean
  /**
   * The screen's notice bar, drawn in front of the sheet in the strip at the
   * bottom of the window; the sheet ends above that strip.
   */
  notice?: React.ReactNode
  compact?: boolean
  placement?: 'top' | 'bottom' | 'center'
  title: string
  /**
   * What the sheet shows, as one key, for a sheet that stays up while that
   * changes: its title and content cross-fade, and a docked sheet's height
   * eases to the new content.
   */
  contentId?: string
  /** A compact full-screen editor supplies its own bottom close action. */
  headerless?: boolean
  textCancel?: boolean
  fullScreen?: boolean
  /** The whole height of the screen, still a sheet over the game. */
  tall?: boolean
  /**
   * The widest the sheet grows, centred. A full-screen sheet on a window
   * wider than this is a tall sheet of this width over the game instead.
   */
  maxWidth?: number
  /** Fixed sheet height; its content gets the remaining space below the header. */
  height?: number
  appearance?: 'scoring'
  /** Closed by a Done button at the bottom rather than Cancel at the top. */
  done?: boolean
  /** Pulled down by its handle or its title, it closes. */
  swipeToDismiss?: boolean
  scroll?: boolean
  /** Increment to return a repeated-entry form to its first field. */
  scrollReset?: number
  onShow?: () => void
  onBackdropPress?: () => void
  onClose: () => void
  /**
   * How far the keyboard's top is from where the sheet pads for it: a
   * negative offset lets content that floats at the bottom sit on it.
   */
  keyboardVerticalOffset?: number
  /** A pinned action; scroll padding keeps the final row above it. */
  footer?: React.ReactNode
  /**
   * The sheets opened over this one, drawn in its modal, since iOS presents
   * a modal over another only from inside it. The caller closes them with it.
   */
  over?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const window = useWindowDimensions()
  const narrowed =
    fullScreenAsked && maxWidth != null && window.width > maxWidth
  const fullScreen = fullScreenAsked && !narrowed
  const tall = tallAsked || narrowed
  const scoring = appearance === 'scoring'
  const bottomDocked = placement === 'bottom' && !fullScreen
  const [footerHeight, setFooterHeight] = useState(0)
  const [contentHeight, setContentHeight] = useState<number>()
  const Content = scroll ? ScrollView : View
  const contentScroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  useEffect(() => {
    if (!scroll || scrollReset === 0) return
    const frame = requestAnimationFrame(() => {
      contentScroll.current?.scrollTo({ y: 0, animated: false })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [scroll, scrollReset])
  const latest = useRef({ visible, onClose })
  latest.current = { visible, onClose }
  const handleClose = useCallback((): void => {
    if (latest.current.visible) latest.current.onClose()
  }, [])
  const { reducedMotion } = useStateMotion()
  const pulled = useSharedValue(0)
  const pulling = useAnimatedStyle(() => ({
    transform: [{ translateY: pulled.value }]
  }))
  // Leaving, it takes no key and no focus in a browser either.
  const body = useRef<React.ComponentRef<typeof KeyboardAvoidingView>>(null)
  useEffect(() => {
    if (Platform.OS !== 'web' || body.current == null) return
    ;(body.current as unknown as { inert: boolean }).inert = !visible
  }, [visible])
  const heading = (
    <Text
      accessibilityRole="header"
      style={{
        fontFamily: theme.boldTextFont,
        fontSize: compact ? 18 : 22,
        color: scoring ? theme.scoringSurface.text : theme.primaryTextColor,
        flex: contentId == null ? 1 : undefined
      }}
    >
      {title}
    </Text>
  )
  const pullable = (header: React.ReactElement): React.ReactElement =>
    swipeToDismiss ? (
      <PullHandle pulled={pulled} onClose={handleClose}>
        {header}
      </PullHandle>
    ) : (
      header
    )
  // A modal is a window of its own on Android, outside the app's gesture
  // root: without one here the handle's pan never runs there.
  const Root = swipeToDismiss ? GestureHandlerRootView : React.Fragment
  const rootProps = swipeToDismiss ? { style: { flex: 1 } } : {}
  return (
    <Modal
      visible={visible}
      transparent={!fullScreen}
      animationType={reducedMotion ? 'fade' : 'slide'}
      supportedOrientations={MODAL_ORIENTATIONS}
      onShow={onShow}
      onRequestClose={handleClose}
    >
      {!hidden && visible && (fullScreen || tall) && (
        <StatusBar barStyle="light-content" />
      )}
      {!hidden && (
        <Root {...rootProps}>
          <SafeAreaProvider
            initialMetrics={
              initialWindowMetrics ?? {
                frame: { x: 0, y: 0, width: 0, height: 0 },
                insets: { top: 0, bottom: 0, left: 0, right: 0 }
              }
            }
          >
            <SafeAreaInsetsContext.Consumer>
              {insets => (
                <SheetBody
                  ref={body}
                  pointerEvents={visible ? 'auto' : 'none'}
                  behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                  keyboardVerticalOffset={keyboardVerticalOffset}
                  style={
                    Platform.OS === 'web'
                      ? { height: '100dvh', width: '100%' }
                      : { flex: 1 }
                  }
                >
                  <SheetArea
                    edges={
                      fullScreen || tall || placement !== 'bottom'
                        ? bottomDocked
                          ? ['top', 'left', 'right']
                          : ['top', 'bottom', 'left', 'right']
                        : ['left', 'right']
                    }
                    style={{
                      flex: 1,
                      // The panel owns the bottom inset so its fill reaches the screen edge.
                      paddingBottom: bottomDocked ? 0 : undefined,
                      justifyContent:
                        placement === 'center'
                          ? 'center'
                          : placement === 'top'
                            ? 'flex-start'
                            : 'flex-end',
                      backgroundColor: fullScreen
                        ? theme.backgroundColor
                        : undefined
                    }}
                  >
                    {!fullScreen && (
                      <Pressable
                        accessibilityLabel="Dismiss sheet"
                        onPress={() => {
                          if (visible) (onBackdropPress ?? onClose)()
                        }}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          backgroundColor: theme.overlayBackgroundColor
                        }}
                      />
                    )}
                    <Animated.View
                      testID="Scoring sheet"
                      accessibilityViewIsModal
                      style={[
                        {
                          ...(maxWidth == null
                            ? {}
                            : { width: '100%', maxWidth, alignSelf: 'center' }),
                          maxHeight: fullScreen || tall ? undefined : '92%',
                          flex: fullScreen || tall ? 1 : undefined,
                          height,
                          marginHorizontal:
                            placement === 'center' ? 12 : undefined,
                          marginVertical:
                            placement === 'center' ? 24 : undefined,
                          marginTop: tall ? 8 : undefined,
                          // The notice strip is reserved below the sheet, so the
                          // bar in front never covers the sheet's own actions.
                          // The safe area's inset is already below it.
                          marginBottom:
                            notice == null ? undefined : NOTICE_TEXT_AREA,
                          backgroundColor: scoring
                            ? theme.scoringSurface.background
                            : theme.backgroundColor,
                          borderWidth: scoring && !fullScreen ? 1 : 0,
                          borderBottomWidth: bottomDocked ? 0 : undefined,
                          borderColor: scoring
                            ? theme.scoringSurface.border
                            : undefined,
                          borderTopLeftRadius: fullScreen
                            ? 0
                            : theme.rem(theme.radiusLargeRem),
                          borderTopRightRadius: fullScreen
                            ? 0
                            : theme.rem(theme.radiusLargeRem),
                          borderBottomLeftRadius:
                            placement === 'center'
                              ? theme.rem(theme.radiusLargeRem)
                              : 0,
                          borderBottomRightRadius:
                            placement === 'center'
                              ? theme.rem(theme.radiusLargeRem)
                              : 0,
                          padding: compact ? 12 : 16,
                          paddingBottom:
                            bottomDocked && Platform.OS === 'web'
                              ? `calc(${headerless ? 0 : 16}px + env(safe-area-inset-bottom, 0px))`
                              : (headerless ? 0 : 16) +
                                (bottomDocked ? (insets?.bottom ?? 0) : 0),
                          gap: compact ? 8 : 12
                        },
                        pulling
                      ]}
                    >
                      {!headerless &&
                        pullable(
                          <View
                            style={{
                              gap: compact ? 8 : 12,
                              // The handle sits in the panel's padding. The
                              // whole header moves up, not the handle alone:
                              // a pull is taken only within the header.
                              marginTop: swipeToDismiss ? -6 : undefined
                            }}
                          >
                            {swipeToDismiss && (
                              <View
                                accessibilityLabel="Pull down to close"
                                style={{
                                  alignSelf: 'center',
                                  width: 40,
                                  height: 5,
                                  borderRadius: 3,
                                  backgroundColor: theme.secondaryTextColor
                                }}
                              />
                            )}
                            <View
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 12
                              }}
                            >
                              {contentId == null ? (
                                heading
                              ) : (
                                <StateCrossFade
                                  id={contentId}
                                  style={{ flex: 1 }}
                                >
                                  {heading}
                                </StateCrossFade>
                              )}
                              {done ? null : textCancel ? (
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="Cancel"
                                  onPress={handleClose}
                                  style={{
                                    minHeight: compact ? 32 : 44,
                                    paddingHorizontal: 10,
                                    justifyContent: 'center'
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: theme.semiBoldTextFont,
                                      color: theme.dangerColor
                                    }}
                                  >
                                    Cancel
                                  </Text>
                                </Pressable>
                              ) : (
                                <ScoringButton
                                  label="Cancel"
                                  onPress={handleClose}
                                />
                              )}
                            </View>
                          </View>
                        )}
                      <View
                        style={{
                          flexShrink: 1,
                          minHeight: 0,
                          flex:
                            fullScreen || tall || height != null ? 1 : undefined
                        }}
                      >
                        <Content
                          testID="Scoring sheet content"
                          ref={scroll ? contentScroll : undefined}
                          style={{
                            flex:
                              fullScreen || tall || height != null
                                ? 1
                                : undefined,
                            minHeight: 0,
                            paddingBottom:
                              !scroll && footer != null
                                ? footerHeight + 12
                                : undefined
                          }}
                          onLayout={event => {
                            setContentHeight(event.nativeEvent.layout.height)
                          }}
                          keyboardShouldPersistTaps="handled"
                          contentContainerStyle={{
                            gap: 0,
                            paddingBottom:
                              footer == null ? 0 : footerHeight + 12
                          }}
                        >
                          <ScoringSheetHeight.Provider value={contentHeight}>
                            {contentId == null ? (
                              children
                            ) : (
                              <Expanding open resize>
                                <StateCrossFade id={contentId}>
                                  {children}
                                </StateCrossFade>
                              </Expanding>
                            )}
                          </ScoringSheetHeight.Provider>
                        </Content>
                        {footer != null && (
                          <View
                            testID="Scoring sheet footer"
                            onLayout={event => {
                              setFooterHeight(event.nativeEvent.layout.height)
                            }}
                            style={{
                              position: 'absolute',
                              bottom: 0,
                              left: 0,
                              right: 0,
                              paddingTop: 12,
                              backgroundColor: theme.scoringSurface.background
                            }}
                          >
                            {footer}
                          </View>
                        )}
                      </View>
                      {done && (
                        <ScoringButton label="Done" onPress={handleClose} />
                      )}
                    </Animated.View>
                  </SheetArea>
                </SheetBody>
              )}
            </SafeAreaInsetsContext.Consumer>
            {notice}
            {over}
          </SafeAreaProvider>
        </Root>
      )}
    </Modal>
  )
}

/**
 * An error line that grows open, pushing what is below it down, and collapses
 * when it is cleared.
 */
export function ScoringError({
  message,
  gap
}: {
  message?: string
  /** The gap its container puts between children. */
  gap?: number
}): React.ReactElement {
  const theme = useTheme()
  return (
    <Expanding open={message != null} gap={gap} resize inert>
      <Text
        accessibilityRole="alert"
        style={{ color: theme.dangerColor, fontFamily: theme.regularTextFont }}
      >
        {message}
      </Text>
    </Expanding>
  )
}
