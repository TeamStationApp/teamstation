import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Dimensions,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  type TextInput,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { ChatOverlayPortal } from '../chat/ChatOverlayHost'
import { bindPopupKeys } from '../chat/chatWebInteractions'
import { TextField } from '../components'
import { CrossFade } from '../components/CrossFade'
import { GrowPresence } from '../components/GrowPresence'
import { useHeaderSlot } from '../components/headerSlot'
import { PersonSearchRow } from '../components/PersonSearchRow'
import { EASE_OUT } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { Swapped } from '../components/Swapped'
import { useHardwareBack } from '../hooks/useHardwareBack'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface SelectedAccount {
  userId: string
  displayName: string
  avatarUrl?: string | null
  affiliations?: string
}
interface Place {
  x: number
  y: number
  width: number
  height: number
}
interface Results {
  /** The field as they opened, and how far the page had scrolled then. */
  from: Place & { scrolled: number }
  /** The field as it was last measured. */
  at: Place
}

const FAILED = 'Accounts could not load. Type again to retry.'
/** How long after a page's last scroll its results look where the field is. */
const SETTLE_MS = 120
/** The field and the scroll are read a moment apart: this far off is the same. */
const NEAR = 1
const MOVE = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const FIT = { ...MOVE, duration: 220 }
/** The middle of the field's foot. */
const FOOT = ['50%', 0] as const

const same = (a: Place, b: Place): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

