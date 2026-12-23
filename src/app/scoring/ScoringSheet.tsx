import React, {
  createContext,
  useCallback,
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
  Text,
  type TextStyle,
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
  interpolateColor,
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

import { ButtonIcon } from '../components/ButtonIcon'
import { Modal, useHoldVisible, useModalShown } from '../components/Modal'
import { EASE_OUT } from '../components/presenceMotion'
import { Swapped } from '../components/Swapped'
import { useEased } from '../components/useEased'
import { useMotionPreference } from '../components/useMotionPreference'
import { ScopedThemeProvider, useTheme } from '../theme/ThemeContext'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import { useScoringSheetTheme } from './scoringSheetTheme'
import { HeldSheet, useDismissalWait } from './useHeldSheet'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** An option's fill as it is taken hold of, and let go of. */
const LIGHT = {
  duration: 120,
  easing: EASE_OUT,
  // A colour, which Reduce Motion leaves alone.
  reduceMotion: ReduceMotion.Never
}

/** Whether focus came from the keyboard; on a phone nothing else gives it. */
function byKeyboard(event: { target: unknown }): boolean {
  if (Platform.OS !== 'web') return true
  return (event.target as HTMLElement).matches(':focus-visible')
}

/**
 * The shell of one of a decision's options: a gray pill, whatever the theme,
 * whose fill eases darker while it is pressed, hovered or focused from the
 * keyboard.
 */
function OptionShell({
  label,
  hint,
  disabled,
  onPress,
  children
}: {
  label: string
  hint?: string
  disabled: boolean
  onPress: () => void
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const { option, optionPressed } = theme.scoringSurface
  const lit = useSharedValue(0)
  const holds = useRef({ press: false, hover: false, focus: false })
  const hold = (by: keyof typeof holds.current, on: boolean) => () => {
    holds.current[by] = on
    const { press, hover, focus } = holds.current
    lit.value = withTiming(press || hover || focus ? 1 : 0, LIGHT)
  }
  const enabled = useEased(!disabled)
  const fill = useAnimatedStyle(() => ({
    opacity: 0.4 + 0.6 * enabled.value,
    backgroundColor: interpolateColor(
      lit.value,
      [0, 1],
      [option, optionPressed]
    )
  }))
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      disabled={disabled}
      onHoverIn={hold('hover', true)}
      onHoverOut={hold('hover', false)}
      onFocus={event => {
        if (byKeyboard(event)) hold('focus', true)()
      }}
      onBlur={hold('focus', false)}
      onPressIn={hold('press', true)}
      onPressOut={hold('press', false)}
      onPress={onPress}
      style={[
        {
          minHeight: 48,
          paddingVertical: 10,
          // Clear of the round ends of a pill two lines tall.
          paddingHorizontal: theme.rem(1.875),
          justifyContent: 'center',
          borderRadius: theme.radiusPill
        },
        fill
      ]}
    >
      {children}
    </AnimatedPressable>
  )
}

/** A button of a sheet. Once its sheet is leaving, pressing it does nothing. */
export function ScoringButton({
  label,
  text,
  secondaryLabel,
  onPress: act,
  disabled = false,
  color,
  option = false,
  chevron = false,
  decision = false,
  menuText = false,
  shape,
  submenu = false,
  swapsText = false,
  stacked = false,
  quiet = false,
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
  /** One of a decision's options: a gray pill with white text. */
  option?: boolean
  /** On an option that leads on to another choice. */
  chevron?: boolean
  decision?: boolean
  menuText?: boolean
  shape?: 'pill' | 'circle'
  submenu?: boolean
  /** Its `text` changes while it is on show: the new words fade in. */
  swapsText?: boolean
  /** Of the size of the option it is stacked with (`OptionShell`). */
  stacked?: boolean
  /** The answer beside a form's one filled button: its words alone. */
  quiet?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const onShow = useModalShown()
  const onPress = (): void => {
    if (onShow) act()
  }
  const [pressed, setPressed] = useState(false)
  const enabled = useEased(!disabled)
  const lit = useAnimatedStyle(() => ({ opacity: 0.4 + 0.6 * enabled.value }))
  const pill = shape != null || theme.scoringSheet === true
  const words: TextStyle = {
    fontFamily: theme.semiBoldTextFont,
    fontSize: decision
      ? 21
      : menuText
        ? 16.8
        : option || stacked
          ? 16
          : undefined,
    // Leaves whole pixels above and below it in a 48-point pill.
    lineHeight: option || stacked ? 20 : undefined,
    fontWeight: decision || menuText ? '700' : undefined,
    color:
      color != null
        ? theme.scoringDecisionText
        : option
          ? theme.scoringSurface.activeText
          : quiet
            ? theme.linkTextColor
            : theme.buttonTextColor,
    textAlign: 'center',
    // Words alone show a press by dimming.
    opacity: quiet && pressed ? 0.6 : 1
  }
  const shownText = (
    <Text selectable={false} style={words}>
      {submenu ? '‹  ' : ''}
      {text ?? label}
    </Text>
  )
  const content = (
    <>
      {swapsText ? (
        <Swapped swapKey={text ?? label}>{shownText}</Swapped>
      ) : (
        shownText
      )}
      {secondaryLabel != null && (
        <Text
          selectable={false}
          style={{
            textAlign: 'center',
            fontFamily: theme.semiBoldTextFont,
            fontSize: option ? 13 : 10.5,
            lineHeight: option ? 18 : 14,
            color: option
              ? theme.scoringSurface.activeText
              : theme.scoringDecisionText
          }}
        >
          {secondaryLabel}
        </Text>
      )}
    </>
  )
  if (option)
    return (
      <OptionShell
        label={label}
        hint={hint}
        disabled={disabled}
        onPress={onPress}
      >
        {content}
        {chevron && (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              right: theme.rem(0.75),
              justifyContent: 'center'
            }}
          >
            <ButtonIcon
              name="chevron_right"
              color={theme.scoringSurface.activeText}
            />
          </View>
        )}
      </OptionShell>
    )
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      disabled={disabled}
      onPressIn={() => {
        setPressed(true)
      }}
      onPressOut={() => {
        setPressed(false)
      }}
      style={[
        {
          shadowColor: quiet ? undefined : theme.buttonShadowColor,
          shadowOpacity: quiet ? 0 : 1,
          shadowRadius: quiet ? 0 : pressed ? 4 : 8,
          shadowOffset: { width: 0, height: pressed ? 1 : 3 },
          elevation: quiet ? 0 : pressed ? 1 : 3,
          minHeight: decision ? 66 : stacked ? 48 : 44,
          padding: 10,
          paddingHorizontal: stacked
            ? theme.rem(1.875)
            : pill && shape !== 'circle'
              ? 22
              : 10,
          justifyContent: 'center',
          borderRadius: pill ? theme.radiusPill : theme.rem(theme.radiusRem),
          width: shape === 'circle' ? 44 : undefined,
          backgroundColor:
            color ?? (quiet ? 'transparent' : theme.primaryButtonColor)
        },
        lit
      ]}
      onPress={onPress}
    >
      {content}
    </AnimatedPressable>
  )
}
export const ScoringSheetHeight = createContext<number | undefined>(undefined)
/**
 * How tall the notice band drawn over the bottom of the enclosing sheet is:
 * `NOTICE_TEXT_AREA` inside a sheet that hosts a notice, 0 otherwise. Content
 * that would lower itself toward the screen's edge keeps above it instead.
 */
