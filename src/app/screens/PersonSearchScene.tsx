import { LegendList } from '@legendapp/list/react-native'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  SafeAreaView as WebSafeAreaView,
  ScrollView,
  type StyleProp,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, { type AnimatedStyle } from 'react-native-reanimated'
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets
} from 'react-native-safe-area-context'

import { Button } from '../components/Button'
import { InPlaceFade } from '../components/InPlaceFade'
import { useKeyboardControllerHeld } from '../components/keyboardControllerOwner'
import { Modal } from '../components/Modal'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { type SuccessNotice, SuccessToast } from '../components/SuccessToast'
import { useMotionPreference } from '../components/useMotionPreference'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { dismissKeyboard } from './SearchDock'
import {
  SEARCH_FIELD_GAP,
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

/**
 * How long a scene is given to leave where nothing says that it has: Android
 * takes a hidden modal away on its own, and says nothing.
 */
const LEAVE_MS = 600

/**
 * The scene's safe area: on the web the browser's own (CSS env()), which
 * does not measure a sliding portal; on a phone safe-area-context's, which
 * leaves the foot of the screen to the dock (`edges`). Chosen as it draws.
 */
function SceneArea({
  style,
  children
}: {
  style: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  return Platform.OS === 'web' ? (
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the web's needs no measuring; native uses safe-area-context.
    <WebSafeAreaView style={style}>{children}</WebSafeAreaView>
  ) : (
    <SafeAreaView style={style} edges={['top', 'left', 'right']}>
      {children}
    </SafeAreaView>
  )
}

/** Search's dock, clear of the modal's own home indicator, live. */
function InsetDock(
  props: Omit<React.ComponentProps<typeof SearchFieldDock>, 'bottom'>
): React.ReactElement {
  const insets = useSafeAreaInsets()
  return (
    <SearchFieldDock bottom={insets.bottom + SEARCH_FIELD_GAP} {...props} />
  )
}

/** The room under the last row: the dock, its gap and the home indicator. */
function InsetClearance({
  dockHeight
}: {
  dockHeight: number
}): React.ReactElement {
  const insets = useSafeAreaInsets()
  return <SearchFieldClearance dockHeight={dockHeight} under={insets.bottom} />
}

export interface PersonSearchSceneProps {
  /** Whether it is up. Kept drawn while hidden, it leaves the way it came. */
  visible: boolean
  /** What it is, for its panel and the backdrop's label: `Add Player`. */
  name: string
  /** Nothing closes it while a change is on its way. */
  busy?: boolean
  /** Back or Esc. */
  onBack: () => void
  /** A press beside the panel, where the window is wider than it. */
  onDismiss: () => void
  /** Once it has left, after `visible` turned off. */
  onGone?: () => void
  children: React.ReactNode
}

/**
 * The frame of a scene that finds somebody to add (`PersonSearch` is what it
 * holds): it slides up from the bottom edge over the screen that opened it,
 * and back down as it leaves; with Reduce Motion on it fades. Wider than the
 * app's content column, it is a sheet of that column's width; narrower, the
 * whole screen.
 *
 * Its host keeps it drawn while hidden. It holds Android's keyboard
 * controller only while it is up or leaving, so the screen under it resizes
 * for the keyboard as it does without it.
 */
export function PersonSearchScene(
  props: PersonSearchSceneProps
): React.ReactElement | null {
  const { visible, onGone } = props
  const [drawn, setDrawn] = useState(visible)
  if (visible && !drawn) setDrawn(true)
  const latest = useRef({ visible, onGone })
  latest.current = { visible, onGone }
  const gone = useCallback((): void => {
    // Up again while it was leaving: it has not gone.
    if (latest.current.visible) return
    setDrawn(false)
    latest.current.onGone?.()
  }, [])
  const leaving = drawn && !visible
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(gone, LEAVE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [leaving, gone])
  return drawn ? <Scene {...props} onLeft={gone} /> : null
}

function Scene({
  visible,
  name,
  busy = false,
  onBack,
  onDismiss,
  onLeft,
  children
}: Omit<PersonSearchSceneProps, 'onGone'> & {
  onLeft: () => void
}): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  const window = useWindowDimensions()
  const reduced = useMotionPreference(true)
  // On Android the keyboard controller must be on before the modal shows,
  // or it never attaches to the modal's window and the dock cannot ride the
  // keyboard: held here, for as long as the scene is drawn.
  const held = useKeyboardControllerHeld()
  const contentWidth = theme.rem(theme.maxContentWidthRem)
  const wide = window.width > contentWidth
  if (!held) return null
  return (
    <Modal
      visible={visible}
      transparent={wide}
      animationType={reduced ? 'fade' : 'slide'}
      onRequestClose={onBack}
      onDismiss={onLeft}
    >
      <SafeAreaProvider
        initialMetrics={
          initialWindowMetrics ?? {
            frame: { x: 0, y: 0, width: 0, height: 0 },
            insets: { top: 0, bottom: 0, left: 0, right: 0 }
          }
        }
      >
        <View
          style={
            Platform.OS === 'web'
              ? { height: '100dvh', width: '100%' }
              : { flex: 1 }
          }
        >
          <SceneArea style={wide ? styles.backdropArea : styles.scene}>
            {wide && (
              <Pressable
                accessibilityLabel={`Dismiss ${name}`}
                disabled={busy}
                onPress={onDismiss}
                style={styles.backdrop}
              />
            )}
            <View
              testID={`${name} panel`}
              style={
                wide ? [styles.panel, { width: contentWidth }] : styles.fill
              }
            >
              {children}
            </View>
          </SceneArea>
        </View>
      </SafeAreaProvider>
    </Modal>
  )
}

/** What a search has found, as `PersonSearch` draws it. */
export interface PeopleFound<T> {
  rows: readonly T[]
  /** The answer is on its way, with nothing shown yet. */
  loading: boolean
  /** Why it failed; rows already shown stay. */
  error?: string
  /** The server cannot be reached, so nothing is asked. */
  offline: boolean
  /** The search the rows answer. */
  query: string
  retry: () => void
}

/**
 * What the scene holds: its title and Cancel, Search's own field
 * (`SearchField`) at the top in a browser and docked at the bottom on a phone
 * or tablet, riding the keyboard (`SearchFieldDock`), and the people found; a
 * drag of the list puts the keyboard away. The spinner, the people, nobody
 * and a failure cross-fade, and so do the list and a `form` that takes its
 * place, with the title.
 */
export function PersonSearch<T>({
  title,
  busy = false,
  onCancel,
  query,
  onQuery,
  found,
  keyOf,
  renderItem,
  extraData,
  listStyle,
  none,
  footer,
  onEndReached,
  form,
  notice
}: {
  title: string
  busy?: boolean
  onCancel: () => void
  query: string
  onQuery: (query: string) => void
  found: PeopleFound<T>
  keyOf: (item: T) => string
  renderItem: (item: T) => React.ReactElement
  /** What a row reads besides its item. */
  extraData?: unknown
  /** The people's own style: a fade as one of them goes. */
  listStyle?: AnimatedStyle<ViewStyle>
  /** Said when nothing is typed and there is nobody. */
  none: string
  /** After the last person: the next page's spinner, or that there are more. */
  footer?: React.ReactNode
  onEndReached?: () => void
  /** Takes the list's place, for somebody chosen from it. */
  form?: React.ReactElement
  /** What an add from the list came to, over it. */
  notice?: SuccessNotice
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const window = useWindowDimensions()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const top = searchFieldOnTop()
  const { rows, loading, error, offline } = found
  const state = offline
    ? 'offline'
    : rows.length > 0
      ? `people ${found.query}`
      : loading
        ? 'loading'
        : error != null
          ? 'failed'
          : `nobody ${found.query}`
  const clearance = !top && <InsetClearance dockHeight={dockHeight} />
  // As Search's list: a drag puts the keyboard away through the keyboard
  // controller, whose dismissal the dock follows; iOS insets the list by the
  // keyboard. On the web this is a DOM list, which has no keyboard to keep.
  const scrolls = top
    ? {}
    : {
        keyboardShouldPersistTaps: 'handled' as const,
        onScrollBeginDrag: dismissKeyboard,
        automaticallyAdjustKeyboardInsets: true
      }
  const line = (message: string, alert = false): React.ReactElement => (
    <Text accessibilityRole={alert ? 'alert' : undefined} style={styles.line}>
      {message}
    </Text>
  )
  let body: React.ReactElement
  if (!offline && rows.length > 0)
    body = (
      <LegendList
        data={rows}
        keyExtractor={keyOf}
        renderItem={({ item }: { item: T }) => renderItem(item)}
        extraData={extraData}
        // A row closed as somebody is added never comes back as another's.
        recycleItems={false}
        estimatedItemSize={72}
        // Rows draw before the list has measured itself.
        estimatedListSize={{ height: window.height, width: window.width }}
        ListFooterComponent={
          <>
            {footer}
            {clearance}
          </>
        }
        onEndReached={onEndReached}
        {...scrolls}
        style={styles.fill}
      />
    )
  else
    body = (
      <ScrollView style={styles.fill} {...scrolls}>
        {offline ? (
          line('Searching needs a connection.')
        ) : loading ? (
          <ActivityIndicator
            testID="Candidates loading"
            color={theme.activeColor}
            style={styles.loading}
          />
        ) : error != null ? (
          <View>
            {line(error, true)}
            <Button
              label="Retry"
              accessibilityLabel="Retry"
              onPress={() => {
                found.retry()
              }}
            />
          </View>
        ) : (
          line(found.query === '' ? none : `No players match “${found.query}”.`)
        )}
        {clearance}
      </ScrollView>
    )
  const field = (
    <SearchField
      testID="Player search field"
      placeholder="Search players"
      value={query}
      onChangeText={onQuery}
      disabled={offline}
      autoCapitalize="words"
    />
  )
  return (
    <View style={styles.fill}>
      <View style={styles.header}>
        <InPlaceFade id={title} style={styles.fill}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
        </InPlaceFade>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          disabled={busy}
          onPress={onCancel}
          style={styles.cancel}
        >
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
      </View>
      <InPlaceFade id={form == null ? 'search' : 'form'} fill>
        {form ?? (
          <View style={styles.body}>
            {top && <View style={styles.topField}>{field}</View>}
            <Animated.View
              testID="Candidate list"
              style={[styles.fill, listStyle]}
            >
              <InPlaceFade id={state} fill>
                {body}
              </InPlaceFade>
            </Animated.View>
            {!top && (
              <InsetDock
                active
                side={{ left: theme.rem(1), right: theme.rem(1) }}
                field={field}
                onHeight={setDockHeight}
              />
            )}
          </View>
        )}
      </InPlaceFade>
      <SuccessToast
        notice={notice}
        clear={top ? 0 : dockHeight + SEARCH_FIELD_GAP}
      />
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  backdropArea: { flex: 1 },
  backdrop: {
    position: 'absolute' as const,
    inset: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  fill: { flex: 1 },
  /** The content column's width, centred, as a sheet risen from below. */
  panel: {
    flex: 1,
    alignSelf: 'center' as const,
    marginTop: theme.rem(1.5),
    overflow: 'hidden' as const,
    backgroundColor: theme.backgroundColor,
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem)
  },
  header: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    paddingHorizontal: theme.rem(1),
    paddingTop: theme.rem(0.75),
    paddingBottom: theme.rem(0.5),
    gap: theme.rem(0.75)
  },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  cancel: {
    minHeight: 44,
    paddingHorizontal: 10,
    justifyContent: 'center' as const
  },
  cancelText: { fontFamily: theme.semiBoldTextFont, color: theme.dangerColor },
  body: { flex: 1, paddingHorizontal: theme.rem(1) },
  topField: { paddingTop: theme.rem(0.25), paddingBottom: theme.rem(1) },
  loading: { paddingVertical: 24 },
  line: {
    paddingVertical: 24,
    paddingHorizontal: 12,
    textAlign: 'center' as const,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
