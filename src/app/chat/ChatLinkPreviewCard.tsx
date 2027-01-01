import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Image, Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { base64 } from 'rfc4648'

import type { AttachmentRef } from '../../common/chatContent'
import type { ChatLinkPreview } from '../../common/chatLinkPreview'
import { ButtonIcon } from '../components/ButtonIcon'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import type { MessagePressGesture } from './chatInteractionModel'
import { chatLinkInteraction } from './ChatMessageText'
import { eased } from './chatMotion'
import { ChatSlide } from './ChatSlide'

/** The picture's box, and the gap between it and the words. */
const PICTURE = { width: 64, height: 56 }
const GAP = 8
/** The card's padding, and its line at the start. */
const PADDING = 8
const LINE = 3
const DISMISS_PADDING = 6

interface Props {
  preview: ChatLinkPreview
  onOpen?: (address: string) => void
  address?: string
  gesture?: MessagePressGesture
  onDismiss?: () => void
  loadThumbnail?: (
    ref: AttachmentRef,
    signal: AbortSignal
  ) => Promise<Uint8Array>
}

interface Picture {
  ref: AttachmentRef
  uri: string
}

/** A picture that fades in over its box, and any before it, once loaded. */
function LoadedPicture(props: {
  picture: Picture
  testID: string
  onShown: (picture: Picture) => void
}): React.ReactElement {
  const { picture, onShown } = props
  const opacity = useSharedValue(0)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const shown = useCallback(() => {
    onShown(picture)
  }, [onShown, picture])
  return (
    <Animated.View style={[StyleSheet.absoluteFill, animated]}>
      <Image
        testID={props.testID}
        accessibilityIgnoresInvertColors
        source={{ uri: picture.uri }}
        onLoad={() => {
          opacity.value = withTiming(1, eased(180), done => {
            if (done === true) scheduleOnRN(shown)
          })
        }}
        style={{ width: '100%', height: '100%', borderRadius: 6 }}
      />
    </Animated.View>
  )
}

/**
 * A page's words, with its picture before them. A picture that comes after
 * the words opens a slot for itself, and the words move over with it.
 */
export function ChatLinkPreviewCard({
  preview,
  onOpen,
  address,
  gesture,
  onDismiss,
  loadThumbnail
}: Props): React.ReactElement {
  const theme = useTheme()
  const reduced = useMotionPreference(true)
  // The newest last: one stays drawn until the next has loaded over it, and
  // the last until its slot has closed.
  const [pictures, setPictures] = useState<Picture[]>([])
  const ref = preview.thumbnail
  useEffect(() => {
    if (ref == null || loadThumbnail == null) return
    const controller = new AbortController()
    loadThumbnail(ref, controller.signal)
      .then(bytes => {
        if (controller.signal.aborted) return
        const uri =
          'data:' + ref.contentType + ';base64,' + base64.stringify(bytes)
        setPictures(before => [...before, { ref, uri }])
      })
      .catch(() => {})
    return () => {
      controller.abort()
    }
  }, [ref, loadThumbnail])
  const covered = useCallback((picture: Picture) => {
    setPictures(all => {
      const at = all.indexOf(picture)
      return at > 0 ? all.slice(at) : all
    })
  }, [])
  const has = ref != null
  const visibleImage = pictures.some(picture => picture.ref === ref)
  const slot = useSharedValue(has ? PICTURE.width + GAP : 0)
  const slotStyle = useAnimatedStyle(() => ({ width: slot.value }))
  const had = useRef(has)
  const clear = useCallback(() => {
    if (!had.current) setPictures([])
  }, [])
  useLayoutEffect(() => {
    if (had.current === has) return
    had.current = has
    const width = has ? PICTURE.width + GAP : 0
    slot.value = withTiming(width, eased(reduced ? 0 : 220), done => {
      if (done === true) scheduleOnRN(clear)
    })
  }, [has, reduced, slot, clear])
  // In a draft the card is as wide as the composer, so the words' width
  // beside an open slot is known, and they wrap to it from the first render.
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const [cardWidth, setCardWidth] = useState<number>()
  const wordsWidth =
    onDismiss == null || cardWidth == null || !has
      ? undefined
      : cardWidth -
        2 * PADDING -
        LINE -
        (theme.rem(1) + 2 * DISMISS_PADDING + GAP) -
        (PICTURE.width + GAP)
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Animated.View
        testID="chat-preview-slot"
        accessible={false}
        style={[{ overflow: 'hidden' }, slotStyle]}
      >
        <View style={has || pictures.length > 0 ? PICTURE : undefined}>
          {pictures.map(picture => (
            <LoadedPicture
              key={picture.uri}
              picture={picture}
              onShown={covered}
              testID={
                onDismiss != null
                  ? 'chat-draft-preview-thumbnail'
                  : 'chat-message-preview-thumbnail'
              }
            />
          ))}
        </View>
      </Animated.View>
      <View style={{ flexShrink: 1, maxWidth: wordsWidth }}>
        <ChatSlide container={card} vertical>
          <Text
            numberOfLines={1}
            style={{
              color: theme.secondaryTextColor,
              fontFamily: theme.regularTextFont,
              fontSize: 12
            }}
          >
            {preview.siteName}
          </Text>
        </ChatSlide>
        {preview.title !== '' && (
          <ChatSlide container={card} vertical>
            <Text
              numberOfLines={2}
              style={{
                color: theme.primaryTextColor,
                fontFamily: theme.semiBoldTextFont,
                fontWeight: '600'
              }}
            >
              {preview.title}
            </Text>
          </ChatSlide>
        )}
        {preview.description !== '' && (
          <ChatSlide container={card} vertical>
            <Text
              numberOfLines={2}
              style={{
                color: theme.secondaryTextColor,
                fontFamily: theme.regularTextFont
              }}
            >
              {preview.description}
            </Text>
          </ChatSlide>
        )}
      </View>
    </View>
  )
  return (
    <View
      ref={card}
      testID="chat-link-preview"
      onLayout={event => {
        if (onDismiss != null) setCardWidth(event.nativeEvent.layout.width)
      }}
      style={{
        padding: PADDING,
        borderStartWidth: LINE,
        borderColor: theme.secondaryTextColor,
        flexDirection: 'row',
        alignItems: 'center',
        gap: GAP
      }}
    >
      {onOpen != null && address != null ? (
        <Pressable
          {...chatLinkInteraction(address, onOpen, gesture)}
          testID={visibleImage ? 'chat-open-preview-with-thumbnail' : undefined}
          style={{ flexShrink: 1 }}
        >
          {body}
        </Pressable>
      ) : (
        <View style={{ flexShrink: 1 }}>{body}</View>
      )}
      {onDismiss != null && (
        <ChatSlide container={card} vertical style={{ marginStart: 'auto' }}>
          <Pressable
            testID="chat-dismiss-link-preview"
            accessibilityRole="button"
            accessibilityLabel={lstrings.chat_remove_link_preview}
            onPress={onDismiss}
            hitSlop={8}
            style={{ padding: DISMISS_PADDING }}
          >
            <ButtonIcon
              name="close"
              size={1}
              color={theme.secondaryTextColor}
            />
          </Pressable>
        </ChatSlide>
      )}
    </View>
  )
}