export const ScoringNoticeBand = createContext(0)

/**
 * A scoring sheet the screen puts away by no longer drawing it, kept drawn
 * as it goes: `open` turned off, the sheet it last drew is held
 * (`HeldSheet`), so its modal leaves the way it came (sliding down, or
 * fading with Reduce Motion on), drawn as it last was, and only then is it
 * taken away. Turned on again as it goes, it comes back once it has gone.
 */
export function ScoringSheetPresence({
  open,
  children
}: {
  open: boolean
  /** The sheet, drawn while open; as it goes, as it was last drawn open. */
  children: () => React.ReactNode
}): React.ReactElement | null {
  return <HeldSheet>{open ? <>{children()}</> : null}</HeldSheet>
}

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

/** The room of a browser's scroll bar, kept whether or not there is one. */
const BAR_ROOM = { scrollbarGutter: 'stable' } as unknown as ViewStyle

/** A pull let go too short goes back to rest, never past it. */
const PULL_BACK = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * The handle and title of a sheet that can be pulled down: the sheet follows
 * the finger, on the UI thread, and never above its place. Let go early it
 * eases back; past `swipeCloses`' limits it closes from where it was left.
 */
function PullHandle({
  pulled,
  onPulled,
  children
}: {
  pulled: SharedValue<number>
  /** Pulled far enough to close it. */
  onPulled: () => void
  children: React.ReactElement
}): React.ReactElement {
  const reduced = useMotionPreference(true)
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
          scheduleOnRN(onPulled)
        else pulled.value = reduced ? 0 : withTiming(0, PULL_BACK)
      }
    }),
    [pulled, onPulled, reduced]
  )
  return (
    <GestureDetector gesture={usePanGesture(options)}>
      {children}
    </GestureDetector>
  )
}

