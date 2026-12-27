import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { Reveal, useLeaving } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import type { ChatFileOps } from './AttachmentView'
import type { StagedFile } from './chatFileTypes'
import { ChatMediaTile } from './ChatMediaTile'
import { eased, useSlide } from './chatMotion'
import { ChatSlide } from './ChatSlide'
import { isFinePointer } from './chatWebInteractions'
import { mediaTileSide } from './mediaTileLayout'
import { ToneIcon } from './ToneIcon'
import { useDraftPreview } from './useDraftPreview'
import type { Preparation } from './usePreparations'

type HostView = React.ComponentRef<typeof View>

/** What a tile of the tray stands for: a staged file, or one on its way. */
interface TrayItem {
  key: string
  file?: StagedFile
  preparation?: Preparation
}

const keyOf = (item: TrayItem): string => item.key
const pickOf = (item: TrayItem): number => parseInt(item.key, 10)

/**
 * A draft's files and those being prepared, in the order they were picked. The
 * first file of a pick takes over the tile its pick was prepared in.
 */
export function trayItems(
  staged: readonly StagedFile[],
  preparations: readonly Preparation[]
): TrayItem[] {
  const items: TrayItem[] = staged.map(file => ({ key: file.stagedId, file }))
  for (const preparation of preparations) {
    const item = { key: `${preparation.id}:0`, preparation }
    const later = items.findIndex(other => pickOf(other) > preparation.id)
    items.splice(later < 0 ? items.length : later, 0, item)
  }
  return items
}

/** Longer than a phone takes to scroll to the end. */
const SCROLLED_MS = 600
/** Longer than a tile takes to fade, and those after it to slide over. */
const MOVED_MS = 300

/**
 * Where an overflowing tray is scrolled to. A tile that comes brings the end
 * into sight. As one goes there, the content keeps its width until the offset
 * has eased back to where the shorter content ends. With Reduce Motion on, the
 * tiles fade out where they are and in at their new place.
 */
