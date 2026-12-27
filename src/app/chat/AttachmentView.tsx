import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { AttachmentRef, PosterRef } from '../../common/chatContent'
import { ButtonIcon } from '../components/ButtonIcon'
import type { IconName } from '../components/Icon'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ChatCrossfade } from './ChatCrossfade'
import type { MessagePressGesture } from './chatInteractionModel'
import { ChatMediaTile } from './ChatMediaTile'
import { sizeLabel } from './chatModel'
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
  engine: Pick<ChatScreenEngine, 'openAttachment' | 'openPoster'>
  files: ChatFileOps
  /** The side of a photo's or a video's tile. */
  side: number
  /** It is in the person's own bubble. */
  sent?: boolean
  messageGesture?: MessagePressGesture
  /** A passive image snapshot; its original view alone owns the URI. */
  onPicture?: (picture: LoadedChatPicture | undefined) => void
}

export interface LoadedChatPicture {
  attachment: AttachmentRef
  /** None of one that could not be opened. */
  uri?: string
  valid: () => boolean
}

type Engine = AttachmentViewProps['engine']

/** How the engine opens a file, or a video's poster. */
type Open<Ref> = (
  engine: Engine,
  ref: Ref,
  signal: AbortSignal
) => Promise<Uint8Array>
const openFile: Open<AttachmentRef> = async (engine, ref) =>
  await engine.openAttachment(ref)
const openPoster: Open<PosterRef> = async (engine, ref, signal) => {
  if (engine.openPoster == null) throw new Error('No posters')
  return await engine.openPoster(ref, signal)
}

/** Opened bytes as a URL, released when the view goes. */
function useOpened<Ref extends { contentType: string }>(
  attachment: Ref | undefined,
  open: Open<Ref>,
  fileName: string,
  engine: Engine,
  files: ChatFileOps,
  wanted = true
): { uri: string | undefined; failed: boolean; retry: () => void } {
  const [opened, setOpened] = useState<{
    attachment: Ref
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
    if (!wanted || attachment == null) return
    let live = true
    const left = new AbortController()
    loading.current = true
    let made: string | undefined
    setFailed(false)
    open(engine, attachment, left.signal)
      .then(
        async bytes =>
          await files.bytesUri(bytes, attachment.contentType, fileName)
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
      left.abort()
      if (made != null) files.releaseUri(made).catch(() => undefined)
    }
  }, [attachment, open, fileName, engine, files, wanted, round])
  const retry = useCallback(() => {
    setFailed(false)
    setRound(value => value + 1)
  }, [])
  return {
    uri:
      opened != null &&
      opened.attachment === attachment &&
      opened.engine === engine &&
      opened.files === files
        ? opened.uri
        : undefined,
    failed,
    retry
  }
}

/** What fades in over what stands in its place, covering it whole. */
function FadesOver(props: {
  /** Once it covers what was there. */
  onCovers: () => void
  style: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(0)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const covers = useRef(props.onCovers)
  covers.current = props.onCovers
  const covered = useCallback(() => {
    covers.current()
  }, [])
  useEffect(() => {
    opacity.value = withTiming(1, eased(180), done => {
      if (done === true) scheduleOnRN(covered)
    })
  }, [opacity, covered])
  return (
    <Animated.View style={[StyleSheet.absoluteFill, props.style, animated]}>
      {props.children}
    </Animated.View>
  )
}

/**
 * One attachment in a bubble. A picture is a square tile that shows its
 * decrypted self once it is there. A video's shows its poster, and plays in its
 * square when tapped.
 * Any other file saves (or, on a phone, goes to the share sheet) when tapped.
 */
export function AttachmentView(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, side, sent, messageGesture, onPicture } =
    props
  if (attachment.contentType.startsWith('image/')) {
    return (
      <PictureAttachment
        attachment={attachment}
        engine={engine}
        files={files}
        side={side}
        sent={sent}
        onPicture={onPicture}
      />
    )
  }
  if (attachment.contentType.startsWith('video/')) {
    return (
      <VideoAttachment
        attachment={attachment}
        engine={engine}
        files={files}
        side={side}
        sent={sent}
        messageGesture={messageGesture}
        onPicture={onPicture}
      />
    )
  }
  return (
    <FileAttachment
      attachment={attachment}
      engine={engine}
      files={files}
      sent={sent}
      messageGesture={messageGesture}
    />
  )
}

/**
 * Tells of the picture a tile draws, for a copy of it to draw the same.
 * Answers what the tile calls as it is drawn.
 */
