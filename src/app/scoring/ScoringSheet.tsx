import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Animated,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  SafeAreaView as WebSafeAreaView,
  ScrollView,
  StatusBar,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import {
  initialWindowMetrics,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  SafeAreaView
} from 'react-native-safe-area-context'

import { Modal } from '../components/Modal'
import { useMotionPreference } from '../components/useMotionPreference'
import { ScopedThemeProvider, useTheme } from '../theme/ThemeContext'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import { useScoringSheetTheme } from './scoringSheetTheme'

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
  row?: boolean
  decision?: boolean
  menuText?: boolean
  shape?: 'pill' | 'circle'
  submenu?: boolean
  /** The answer beside a form's one filled button: its words alone. */
  quiet?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const pill = shape != null || theme.scoringSheet === true
  const flat = row || quiet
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
        shadowColor: flat ? undefined : theme.buttonShadowColor,
        shadowOpacity: flat ? 0 : 1,
        shadowRadius: flat ? 0 : pressed ? 4 : 8,
        shadowOffset: { width: 0, height: pressed ? 1 : 3 },
        elevation: flat ? 0 : pressed ? 1 : 3,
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
            : quiet
              ? 'transparent'
              : theme.primaryButtonColor),
        opacity: disabled ? 0.4 : quiet && pressed ? 0.6 : 1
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
                : quiet
                  ? theme.linkTextColor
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

/**
 * Where a sheet is put away by unmounting it, what keeps it drawn as it goes
 * (`ScoringSheetPresence`): whether it is still up, and what to tell once
 * its modal has gone.
 */
const SheetPresence = createContext<
  { up: boolean; gone: () => void } | undefined
>(undefined)

/**
 * How long a sheet that went is kept past its way out where nothing reports
 * its end (Android's modal, a screen hidden as it went).
 */
const LEAVING_MS = 600

/**
 * A scoring sheet the screen puts away by no longer drawing it, kept drawn
 * as it goes: `open` turned off, the sheet it last drew is hidden rather
 * than unmounted, so its modal leaves the way it came (sliding down, or
 * fading with Reduce Motion on), drawn as it last was, and only then is it
 * taken away. Turned on again as it goes, it comes back.
 */
export function ScoringSheetPresence({
  open,
  children
}: {
  open: boolean
  /** The sheet, drawn while open; as it goes, as it was last drawn open. */
  children: () => React.ReactNode
}): React.ReactElement | null {
  const [drawn, setDrawn] = useState(open)
  if (open && !drawn) setDrawn(true)
  // The sheet as it was last drawn open: what goes is drawn as it stood.
  const shown = useRef(children)
  if (open) shown.current = children
  useEffect(() => {
    if (open || !drawn) return
    const late = setTimeout(() => {
      setDrawn(false)
    }, LEAVING_MS)
    return () => {
      clearTimeout(late)
    }
  }, [open, drawn])
  const presence = useMemo(
    () => ({
      up: open,
      gone: () => {
        if (!open) setDrawn(false)
      }
    }),
    [open]
  )
  if (!drawn) return null
  return (
    <SheetPresence.Provider value={presence}>
      {shown.current()}
    </SheetPresence.Provider>
  )
}

/** How far, or how fast, a sheet must be pulled down to close. */
const SWIPE_CLOSE_PX = 120
const SWIPE_CLOSE_SPEED = 0.8
/** Whether a pull that ended here closes the sheet. */
export function swipeCloses(dy: number, vy: number): boolean {
  return dy > SWIPE_CLOSE_PX || (dy > 20 && vy > SWIPE_CLOSE_SPEED)
}
// eslint-disable-next-line @typescript-eslint/no-deprecated -- Web implementation uses CSS env() and avoids measuring a sliding portal. Native uses safe-area-context.
const SheetArea = Platform.OS === 'web' ? WebSafeAreaView : SafeAreaView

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
  visible: visibleAsked = true,
  compact = false,
  placement = 'bottom',
  title,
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
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const presence = useContext(SheetPresence)
  // Put away by its screen, it stays drawn while it leaves.
  const visible = visibleAsked && (presence?.up ?? true)
  // With Reduce Motion on it fades in and out where it stands.
  const reduced = useMotionPreference(true)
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
  const close = useRef(onClose)
  close.current = onClose
  const pulled = useRef(new Animated.Value(0)).current
  const pull = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_event, move) =>
          move.dy > 4 && Math.abs(move.dy) > Math.abs(move.dx),
        // Once pulling, the pull keeps the gesture.
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_event, move) => {
          pulled.setValue(Math.max(0, move.dy))
        },
        onPanResponderRelease: (_event, move) => {
          if (swipeCloses(move.dy, move.vy)) close.current()
          else
            Animated.spring(pulled, {
              toValue: 0,
              useNativeDriver: false
            }).start()
        },
        onPanResponderTerminate: () => {
          Animated.spring(pulled, {
            toValue: 0,
            useNativeDriver: false
          }).start()
        }
      }),
    [pulled]
  )
  return (
    <Modal
      visible={visible}
      transparent={!fullScreen}
      animationType={reduced ? 'fade' : 'slide'}
      supportedOrientations={MODAL_ORIENTATIONS}
      onShow={onShow}
      onDismiss={presence?.gone}
      onRequestClose={onClose}
    >
      {!hidden && visible && (fullScreen || tall) && (
        <StatusBar barStyle="light-content" />
      )}
      {!hidden && (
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
                        ;(onBackdropPress ?? onClose)()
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
                    style={{
                      transform: [{ translateY: pulled }],
                      ...(maxWidth == null
                        ? {}
                        : { width: '100%', maxWidth, alignSelf: 'center' }),
                      maxHeight: fullScreen || tall ? undefined : '92%',
                      flex: fullScreen || tall ? 1 : undefined,
                      height,
                      marginHorizontal: placement === 'center' ? 12 : undefined,
                      marginVertical: placement === 'center' ? 24 : undefined,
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
                    }}
                  >
                    {!headerless && (
                      <View
                        {...(swipeToDismiss ? pull.panHandlers : {})}
                        style={{ gap: compact ? 8 : 12 }}
                      >
                        {swipeToDismiss && (
                          <View
                            accessibilityLabel="Pull down to close"
                            style={{
                              alignSelf: 'center',
                              width: 40,
                              height: 5,
                              borderRadius: 3,
                              marginTop: -6,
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
                          <Text
                            accessibilityRole="header"
                            style={{
                              fontFamily: theme.boldTextFont,
                              fontSize: compact ? 18 : 22,
                              color: scoring
                                ? theme.scoringSurface.text
                                : theme.primaryTextColor,
                              flex: 1
                            }}
                          >
                            {title}
                          </Text>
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
                            <ScoringButton label="Cancel" onPress={onClose} />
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
                          paddingBottom: footer == null ? 0 : footerHeight + 12
                        }}
                      >
                        <ScoringSheetHeight.Provider value={contentHeight}>
                          {children}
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