export function ScoringSheet(
  props: React.ComponentProps<typeof SheetContent>
): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <ScopedThemeProvider theme={theme}>
      <SheetContent {...props} />
    </ScopedThemeProvider>
  )
}

function SheetContent({
  visible: asked = true,
  compact = false,
  placement = 'bottom',
  title,
  titleKey,
  headerless = false,
  textCancel = true,
  fullScreen: fullScreenAsked = false,
  tall: tallAsked = false,
  maxWidth,
  height,
  maxHeight = '92%',
  appearance = 'scoring',
  done = false,
  swipeToDismiss = false,
  scroll = true,
  barRoom = false,
  scrollReset = 0,
  onShow,
  onBackdropPress,
  onClose: closes,
  onDismiss,
  keyboardVerticalOffset,
  notice,
  footer,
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
   * The screen's notice bar, drawn over the sheet's bottom in the strip at
   * the bottom of the window. A sheet handed one, even an empty bar, pads its
   * content clear of that strip, so its box and content never change when a
   * notice comes or goes.
   */
  notice?: React.ReactNode
  compact?: boolean
  placement?: 'top' | 'bottom' | 'center'
  title: string
  /**
   * Names the title of a sheet that goes from one question to the next while
   * open: with a new key the old title fades out as the new one fades in.
   */
  titleKey?: string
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
  /**
   * The most of the screen a sheet that fits its content grows to; past it,
   * its content scrolls.
   */
  maxHeight?: `${number}%`
  appearance?: 'scoring'
  /** Closed by a Done button at the bottom rather than Cancel at the top. */
  done?: boolean
  /** Pulled down by its handle or its title, it closes. */
  swipeToDismiss?: boolean
  scroll?: boolean
  /**
   * For content that grows while on show: a scroll bar that takes room, as
   * some browsers' do, has it from the start, so what is in the sheet does
   * not narrow as the bar comes. The phones' bars take none.
   */
  barRoom?: boolean
  /** Increment to return a repeated-entry form to its first field. */
  scrollReset?: number
  onShow?: () => void
  onBackdropPress?: () => void
  onClose: () => void
  /** Once it has gone after `visible` turned off, where the phone reports it. */
  onDismiss?: () => void
  /**
   * How far the keyboard's top is from where the sheet pads for it: a
   * negative offset lets content that floats at the bottom sit on it.
   */
  keyboardVerticalOffset?: number
  /** A pinned action; scroll padding keeps the final row above it. */
  footer?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const window = useWindowDimensions()
  // Held (`HeldSheet`), it leaves when its holder says, `asked` or not.
  const held = useHoldVisible()
  const visible = asked && held
  // Asked to close again as it leaves, it is closed already.
  const onClose = (): void => {
    if (visible) closes()
  }
  const narrowed =
    fullScreenAsked && maxWidth != null && window.width > maxWidth
  const fullScreen = fullScreenAsked && !narrowed
  const tall = tallAsked || narrowed
  const scoring = appearance === 'scoring'
  const bottomDocked = placement === 'bottom' && !fullScreen
  const [footerHeight, setFooterHeight] = useState(0)
  const [contentHeight, setContentHeight] = useState<number>()
  const Content = scroll ? ScrollView : View
  const band = notice == null ? 0 : NOTICE_TEXT_AREA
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
  const close = useRef(onClose)
  close.current = onClose
  const reduced = useMotionPreference(true)
  const reducedNow = useRef(reduced)
  reducedNow.current = reduced
  const shown = useRef(visible)
  shown.current = visible
  const pulled = useSharedValue(0)
  const pulledDown = useAnimatedStyle(() => ({
    transform: [{ translateY: pulled.value }]
  }))
  // It slides down from where the finger left it (`dismissed`, below); still
  // open once its owner has answered, it goes back up.
  const handlePulled = useCallback(() => {
    close.current()
    setTimeout(() => {
      if (shown.current)
        pulled.value = reducedNow.current ? 0 : withTiming(0, PULL_BACK)
    }, 0)
  }, [pulled])
  // The next sheet drawn here opens at its full height. One not shown yet has
  // no dismissal to wait for: held, it is first drawn not visible.
  const { wait, dismissed } = useDismissalWait()
  const opened = useRef(false)
  useEffect(() => {
    if (visible) {
      opened.current = true
      return
    }
    if (!opened.current) return
    opened.current = false
    wait(() => {
      pulled.value = 0
    })
  }, [visible, wait, pulled])
  const heading = (
    <Text
      accessibilityRole="header"
      style={{
        fontFamily: theme.boldTextFont,
        fontSize: compact ? 18 : 22,
        color: scoring ? theme.scoringSurface.text : theme.primaryTextColor,
        flex: titleKey == null ? 1 : undefined
      }}
    >
      {title}
    </Text>
  )
  const pullable = (header: React.ReactElement): React.ReactElement =>
    swipeToDismiss ? (
      <PullHandle pulled={pulled} onPulled={handlePulled}>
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
      animationType={reduced ? 'fade' : 'slide'}
      supportedOrientations={MODAL_ORIENTATIONS}
      onShow={onShow}
      onRequestClose={onClose}
      onDismiss={() => {
        dismissed()
        onDismiss?.()
      }}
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
                <KeyboardAvoidingView
                  // Leaving, it takes no press; a modal does that itself in a
                  // browser, where `auto` here would undo it.
                  pointerEvents={visible ? undefined : 'none'}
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
                          if (visible) (onBackdropPress ?? closes)()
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
                          maxHeight: fullScreen || tall ? undefined : maxHeight,
                          flex: fullScreen || tall ? 1 : undefined,
                          height,
                          marginHorizontal:
                            placement === 'center' ? 12 : undefined,
                          marginVertical:
                            placement === 'center' ? 24 : undefined,
                          marginTop: tall ? 8 : undefined,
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
                          // The notice strip is drawn over the sheet's bottom:
                          // the sheet pads its content clear of it, so the bar
                          // never covers the sheet's own actions.
                          paddingBottom:
                            bottomDocked && Platform.OS === 'web'
                              ? `calc(${(headerless ? 0 : 16) + band}px + env(safe-area-inset-bottom, 0px))`
                              : (headerless ? 0 : 16) +
                                band +
                                (bottomDocked ? (insets?.bottom ?? 0) : 0),
                          gap: compact ? 8 : 12
                        },
                        pulledDown
                      ]}
                    >
                      {!headerless &&
                        pullable(
                          <View
                            style={{
                              gap: compact ? 8 : 12,
                              // The handle sits in the panel's padding. The whole
                              // header moves up, not the handle alone: a pull is
                              // taken only within the header.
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
                              {titleKey == null ? (
                                heading
                              ) : (
                                <View style={{ flex: 1, minWidth: 0 }}>
                                  <Swapped swapKey={titleKey}>
                                    {heading}
                                  </Swapped>
                                </View>
                              )}
                              {done ? null : textCancel ? (
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="Cancel"
                                  onPress={onClose}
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
                                  onPress={onClose}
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
                          style={[
                            {
                              flex:
                                fullScreen || tall || height != null
                                  ? 1
                                  : undefined,
                              minHeight: 0,
                              paddingBottom:
                                !scroll && footer != null
                                  ? footerHeight + 12
                                  : undefined
                            },
                            barRoom && Platform.OS === 'web' && BAR_ROOM
                          ]}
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
                            <ScoringNoticeBand.Provider value={band}>
                              {children}
                            </ScoringNoticeBand.Provider>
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
                      {done && <ScoringButton label="Done" onPress={onClose} />}
                    </Animated.View>
                  </SheetArea>
                </KeyboardAvoidingView>
              )}
            </SafeAreaInsetsContext.Consumer>
            {notice}
          </SafeAreaProvider>
        </Root>
      )}
    </Modal>
  )
}
export function ScoringError({
  message
}: {
  message?: string
}): React.ReactElement | null {
  const theme = useTheme()
  return message == null ? null : (
    <Text
      accessibilityRole="alert"
      style={{ color: theme.dangerColor, fontFamily: theme.regularTextFont }}
    >
      {message}
    </Text>
  )
}