function useSnapshot(
  attachment: AttachmentRef,
  uri: string | undefined,
  failed: boolean,
  onPicture: AttachmentViewProps['onPicture']
): (drawn: boolean) => void {
  const displayed = useRef({ attachment, uri, loaded: false })
  if (
    displayed.current.attachment !== attachment ||
    displayed.current.uri !== uri
  )
    displayed.current = { attachment, uri, loaded: false }
  const image = displayed.current
  useEffect(() => {
    let live = true
    if (uri != null || failed)
      onPicture?.({
        attachment,
        uri,
        valid: () => live && (uri == null || image.loaded)
      })
    return () => {
      live = false
      onPicture?.(undefined)
    }
  }, [attachment, uri, failed, onPicture, image])
  return drawn => {
    image.loaded = drawn
  }
}

function PictureAttachment(
  props: Omit<AttachmentViewProps, 'messageGesture'>
): React.ReactElement {
  const { attachment, engine, files, side, onPicture } = props
  const { uri, failed, retry } = useOpened(
    attachment,
    openFile,
    attachment.fileName,
    engine,
    files
  )
  const onDrawn = useSnapshot(attachment, uri, failed, onPicture)
  return (
    <ChatMediaTile
      side={side}
      sent={props.sent}
      kind="photo"
      name={attachment.fileName}
      hint={lstrings.chat_photo_hint}
      uri={uri}
      failed={failed && uri == null}
      onRetry={retry}
      onPicture={onDrawn}
    />
  )
}

function VideoAttachment(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, side } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [wanted, setWanted] = useState(false)
  const { uri, failed, retry } = useOpened(
    attachment,
    openFile,
    attachment.fileName,
    engine,
    files,
    wanted
  )
  // Without one, or until it is there, the tile is grey under its mark.
  const poster = useOpened(
    attachment.poster,
    openPoster,
    'poster.jpg',
    engine,
    files
  ).uri
  const onDrawn = useSnapshot(attachment, poster, false, props.onPicture)
  // What a hold has hidden takes no tap: a key reaches it on Android.
  const may = useMayHandOver()
  const [covered, setCovered] = useState<string>()
  return (
    <ChatMediaTile
      side={side}
      sent={props.sent}
      kind={uri != null && covered === uri ? undefined : 'video'}
      name={attachment.fileName}
      label={sprintf(lstrings.chat_open_attachment, attachment.fileName)}
      hint={lstrings.chat_video_hint}
      uri={poster}
      pictureID="chat-video-poster"
      onPicture={onDrawn}
      busy={wanted && !failed && uri == null}
      failed={failed}
      onRetry={retry}
      gesture={props.messageGesture}
      onPress={event => {
        if (props.messageGesture?.canOpen(event) === false) return
        if (may()) setWanted(true)
      }}
      pressed={uri != null}
    >
      {uri != null && (
        <FadesOver
          key={uri}
          style={styles.player}
          onCovers={() => {
            setCovered(uri)
          }}
        >
          <ChatVideo
            uri={uri}
            width={side}
            height={side}
            label={attachment.fileName}
          />
        </FadesOver>
      )}
    </ChatMediaTile>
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
          plain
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
  props: Omit<AttachmentViewProps, 'side' | 'onPicture'>
): React.ReactElement {
  const { attachment, engine, files } = props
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
    >
      <FileRow
        attachment={attachment}
        sent={props.sent}
        busy={busy}
        failed={failed}
        words={words}
        width={width}
      />
    </Pressable>
  )
}

/** A file's name and size beside its icon, as a message shows it. */
export function FileRow(props: {
  attachment: AttachmentRef
  sent: boolean | undefined
  busy?: boolean
  failed?: boolean
  words?: React.Ref<React.ComponentRef<typeof View>>
  /** Of its words, once a failure takes the place of the size. */
  width?: number
}): React.ReactElement {
  const { attachment, busy = false, failed = false } = props
  const styles = getStyles(useTheme())
  return (
    <View style={[styles.file, props.sent === true && styles.sentFile]}>
      <BusyIcon busy={busy} name="description" />
      <View
        ref={props.words}
        collapsable={false}
        style={[styles.fileText, failed && { width: props.width }]}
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
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // Opaque, so what it fades in over is out of sight once it is in.
  player: {
    overflow: 'hidden',
    borderRadius: theme.rem(theme.radiusRem),
    backgroundColor: theme.videoBackgroundColor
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
  // The grey is lost in the fill of the person's own bubble.
  sentFile: { backgroundColor: theme.cardBackgroundColor },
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
  }
}))
