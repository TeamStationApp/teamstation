import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { AttachmentRef } from '../../common/chatContent'
import { ButtonIcon } from '../components/ButtonIcon'
import type { IconName } from '../components/Icon'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ChatCrossfade } from './ChatCrossfade'
import type { MessagePressGesture } from './chatInteractionModel'
import { placeholderSize, sizeLabel } from './chatModel'
import { eased } from './chatMotion'
import { ChatScale } from './ChatScale'
import { ChatVideo } from './ChatVideo'
import { useHeldShown, useMayHandOver } from './HeldContent'
import type { ChatScreenEngine } from './screenEngine'

/** What the attachment views need of a platform's file twin. */
export interface ChatFileOps {
  bytesUri: (
    bytes: Uint8Array,
    contentType: string,
    fileName: string
  ) => Promise<string>
  releaseUri: (uri: string) => Promise<void>
  /** Asks `may` right before it hands the bytes over, whatever came first. */
  saveFile: (
    bytes: Uint8Array,
    contentType: string,
    fileName: string,
    may?: () => boolean
  ) => Promise<void>
}

export interface AttachmentViewProps {
  attachment: AttachmentRef
  engine: Pick<ChatScreenEngine, 'openAttachment'>
  files: ChatFileOps
  /** The widest the picture may draw, in pixels. */
  maxWidth: number
  messageGesture?: MessagePressGesture
  /** A passive image snapshot; its original view alone owns the URI. */
  onPicture?: (picture: LoadedChatPicture | undefined) => void
}

export interface LoadedChatPicture {
  attachment: AttachmentRef
  uri: string
  width: number
  height: number
  valid: () => boolean
}

/** Opened bytes as a URL, released when the view goes. */
function useOpened(
  attachment: AttachmentRef,
  engine: AttachmentViewProps['engine'],
  files: ChatFileOps,
  wanted: boolean
): { uri: string | undefined; failed: boolean } {
  const [opened, setOpened] = useState<{
    attachment: AttachmentRef
    engine: AttachmentViewProps['engine']
    files: ChatFileOps
    uri: string
  }>()
  const [failed, setFailed] = useState(false)
  // The engine hands over no file that a new block list overtook on its way.
  // The chat has been read again since, and its file is asked for once more.
  const shown = useHeldShown()
  const shownNow = useRef(shown)
  shownNow.current = shown
  const loading = useRef(false)
  const overtaken = useRef(false)
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (!shown) {
      if (loading.current) overtaken.current = true
      return
    }
    if (!overtaken.current || loading.current) return
    overtaken.current = false
    setRound(value => value + 1)
  }, [shown])
  useEffect(() => {
    if (!wanted) return
    let live = true
    loading.current = true
    let made: string | undefined
    setFailed(false)
    engine
      .openAttachment(attachment)
      .then(
        async bytes =>
          await files.bytesUri(
            bytes,
            attachment.contentType,
            attachment.fileName
          )
      )
      .then(next => {
        made = next
        if (live) {
          loading.current = false
          overtaken.current = false
        }
        if (live) setOpened({ attachment, engine, files, uri: next })
        else files.releaseUri(next).catch(() => undefined)
      })
      .catch(() => {
        if (!live) return
        loading.current = false
        if (!overtaken.current) setFailed(true)
        else if (shownNow.current) {
          overtaken.current = false
          setRound(value => value + 1)
        }
      })
    return () => {
      live = false
      if (made != null) files.releaseUri(made).catch(() => undefined)
    }
  }, [attachment, engine, files, wanted, round])
  return {
    uri:
      opened?.attachment === attachment &&
      opened.engine === engine &&
      opened.files === files
        ? opened.uri
        : undefined,
    failed
  }
}

/** What fades in over what stands in its place, once it is `ready`. */
function FadesOver(props: {
  ready: boolean
  /** Once it covers what was there. */
  onCovers?: () => void
  children: React.ReactNode
}): React.ReactElement {
  const { ready, onCovers } = props
  const opacity = useSharedValue(0)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const covers = useRef(onCovers)
  covers.current = onCovers
  const covered = useCallback(() => {
    covers.current?.()
  }, [])
  useEffect(() => {
    if (!ready) return
    opacity.value = withTiming(1, eased(180), done => {
      if (done === true) scheduleOnRN(covered)
    })
  }, [ready, opacity, covered])
  return (
    <Animated.View style={[StyleSheet.absoluteFill, animated]}>
      {props.children}
    </Animated.View>
  )
}