export const PeopleAccountSearch = memo(function PeopleAccountSearch({
  client,
  group,
  selected,
  onChange,
  disabled,
  scrolled
}: {
  client: TeamStationClient
  group: GroupRef
  selected: SelectedAccount[]
  onChange: (accounts: SelectedAccount[]) => void
  disabled: boolean
  /** How far the page around it has scrolled: its results go with it. */
  scrolled: SharedValue<number>
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { headerHeight } = useHeaderSlot()
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<SelectedAccount[]>([])
  const [status, setStatus] = useState('')
  const [results, setResults] = useState<Results>()
  /** Whether the panel is drawn: open, or on its way out. */
  const [drawn, setDrawn] = useState(false)
  const [keyboardTop, setKeyboardTop] = useState<number | undefined>(
    () => Keyboard.metrics?.()?.screenY
  )
  const field = useRef<React.ComponentRef<typeof View>>(null)
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const list = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const begin = useLatestRequest()
  const viewport = useWindowDimensions()
  const isOpen = results != null
  // What the native callbacks below read, which outlive a render.
  const live = useRef({ isOpen, drawn, foot: 0 })
  live.current.isOpen = isOpen
  live.current.drawn = drawn
  live.current.foot = Math.min(viewport.height, keyboardTop ?? viewport.height)
  /** Where the panel was last put, for one on its way out to turn back to. */
  const last = useRef<Results>(undefined)
  /** To open once the panel has gone from another place. */
  const next = useRef<Results>(undefined)
  /** How far the panel stands from `from`, less the page's scroll. */
  const shift = useSharedValue(0)
  const shifted = useRef(0)
  /** Whether the panel has been drawn open since the last one had gone. */
  const stood = useRef(false)
  const open = useSharedValue(false)
  const settling = useSharedValue(0)

  const show = useCallback(
    (to: Results) => {
      if (last.current?.from !== to.from) {
        shifted.current = 0
        shift.value = 0
      }
      last.current = to
      live.current.isOpen = true
      setDrawn(true)
      setResults(old =>
        old?.from === to.from && same(old.at, to.at) ? old : to
      )
    },
    [shift]
  )
  /** The field is at `at`: opens the results there, or takes them along. */
  const place = useCallback(
    (at: Place) => {
      const now = scrolled.value
      const { current: old } = last
      if (old != null && live.current.drawn) {
        const off =
          at.y +
          at.height -
          (old.from.y + old.from.height) -
          (old.from.scrolled - now) -
          shifted.current
        const beside =
          Math.abs(at.x - old.from.x) > NEAR ||
          Math.abs(at.width - old.from.width) > NEAR
        if (!live.current.isOpen && (beside || Math.abs(off) > NEAR)) {
          next.current = { from: { ...at, scrolled: now }, at }
          return
        }
        if (!beside) {
          if (Math.abs(off) > NEAR) {
            shifted.current += off
            shift.value = withTiming(shifted.current, MOVE)
          }
          show({ from: old.from, at })
          return
        }
      }
      show({ from: { ...at, scrolled: now }, at })
    },
    [scrolled, shift, show]
  )
  const close = useCallback(() => {
    begin()
    next.current = undefined
    // At once: what is told of a keyboard or a scroll before the next render
    // would open them again.
    live.current.isOpen = false
    setResults(undefined)
    // Opened and closed with no render between, there is no panel to go, and
    // so none to say that it has.
    if (!stood.current) {
      last.current = undefined
      setDrawn(false)
    }
  }, [begin])

  useLayoutEffect(() => {
    open.value = isOpen
    if (isOpen) stood.current = true
  }, [isOpen, open])
  const settled = useCallback(() => {
    if (!live.current.isOpen) return
    if (Platform.OS !== 'web' && input.current?.isFocused() !== true) {
      close()
      return
    }
    // Its box alone: the page brings that clear, with its label left behind
    // the header where there is no room for both.
    input.current?.measureInWindow((_x, top, _width, tall) => {
      if (!live.current.isOpen) return
      if (top < headerHeight - NEAR || top + tall > live.current.foot + NEAR) {
        close()
        return
      }
      field.current?.measureInWindow((x, y, width, height) => {
        if (live.current.isOpen) place({ x, y, width, height })
      })
    })
  }, [close, headerHeight, place])
  const gone = useCallback(() => {
    stood.current = false
    // Opened again since, with no render yet to tell the panel.
    if (live.current.isOpen) return
    const { current: to } = next
    next.current = undefined
    last.current = undefined
    if (to == null) {
      setDrawn(false)
      return
    }
    show(to)
    // The page may have scrolled while they waited, with nothing open to hear.
    settled()
  }, [settled, show])
  useAnimatedReaction(
    () => scrolled.value,
    (now, before) => {
      if (before == null || now === before || !open.value) return
      settling.value = 0
      settling.value = withDelay(
        SETTLE_MS,
        withTiming(1, { ...MOVE, duration: 0 }, done => {
          if (done === true) scheduleOnRN(settled)
        }),
        ReduceMotion.Never
      )
    },
    [settled]
  )
  const fromScroll = results?.from.scrolled ?? last.current?.from.scrolled ?? 0
  const riding = useAnimatedStyle(
    () => ({
      transform: [{ translateY: fromScroll - scrolled.value + shift.value }]
    }),
    [fromScroll]
  )

  useEffect(() => {
    close()
    setQuery('')
    setRows([])
  }, [group.kind, group.id, client, close])
  useEffect(() => {
    if (disabled) close()
  }, [disabled, close])
  useEffect(() => {
    if (!isOpen) return
    return bindPopupKeys(field.current, close, false)
  }, [isOpen, close])
  const back = useCallback(() => {
    close()
    return true
  }, [close])
  useHardwareBack(isOpen, back)
  /** The keyboard went and left the field in focus: a tap brings it back. */
  const awaited = useRef(false)
  const again = useRef<() => void>(() => undefined)
  useEffect(() => {
    // The portal is outside keyboard avoidance. Keep its available height even
    // when the keyboard opened before the first query. A frame change keeps
    // open results, moved to the field: iOS changes the frame after a typed
    // key, when the keyboard's suggestion strip updates.
    const shown = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow',
      event => {
        const top = event.endCoordinates.screenY
        setKeyboardTop(top)
        // iOS tells of a keyboard going down here too, at the window's foot.
        if (awaited.current && top < Dimensions.get('window').height) {
          awaited.current = false
          if (input.current?.isFocused() === true) again.current()
          return
        }
        field.current?.measureInWindow((x, y, width, height) => {
          if (live.current.isOpen) place({ x, y, width, height })
        })
      }
    )
    const hidden = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setKeyboardTop(undefined)
        awaited.current = input.current?.isFocused() === true
        close()
      }
    )
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [close, place])
  useEffect(close, [viewport.width, viewport.height, close])
  const search = (value: string): void => {
    // iOS gives a field's text again some time after its last key. Its results
    // stay as they are: a tap on an account would be lost to the message.
    if (value === query && isOpen && status !== FAILED) return
    setQuery(value)
    setRows([])
    setStatus('Searching…')
    if (value.trim() === '' || disabled) {
      close()
      return
    }
    const current = begin()
    // The next accounts are read from the first.
    list.current?.scrollTo({ y: 0, animated: false })
    field.current?.measureInWindow((x, y, width, height) => {
      if (current()) place({ x, y, width, height })
    })
    client
      .searchPeopleAccounts(
        group,
        value,
        selected.map(row => row.userId)
      )
      .then(
        result => {
          if (!current()) return
          setRows(
            result.filter(
              row => !selected.some(item => item.userId === row.userId)
            )
          )
          setStatus('')
        },
        () => {
          if (current()) {
            setRows([])
            setStatus(FAILED)
          }
        }
      )
  }
  again.current = () => {
    if (query !== '') search(query)
  }
  // From the field's foot to a little above the keyboard. It stands at once in
  // a panel that opens, and eases when the field or the keyboard has moved.
  const most =
    results == null
      ? undefined
      : Math.max(0, live.current.foot - results.at.y - results.at.height - 12)
  const from = results?.from
  const tallest = useSharedValue(0)
  const fittedTo = useRef<Results['from']>(undefined)
  useLayoutEffect(() => {
    if (most == null || from == null) return
    tallest.value = fittedTo.current === from ? withTiming(most, FIT) : most
    fittedTo.current = from
  }, [most, from, tallest])
  const fitted = useAnimatedStyle(() => ({ maxHeight: tallest.value }))
  // While it goes the panel is drawn as it last was (`GrowPresence`).
  const at = results?.at
  return (
    <>
      <View ref={field} collapsable={false}>
        <TextField
          label="Search users"
          placeholder="Search users."
          leadingIcon="search"
          value={query}
          onChangeText={search}
          inputRef={input}
          onFocus={() => {
            awaited.current = false
            if (query !== '') search(query)
          }}
          disabled={disabled}
          maxLength={100}
        />
      </View>
      <Reveal shown={selected.length > 0} resizes>
        <CrossFade
          of={selected.map(({ userId }) => userId).join(' ')}
          style={styles.pills}
        >
          {selected.map(row => (
            <Pressable
              key={row.userId}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${row.displayName}`}
              disabled={disabled}
              style={styles.pillTarget}
              onPress={() => {
                close()
                onChange(selected.filter(item => item.userId !== row.userId))
              }}
            >
              <View style={styles.pill}>
                <Text style={styles.name}>{row.displayName} ×</Text>
              </View>
            </Pressable>
          ))}
        </CrossFade>
      </Reveal>
      {drawn && (
        <ChatOverlayPortal modal={false}>
          <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
            {at != null && (
              <>
                {/* Leave the search field interactive while covering the rest of the page. */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close account results"
                  style={[styles.backdrop, { top: 0, height: at.y }]}
                  onPress={close}
                />
                <Pressable
                  accessibilityLabel="Close account results"
                  style={[
                    styles.backdrop,
                    { top: at.y + at.height, bottom: 0 }
                  ]}
                  onPress={close}
                />
                <Pressable
                  style={{
                    position: 'absolute',
                    top: at.y,
                    height: at.height,
                    left: 0,
                    width: at.x
                  }}
                  onPress={close}
                />
                <Pressable
                  style={{
                    position: 'absolute',
                    top: at.y,
                    height: at.height,
                    left: at.x + at.width,
                    right: 0
                  }}
                  onPress={close}
                />
              </>
            )}
            {/* Its field goes behind the header as the page scrolls, and so does the panel. */}
            <View
              pointerEvents="box-none"
              style={[styles.underHeader, { top: headerHeight }]}
            >
              <Animated.View
                pointerEvents="box-none"
                style={[
                  StyleSheet.absoluteFill,
                  { top: -headerHeight },
                  riding
                ]}
              >
                <GrowPresence
                  testID="account-search-results"
                  shown={isOpen}
                  origin={FOOT}
                  onGone={gone}
                  style={
                    results != null && {
                      position: 'absolute',
                      top: results.from.y + results.from.height,
                      left: results.from.x,
                      width: results.from.width
                    }
                  }
                  contentStyle={[styles.results, fitted]}
                >
                  <ScrollView ref={list} keyboardShouldPersistTaps="always">
                    <Swapped
                      swapKey={
                        status !== ''
                          ? status
                          : rows.map(({ userId }) => userId).join(' ')
                      }
                    >
                      {status !== '' ? (
                        <Text style={styles.message}>{status}</Text>
                      ) : rows.length === 0 ? (
                        <Text style={styles.message}>No accounts match</Text>
                      ) : (
                        rows.map(row => (
                          <PersonSearchRow
                            key={row.userId}
                            userId={row.userId}
                            name={row.displayName}
                            avatarUrl={row.avatarUrl}
                            affiliations={row.affiliations}
                            accessibilityLabel={`Select ${row.displayName}`}
                            onPress={() => {
                              close()
                              setQuery('')
                              onChange([...selected, row])
                            }}
                          />
                        ))
                      )}
                    </Swapped>
                  </ScrollView>
                </GrowPresence>
              </Animated.View>
            </View>
          </View>
        </ChatOverlayPortal>
      )}
    </>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  pills: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: theme.rem(0.5)
  },
  pillTarget: {
    minHeight: 48,
    justifyContent: 'center' as const,
    maxWidth: '100%' as const
  },
  pill: {
    minHeight: 32,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 6,
    backgroundColor: theme.pillBackground
  },
  name: { color: theme.primaryTextColor, fontSize: theme.rem(1) },
  underHeader: {
    position: 'absolute' as const,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'hidden' as const
  },
  backdrop: { position: 'absolute' as const, left: 0, right: 0 },
  results: {
    backgroundColor: theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.secondaryTextColor,
    borderRadius: 8,
    overflow: 'hidden' as const,
    elevation: 8
  },
  message: { minHeight: 48, padding: 16, color: theme.secondaryTextColor }
}))
