import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  type GestureResponderEvent,
  Pressable,
  Text,
  View
} from 'react-native'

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
import { ChatScale } from './ChatScale'
import { useHeldShown, useMayHandOver } from './HeldContent'
import { type HeldFile, openedMediaOf } from './openedMedia'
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
  /** A frame of an opened video, for one that was sent without a poster. */
  framePoster?: (uri: string) => Promise<Uint8Array | undefined>
}

export interface AttachmentViewProps {
  attachment: AttachmentRef
  engine: Pick<
    ChatScreenEngine,
    'openAttachment' | 'openPoster' | 'blockRevision' | 'localPoster'
  >
  files: ChatFileOps
  /** The side of a photo's or a video's tile. */
  side: number
  /** It is in the person's own bubble. */
  sent?: boolean
  messageGesture?: MessagePressGesture
  /** A passive image snapshot; its original view alone owns the URI. */
  onPicture?: (picture: LoadedChatPicture | undefined) => void
  /** Opens a photo or a video full screen. */
  onOpenMedia?: (attachmentId: string) => void
  /** The square of a photo or a video, by which it is found on the screen. */
  onTile?: (attachmentId: string, node: TileNode | null) => void
}

export type TileNode = React.ComponentRef<typeof View>

export interface LoadedChatPicture {
  attachment: AttachmentRef
  /** None of one that could not be opened. */
  uri?: string
  valid: () => boolean
}

type Engine = AttachmentViewProps['engine']

/** How a file, or a video's poster, is opened and held. */
export type OpenHeld<Ref> = (
  engine: Engine,
  files: ChatFileOps,
  ref: Ref,
  signal: AbortSignal
) => Promise<HeldFile>
export const openFile: OpenHeld<AttachmentRef> = async (
  engine,
  files,
  ref,
  signal
) => await openedMediaOf(engine, files).acquire(ref, signal)
const openPoster: OpenHeld<PosterRef> = async (engine, files, ref, signal) => {
  if (engine.openPoster == null) throw new Error('No posters')
  const bytes = await engine.openPoster(ref, signal)
  return await posterFile(files, bytes)
}
/** The bytes of a poster, as a file of the tile's own. */
export async function posterFile(
  files: ChatFileOps,
  bytes: Uint8Array
): Promise<HeldFile> {
  const uri = await files.bytesUri(bytes, 'image/jpeg', 'poster.jpg')
  return {
    file: { uri },
    release: () => {
      files.releaseUri(uri).catch(() => undefined)
    }
  }
}

/**
 * The reference of a file, the same one for as long as it names the same file:
 * an edited message comes with new ones.
 */
export function useSameFile<Ref extends { id: string; digest: string }>(
  ref: Ref | undefined
): Ref | undefined {
  const kept = useRef(ref)
  if (kept.current?.id !== ref?.id || kept.current?.digest !== ref?.digest)
    kept.current = ref
  return kept.current
}

/** An opened file's URL, let go when the view goes or no longer wants it. */
export function useOpened<Ref extends { id: string; digest: string }>(
  given: Ref | undefined,
  open: OpenHeld<Ref>,
  engine: Engine,
  files: ChatFileOps,
  wanted = true
): { uri: string | undefined; failed: boolean; retry: () => void } {
  const attachment = useSameFile(given)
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
    let held: HeldFile | undefined
    setFailed(false)
    open(engine, files, attachment, left.signal)
      .then(next => {
        if (!live) {
          next.release()
          return
        }
        held = next
        loading.current = false
        overtaken.current = false
        setOpened({ attachment, engine, files, uri: next.file.uri })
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
      held?.release()
      // Asked for again, it may be another file.
      setOpened(undefined)
    }
  }, [attachment, open, engine, files, wanted, round])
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

/**
 * One attachment in a bubble. A picture is a square tile that shows its
 * decrypted self once it is there, and a video's one that shows its poster.
 * Tapped, either opens full screen.
 * Any other file saves (or, on a phone, goes to the share sheet) when tapped.
 */
export function AttachmentView(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, sent, messageGesture } = props
  if (attachment.contentType.startsWith('image/'))
    return <PictureAttachment {...props} />
  if (attachment.contentType.startsWith('video/'))
    return <VideoAttachment {...props} />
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

/** What a photo's or a video's tile does as it is tapped, and where it is. */
function useTile(props: AttachmentViewProps): {
  onPress: ((event: GestureResponderEvent) => void) | undefined
  squareRef: (node: TileNode | null) => void
} {
  const { attachment, messageGesture, onOpenMedia, onTile } = props
  const { id } = attachment
  // What a hold has hidden takes no tap: a key reaches it on Android.
  const may = useMayHandOver()
  const tell = useRef(onTile)
  tell.current = onTile
  const squareRef = useCallback(
    (node: TileNode | null) => {
      tell.current?.(id, node)
    },
    [id]
  )
  return {
    squareRef,
    onPress:
      onOpenMedia == null
        ? undefined
        : event => {
            if (messageGesture?.canOpen(event) === false) return
            if (may()) onOpenMedia(id)
          }
  }
}

function PictureAttachment(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, side, onPicture } = props
  const { uri, failed, retry } = useOpened(attachment, openFile, engine, files)
  const onDrawn = useSnapshot(attachment, uri, failed, onPicture)
  const tile = useTile(props)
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
      gesture={props.messageGesture}
      {...tile}
    />
  )
}

/**
 * The poster of a video: its own, or for one sent without, a frame that this
 * device has made since it was opened here.
 */
export function useVideoPoster(
  given: AttachmentRef,
  engine: Engine,
  files: ChatFileOps
): string | undefined {
  const attachment = useSameFile(given) ?? given
  const own = useOpened(attachment.poster, openPoster, engine, files).uri
  const lacks = attachment.poster == null
  const [here, setHere] = useState<string>()
  useEffect(() => {
    if (!lacks || engine.localPoster == null) return
    let live = true
    let bytes: Uint8Array | undefined
    let held: HeldFile | undefined
    const look = (): void => {
      const found = engine.localPoster?.(attachment)
      if (found == null || found === bytes) return
      bytes = found
      posterFile(files, found).then(
        next => {
          if (!live) {
            next.release()
            return
          }
          held?.release()
          held = next
          setHere(next.file.uri)
        },
        () => undefined
      )
    }
    look()
    const stop = openedMediaOf(engine, files).onPoster(look)
    return () => {
      live = false
      stop()
      held?.release()
      setHere(undefined)
    }
  }, [lacks, attachment, engine, files])
  return own ?? here
}

function VideoAttachment(props: AttachmentViewProps): React.ReactElement {
  const { attachment, engine, files, side } = props
  // Without one, or until it is there, the tile is grey under its mark.
  const poster = useVideoPoster(attachment, engine, files)
  const onDrawn = useSnapshot(attachment, poster, false, props.onPicture)
  const tile = useTile(props)
  return (
    <ChatMediaTile
      side={side}
      sent={props.sent}
      kind="video"
      name={attachment.fileName}
      label={sprintf(lstrings.chat_open_attachment, attachment.fileName)}
      hint={lstrings.chat_video_hint}
      uri={poster}
      pictureID="chat-video-poster"
      onPicture={onDrawn}
      gesture={props.messageGesture}
      {...tile}
    />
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