/**
 * One attachment in a bubble. A picture shows at once as a neutral box of
 * its own proportions, then its decrypted self. A video shows its name
 * until tapped, then decrypts and plays. Any other file saves (or, on a
 * phone, goes to the share sheet) when tapped.
 */
export function AttachmentView(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, maxWidth } = props
  const shown = {
    attachment,
    engine,
    files,
    maxWidth,
    messageGesture: props.messageGesture,
    onPicture: props.onPicture
  }
  if (attachment.contentType.startsWith('image/')) {
    return <PictureAttachment {...shown} />
  }
  if (attachment.contentType.startsWith('video/')) {
    return <VideoAttachment {...shown} />
  }
  return (
    <FileAttachment
      attachment={attachment}
      engine={engine}
      files={files}
      messageGesture={props.messageGesture}
    />
  )
}

function PictureAttachment(
  props: Omit<AttachmentViewProps, 'messageGesture'>
): React.ReactElement {
  const { attachment, engine, files, maxWidth } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { uri, failed } = useOpened(attachment, engine, files, true)
  const size = placeholderSize(
    attachment.width,
    attachment.height,
    maxWidth,
    theme.rem(20)
  )
  const onPicture = props.onPicture
  const { width, height } = size
  const displayed = useRef({ attachment, uri, loaded: false })
  if (
    displayed.current.attachment !== attachment ||
    displayed.current.uri !== uri
  )
    displayed.current = { attachment, uri, loaded: false }
  const image = displayed.current
  const [ready, setReady] = useState<string>()
  useEffect(() => {
    let live = true
    if (uri != null)
      onPicture?.({
        attachment,
        uri,
        width,
        height,
        valid: () => live && image.loaded
      })
    return () => {
      live = false
      onPicture?.(undefined)
    }
  }, [attachment, uri, width, height, onPicture, image])
  return (
    <View
      style={[styles.picture, size]}
      accessibilityLabel={attachment.fileName}
    >
      <ChatScale shown={failed && uri == null} from={1} fadesIn>
        <Text style={styles.failed}>{lstrings.chat_attachment_failed}</Text>
      </ChatScale>
      {uri != null && (
        <FadesOver key={uri} ready={ready === uri}>
          <Image
            accessibilityLabel={attachment.fileName}
            source={{ uri }}
            style={size}
            resizeMode="cover"
            onLoad={() => {
              image.loaded = true
              setReady(uri)
            }}
            onError={() => {
              image.loaded = false
            }}
          />
        </FadesOver>
      )}
    </View>
  )
}

function VideoAttachment(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, maxWidth } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [wanted, setWanted] = useState(false)
  const { uri, failed } = useOpened(attachment, engine, files, wanted)
  // A video's box is 16:9 when the sender's picker said nothing of it.
  const size =
    attachment.width == null || attachment.height == null
      ? { width: maxWidth, height: Math.round((maxWidth * 9) / 16) }
      : placeholderSize(
          attachment.width,
          attachment.height,
          maxWidth,
          theme.rem(20)
        )
  const opening = wanted && !failed
  const [covered, setCovered] = useState<string>()
  // The box gives way to the player over it, each on the same timing.
  const under = useSharedValue(1)
  const box = useAnimatedStyle(() => ({ opacity: under.value }))
  const opened = uri != null
  useEffect(() => {
    under.value = opened ? withTiming(0, eased(180)) : 1
  }, [opened, under])
  return (
    <View style={size}>
      {(uri == null || covered !== uri) && (
        <Animated.View
          style={[box, opened && { pointerEvents: 'none' as const }]}
          aria-hidden={opened}
        >
          <Pressable
            {...props.messageGesture?.pressProps}
            accessibilityRole="button"
            accessibilityLabel={sprintf(
              lstrings.chat_open_attachment,
              attachment.fileName
            )}
            onPress={event => {
              if (props.messageGesture?.canOpen(event) === false) return
              setWanted(true)
            }}
            style={[styles.picture, styles.video, size]}
          >
            <BusyIcon busy={opening} name="play_circle" sizeRem={2.5} />
            <Text style={styles.name} numberOfLines={1}>
              {attachment.fileName}
            </Text>
            {/* A failure can take a second line, and the name above moves. As
                wide as the box, it keeps the words that leave in their place. */}
            <View style={styles.across}>
              <Reveal brisk resizes>
                <ChatCrossfade id={failed ? 'failed' : 'size'}>
                  <Text style={[styles.size, styles.centred]}>
                    {failed
                      ? lstrings.chat_attachment_failed
                      : sizeLabel(attachment.size)}
                  </Text>
                </ChatCrossfade>
              </Reveal>
            </View>
          </Pressable>
        </Animated.View>
      )}
      {uri != null && (
        <FadesOver
          key={uri}
          ready
          onCovers={() => {
            setCovered(uri)
          }}
        >
          <ChatVideo
            uri={uri}
            width={size.width}
            height={size.height}
            label={attachment.fileName}
          />
        </FadesOver>
      )}
    </View>
  )
}