function useTrayScroll(tray: {
  /** Its tiles, and whether the add tile is one of them. */
  keys: readonly string[]
  adds: boolean
  side: number
  gap: number
}): {
  props: React.ComponentProps<typeof ScrollView>
  /** For the view that is as wide as there is room. */
  handleRoom: (event: LayoutChangeEvent) => void
  /** How wide the tiles are, those on their way out included. */
  filled: number
  /** The least its content is wide. */
  held: number | undefined
  /** For the view around its tiles. */
  style: ReturnType<typeof useAnimatedStyle>
} {
  const { keys, adds, side, gap } = tray
  const reduced = useMotionPreference(true)
  const list = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const at = useRef({ offset: 0, room: 0 })
  const count = keys.length + (adds ? 1 : 0)
  const width = Math.max(0, count * (side + gap) - gap)
  const [drawn, setDrawn] = useState({ keys, width })
  const [held, setHeld] = useState<number>()
  const [was, setWas] = useState(0)
  // Reads where it is scrolled to in the render that would cut it short.
  if (drawn.keys !== keys || drawn.width !== width) {
    setDrawn({ keys, width })
    const { offset, room } = at.current
    const short = room > 0 && offset + room > width + 0.5
    setHeld(short && width < drawn.width ? offset + room : undefined)
    setWas(drawn.width)
  }
  const wider = was > width
  useEffect(() => {
    if (!wider) return
    const timer = setTimeout(() => {
      setWas(0)
    }, MOVED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [wider, was])
  const ease = useEasedScroll(list, at)
  const seen = useSharedValue(1)
  const style = useAnimatedStyle(() => ({ opacity: seen.value }))
  const place = useCallback(
    (x: number): void => {
      setHeld(undefined)
      list.current?.scrollTo({ x, animated: false })
      seen.value = withTiming(1, eased(75))
    },
    [seen]
  )
  const scrollTo = useCallback(
    (x: number): void => {
      if (!reduced) {
        ease(x)
        return
      }
      seen.value = withTiming(0, eased(75), done => {
        if (done === true) scheduleOnRN(place, x)
      })
    },
    [reduced, ease, seen, place]
  )
  const last = useRef({ keys, width })
  const ends = useRef(false)
  useEffect(() => {
    const before = last.current
    last.current = { keys, width }
    if (before.keys === keys && before.width === width) return
    const came = keys.some(key => !before.keys.includes(key))
    const { offset, room } = at.current
    if (came && before.keys.length > 0) {
      if (room <= 0 || width <= room) return
      // A phone may only be told of the content's new width after this.
      ends.current = Platform.OS !== 'web' && !reduced
      scrollTo(width - room)
    } else if (offset + room > width + 0.5) scrollTo(Math.max(0, width - room))
  }, [keys, width, reduced, scrollTo])
  useEffect(() => {
    if (held == null) return
    const timer = setTimeout(() => {
      setHeld(undefined)
    }, SCROLLED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [held])
  return {
    held,
    filled: Math.max(width, was),
    style,
    handleRoom: event => {
      at.current.room = event.nativeEvent.layout.width
    },
    props: {
      ref: list,
      onContentSizeChange: () => {
        if (!ends.current) return
        ends.current = false
        list.current?.scrollToEnd({ animated: true })
      },
      scrollEventThrottle: 16,
      onScrollBeginDrag: () => {
        ends.current = false
      },
      onScroll: event => {
        const { x } = event.nativeEvent.contentOffset
        at.current.offset = x
        if (held != null && x <= Math.max(0, width - at.current.room) + 1)
          setHeld(undefined)
      }
    }
  }
}

/**
 * Scrolls a row to a place, at the pace of the tiles that slide in it. The
 * phones ease a scroll themselves; a browser may be set to jump.
 */
function useEasedScroll(
  list: React.RefObject<React.ComponentRef<typeof ScrollView> | null>,
  at: React.RefObject<{ offset: number }>
): (x: number) => void {
  const offset = useSharedValue(0)
  const easing = useRef(false)
  const step = useCallback(
    (x: number): void => {
      if (easing.current) list.current?.scrollTo({ x, animated: false })
    },
    [list]
  )
  const done = useCallback((): void => {
    easing.current = false
  }, [])
  useAnimatedReaction(
    () => offset.value,
    (x, before) => {
      if (before != null && x !== before) scheduleOnRN(step, x)
    }
  )
  return useCallback(
    x => {
      if (Platform.OS !== 'web') {
        list.current?.scrollTo({ x, animated: true })
        return
      }
      easing.current = true
      offset.value = at.current.offset
      offset.value = withTiming(x, eased(220), finished => {
        if (finished === true) scheduleOnRN(done)
      })
    },
    [list, at, offset, done]
  )
}

export interface AttachmentTrayProps {
  attachments: StagedFile[]
  preparations: readonly Preparation[]
  files: Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>
  onRemove: (index: number) => void
  /** Whether one more may be added at all: the add tile is there. */
  adds: boolean
  /** Whether it may be added now. */
  canAdd: boolean
  /** Whether what it opens is open. */
  choosing: boolean
  /** Drawn as if it could add, though it takes no press: covered. */
  looksAble: boolean
  onAdd: () => void
  addRef: React.RefObject<HostView | null>
  onScrolled?: () => void
}

/**
 * The files of a draft as a row of square tiles, with one to add more at its
 * end, which scrolls sideways once they are wider than the composer.
 */
export function AttachmentTray(props: AttachmentTrayProps): React.ReactElement {
  const { attachments, preparations, adds } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { width: windowWidth } = useWindowDimensions()
  const side = mediaTileSide({ windowWidth, finePointer: isFinePointer() })
  const items = useMemo(
    () => trayItems(attachments, preparations),
    [attachments, preparations]
  )
  const names = items.map(keyOf).join(' ')
  const keys = useMemo(() => (names === '' ? [] : names.split(' ')), [names])
  const tiles = useLeaving(items, keyOf)
  const slide = useSlide(`${names} ${String(adds)}`)
  const row = useRef<HostView>(null)
  const scroll = useTrayScroll({
    keys,
    adds,
    side,
    gap: theme.rem(theme.spaceSmRem)
  })
  // Tiles that come with their tray come as part of it, and a restored
  // draft's stand at once.
  const stood = useRef(false)
  useEffect(() => {
    stood.current = items.length > 0
  })
  const { onScroll } = scroll.props
  const list = (
    <ScrollView
      {...scroll.props}
      onScroll={event => {
        onScroll?.(event)
        props.onScrolled?.()
      }}
      testID="chat-attachment-tray"
      // Beside its tiles, a message under it can be pressed.
      pointerEvents={Platform.OS === 'web' ? 'box-none' : undefined}
      // A phone's list takes each touch within it: there it is no wider than
      // its tiles.
      style={Platform.OS !== 'web' && [styles.filled, { width: scroll.filled }]}
      horizontal
      // An iPhone would pull tiles that all fit out of so narrow a list.
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ minWidth: scroll.held }}
    >
      <Animated.View ref={row} style={[styles.row, scroll.style]}>
        {tiles.entries.map(({ key, item, shown, fresh }) => (
          <Reveal
            brisk
            key={key}
            still
            shown={shown}
            appear={fresh && stood.current}
            layout={slide}
            onGone={() => {
              tiles.gone(key)
            }}
          >
            <Place row={row}>
              <TrayTile
                item={item}
                side={side}
                files={props.files}
                onRemove={() => {
                  if (item.file != null)
                    props.onRemove(attachments.indexOf(item.file))
                }}
              />
            </Place>
          </Reveal>
        ))}
        <Reveal
          brisk
          key="add"
          still
          shown={adds}
          appear={stood.current}
          layout={slide}
        >
          <Place row={row}>
            <Pressable
              ref={props.addRef}
              accessibilityRole="button"
              testID="chat-add-tile"
              accessibilityLabel={lstrings.chat_add_attachment}
              accessibilityState={{
                disabled: !props.canAdd,
                expanded: props.choosing
              }}
              disabled={!props.canAdd}
              onPress={props.onAdd}
              style={({ pressed }) => [
                styles.add,
                { width: side, height: side },
                pressed && styles.pressed
              ]}
            >
              <ToneIcon
                name="add"
                size={2}
                color={
                  props.looksAble
                    ? theme.primaryTextColor
                    : theme.tertiaryTextColor
                }
              />
            </Pressable>
          </Place>
        </Reveal>
      </Animated.View>
    </ScrollView>
  )
  return (
    <View
      testID="chat-attachment-room"
      pointerEvents="box-none"
      onLayout={scroll.handleRoom}
    >
      {list}
    </View>
  )
}

/**
 * A tile's place in the row. On the web it slides over as one before it comes
 * or goes; the phones move it through its layout (`useSlide`).
 */
function Place(props: {
  row: React.RefObject<HostView | null>
  children: React.ReactNode
}): React.ReactElement {
  if (Platform.OS !== 'web') return <>{props.children}</>
  return <ChatSlide container={props.row}>{props.children}</ChatSlide>
}

function TrayTile(props: {
  item: TrayItem
  side: number
  files: Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>
  onRemove: () => void
}): React.ReactElement {
  const { item, side, files } = props
  const { file, preparation } = item
  const uri = useDraftPreview(file, files)
  if (file == null)
    return (
      <ChatMediaTile
        testID="chat-preparing-tile"
        side={side}
        nameFill
        name={preparation?.name}
        busy={preparation?.status === 'running'}
        failed={preparation?.status === 'failed'}
        onRetry={preparation?.retry}
        remove={{
          label:
            preparation?.status === 'failed' && preparation.name != null
              ? sprintf(lstrings.chat_remove_attachment, preparation.name)
              : lstrings.chat_cancel_attachment,
          onPress: () => preparation?.cancel()
        }}
      />
    )
  return (
    <ChatMediaTile
      testID="chat-attachment-chip"
      pictureID={
        file.contentType.startsWith('video/')
          ? 'chat-video-poster'
          : 'chat-draft-photo'
      }
      side={side}
      nameFill
      kind={
        file.contentType.startsWith('image/')
          ? 'photo'
          : file.contentType.startsWith('video/')
            ? 'video'
            : 'document'
      }
      name={file.fileName}
      uri={uri}
      bytes={file.bytes.length}
      remove={{
        label: sprintf(lstrings.chat_remove_attachment, file.fileName),
        onPress: props.onRemove
      }}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: { flexDirection: 'row', gap: theme.rem(theme.spaceSmRem) },
  filled: { flexGrow: 0, maxWidth: '100%' },
  add: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: theme.defaultBorderColor,
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.rem(theme.radiusRem)
  },
  pressed: { opacity: 0.6 }
}))