/** An icon that crossfades into a spinner and back, in a slot of its size. */
function BusyIcon(props: {
  busy: boolean
  name: IconName
  sizeRem?: number
}): React.ReactElement {
  const { busy, name, sizeRem = 1.25 } = props
  const theme = useTheme()
  const side = theme.rem(sizeRem)
  return (
    <View
      style={{
        width: side,
        height: side,
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      {[false, true].map(spins => (
        <ChatScale
          key={String(spins)}
          shown={busy === spins}
          from={1}
          fadesIn
          style={{ position: 'absolute' }}
        >
          {spins ? (
            <ActivityIndicator color={theme.secondaryTextColor} />
          ) : (
            <ButtonIcon
              name={name}
              size={sizeRem}
              color={theme.secondaryTextColor}
            />
          )}
        </ChatScale>
      ))}
    </View>
  )
}

function FileAttachment(
  props: Omit<AttachmentViewProps, 'maxWidth'>
): React.ReactElement {
  const { attachment, engine, files } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // The words of a failure wrap in the width the row has: it keeps it.
  const words = useRef<React.ComponentRef<typeof View>>(null)
  // A file goes to another app only while its row shows: what a hold has
  // hidden may be of someone blocked since.
  const may = useMayHandOver()
  const [width, setWidth] = useState<number>()
  return (
    <Pressable
      {...props.messageGesture?.pressProps}
      accessibilityRole="button"
      accessibilityLabel={sprintf(lstrings.chat_save_file, attachment.fileName)}
      onPress={event => {
        if (props.messageGesture?.canOpen(event) === false) return
        // A key reaches a hidden row on Android.
        if (!may()) return
        setBusy(true)
        setFailed(false)
        engine
          .openAttachment(attachment)
          .then(async bytes => {
            if (!may()) return
            await files.saveFile(
              bytes,
              attachment.contentType,
              attachment.fileName,
              may
            )
          })
          .catch(() => {
            // Gone back to its icon under a hold, it is tapped again.
            if (!may()) return
            const now = words.current?.getBoundingClientRect().width ?? 0
            if (now > 0) setWidth(now)
            setFailed(true)
          })
          .finally(() => {
            setBusy(false)
          })
      }}
      style={styles.file}
    >
      <BusyIcon busy={busy} name="description" />
      <View
        ref={words}
        collapsable={false}
        style={[styles.fileText, failed && { width }]}
      >
        <Text style={styles.name} numberOfLines={1}>
          {attachment.fileName}
        </Text>
        <Reveal brisk resizes>
          <ChatCrossfade id={failed ? 'failed' : 'size'}>
            <Text style={styles.size}>
              {failed
                ? lstrings.chat_attachment_failed
                : sizeLabel(attachment.size)}
            </Text>
          </ChatCrossfade>
        </Reveal>
      </View>
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  picture: {
    borderRadius: theme.rem(theme.radiusRem),
    overflow: 'hidden',
    backgroundColor: theme.inactiveBackgroundColor,
    alignItems: 'center',
    justifyContent: 'center'
  },
  video: {
    gap: theme.rem(0.25),
    padding: theme.rem(theme.spaceSmRem)
  },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem),
    borderRadius: theme.rem(theme.radiusRem),
    backgroundColor: theme.inactiveBackgroundColor,
    paddingHorizontal: theme.rem(theme.spaceSmRem),
    paddingVertical: theme.rem(theme.spaceXsRem)
  },
  across: { alignSelf: 'stretch' },
  centred: { textAlign: 'center' },
  fileText: {
    flexShrink: 1
  },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  size: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor
  },
  failed: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.dangerColor,
    padding: theme.rem(theme.spaceSmRem)
  }
}))
