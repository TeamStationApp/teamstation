import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  type GestureResponderEvent,
  Platform,
  Pressable,
  Text,
  View
} from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import { ButtonIcon } from '../components/ButtonIcon'
import { lstrings, sprintf } from '../locales/strings'
import { lightHaptic } from '../scoring/lightHaptic'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  AttachmentView,
  type ChatFileOps,
  FileRow,
  type LoadedChatPicture,
  type TileNode
} from './AttachmentView'
import { BUBBLE_GAP_REM, BubbleFrame, BubbleLane } from './BubbleFrame'
import { ChatAside } from './ChatAside'
import { ChatAvatar } from './ChatAvatar'
import { ChatCrossfade } from './ChatCrossfade'
import { ChatFooterPart } from './ChatFooterPart'
import { memberIdentity } from './chatIdentityModel'
import {
  type MessagePressGesture,
  pressPoint,
  pressStamp
} from './chatInteractionModel'
import { ChatLinkPreviewCard } from './ChatLinkPreviewCard'
import { ChatMediaTile } from './ChatMediaTile'
import { chatLinkSpans } from './chatMessageLinks'
import { captureMessageBounds, type MessageSource } from './chatMessageSource'
import { ChatMessageText } from './ChatMessageText'
import { isMedia, type MessageAction, readLine } from './chatModel'
import { ChatPresence } from './ChatPresence'
import { ChatScale } from './ChatScale'
import { told } from './chatTold'
import {
  bindMessageHover,
  immediatePressProps,
  isFinePointer
} from './chatWebInteractions'
import type { MessageView } from './engine/apply'
import type { ConversationListItem, MemberView } from './engine/engine'
import { firstPreviewUrl } from './linkPreview'
import { mediaGrid, type MediaRoom, mediaRows } from './mediaTileLayout'
import { HoverActions } from './MessageActions'
import { quoteId, ReplyQuote } from './ReplyQuote'
import type { ChatScreenEngine } from './screenEngine'
import { SwipeToReply } from './SwipeToReply'

export interface MessageBubbleProps {
  message: MessageView
  conversation: ConversationListItem
  members: MemberView[]
  engine: Pick<
    ChatScreenEngine,
    | 'openAttachment'
    | 'openPoster'
    | 'openPreviewThumbnail'
    | 'blockRevision'
    | 'localPoster'
  >
  files: ChatFileOps
  maxWidth: number
  /** The room for its photos and videos: the row's, whatever the bubble's is. */
  media: MediaRoom
  /** Whether a swipe replies now. */
  swipe: boolean
  /** Whether one ever does here: on a phone. */
  swipes?: boolean
  onLongPress: (
    message: MessageView,
    anchor?: unknown,
    source?: MessageSource
  ) => void
  onOpenLink?: (address: string) => void
  /** One tap on a photo or a video. */
  onOpenMedia?: (message: MessageView, attachmentId: string) => void
  /** Each of their squares, as it comes and goes. */
  onTile?: (
    messageId: string,
    attachmentId: string,
    node: TileNode | null
  ) => void
  onReply: (message: MessageView) => void
  onToggleReaction: (message: MessageView, emoji: string, mine: boolean) => void
  onReact?: (message: MessageView) => void
  onJump?: (id: string) => void
  userId?: string
  actions?: MessageAction[]
  pinned?: boolean
  highlighted?: boolean
  gestureGeneration?: React.RefObject<number>
  selected?: boolean
  showSenderAvatar?: boolean
  bodyRef?: (node: React.ComponentRef<typeof View> | null) => void
  onBodyLayout?: () => void
  pictures?: ReadonlyMap<string, LoadedChatPicture>
}

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit'
  })

const BUBBLE_ROW_GAP_REM = 0.25
const AVATAR_REM = 1.75
/** Reply, React and More beside a bubble, as wide as any font draws them. */
const HOVER_ACTIONS_REM = 6.25
/** The three dots of More beside a bubble on a phone, and the room around them. */
const DOTS_REM = 1.05
const MORE_PADDING_REM = 0.375

/**
 * How much of a row is not the bubble's: the sender's lane, and the actions
 * beside the bubble at their widest, with the gaps. The same whichever of them
 * the message has now, so that its tiles keep their size as those come and go.
 */
export function besideBubble(
  theme: Theme,
  mine: boolean,
  fontScale: number
): number {
  const gap = theme.rem(BUBBLE_ROW_GAP_REM)
  const dots = DOTS_REM * fontScale
  const actions = isFinePointer()
    ? theme.rem(HOVER_ACTIONS_REM)
    : theme.rem(dots + 2 * MORE_PADDING_REM)
  return actions + gap + (mine ? 0 : theme.rem(AVATAR_REM) + gap)
}

/** What a message that cannot be read says instead of its words. */
function statusText(message: MessageView): string | undefined {
  switch (message.status) {
    case 'removed':
      return message.removedBy === 'moderator'
        ? lstrings.chat_removed_moderator
        : lstrings.chat_removed_author
    case 'locked':
      return lstrings.chat_locked_message
    case 'lost':
      return lstrings.chat_lost_message
    case 'invalid':
      return lstrings.chat_invalid_message
    default:
      return undefined
  }
}

/**
 * One message: who sent it (someone who has left is a Former member), the
 * message it replies to, its words, attachments and reactions, and — on the
 * person's own — who has read it. A long press opens its menu; on a phone a
 * drag to the right replies.
 */
export function MessageBubble(props: MessageBubbleProps): React.ReactElement {
  const { message, conversation, members, onLongPress, onReply } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(BUBBLE_GAP_REM)
  const [photos, documents] = useMemo(
    () => [
      message.attachments.filter(isMedia),
      message.attachments.filter(attachment => !isMedia(attachment))
    ],
    [message.attachments]
  )
  const tileGap = theme.rem(theme.spaceXsRem)
  const grid = mediaGrid({
    count: photos.length,
    side: props.media.side,
    available: message.mine ? props.media.sent : props.media.received,
    gap: tileGap
  })
  const desktop = isFinePointer()
  const BubbleContainer = props.selected === true ? View : Pressable
  const row = useRef<React.ComponentRef<typeof View>>(null)
  const bubble = useRef<React.ComponentRef<typeof View>>(null)
  const live = useRef(true)
  const latest = useRef(props)
  latest.current = props
  const capture = useRef(0)
  const cancelCapture = useRef<(() => void) | undefined>(undefined)
  const pictures = useRef(new Map<string, LoadedChatPicture>())
  useEffect(() => {
    live.current = true
    const shownPictures = pictures.current
    return () => {
      live.current = false
      capture.current += 1
      cancelCapture.current?.()
      shownPictures.clear()
    }
  }, [])
  // Told to the actions alone: a pointer passes over many rows.
  const [hovered] = useState(() => told(false))
  const held = useRef({
    x: 0,
    y: 0,
    generation: 0,
    cancelled: false,
    recognized: false,
    pointer: false,
    nativeStart: undefined as ReturnType<typeof pressStamp>
  })
  useEffect(
    () =>
      props.selected === true
        ? undefined
        : bindMessageHover(row.current, hovered.tell),
    [props.selected, hovered]
  )
  const presentActions = (fromHold: boolean): void => {
    cancelCapture.current?.()
    const version = ++capture.current
    const generation = props.gestureGeneration?.current ?? 0
    const signature = props.actions?.join('|')
    const valid = (): boolean =>
      live.current &&
      version === capture.current &&
      latest.current.message.id === message.id &&
      latest.current.message.status === message.status &&
      latest.current.actions?.join('|') === signature &&
      (latest.current.gestureGeneration?.current ?? 0) === generation &&
      (!fromHold || !held.current.cancelled)
    cancelCapture.current = captureMessageBounds(
      bubble.current,
      valid,
      bounds => {
        if (!valid()) return
        const source: MessageSource | undefined =
          bounds == null
            ? undefined
            : {
                bounds,
                measure: accept =>
                  captureMessageBounds(bubble.current, valid, accept),
                pictures: () => (valid() ? pictures.current : undefined)
              }
        latest.current.onLongPress(latest.current.message, undefined, source)
      }
    )
  }
  const openActions = (): void => {
    if (
      held.current.cancelled ||
      !held.current.pointer ||
      held.current.recognized ||
      held.current.generation !== (props.gestureGeneration?.current ?? 0)
    )
      return
    held.current.recognized = true
    lightHaptic(row.current)
    presentActions(true)
  }
  const actions =
    props.actions ??
    (message.status === 'ok' ? ['reply', 'react', 'copy', 'pin'] : [])
  const recognizeReleasedHold = (event?: GestureResponderEvent): void => {
    if (event == null || actions.length === 0) return
    const started = held.current.nativeStart
    const released = pressStamp(event.nativeEvent)
    if (started == null || released == null) return
    if (
      released.identifier !== started.identifier ||
      released.timestamp < started.timestamp
    ) {
      held.current.cancelled = true
      return
    }
    if (released.timestamp - started.timestamp < 500) return
    const point = pressPoint(event.nativeEvent)
    if (
      point == null ||
      Math.hypot(point.x - held.current.x, point.y - held.current.y) > 10
    ) {
      held.current.cancelled = true
      return
    }
    openActions()
  }
  const cancelMovedHold = (event: GestureResponderEvent): void => {
    const point = pressPoint(event.nativeEvent)
    if (
      point == null ||
      Math.hypot(point.x - held.current.x, point.y - held.current.y) > 10
    )
      held.current.cancelled = true
  }
  const messageGesture: MessagePressGesture | undefined =
    !desktop && props.selected !== true
      ? {
          pressProps: {
            ...immediatePressProps,
            onPressIn: event => {
              const point = pressPoint(event.nativeEvent)
              const nativeStart = pressStamp(event.nativeEvent)
              // Nested/parent starts for the same contact must not restart it.
              if (
                nativeStart != null &&
                nativeStart.identifier ===
                  held.current.nativeStart?.identifier &&
                nativeStart.timestamp === held.current.nativeStart.timestamp
              )
                return
              cancelCapture.current?.()
              capture.current += 1
              held.current = {
                x: point?.x ?? 0,
                y: point?.y ?? 0,
                generation: props.gestureGeneration?.current ?? 0,
                cancelled: false,
                recognized: false,
                pointer: point != null,
                nativeStart
              }
            },
            // PressOut can be delayed by Pressability's minimum JS duration.
            // Real release activation is therefore the final native-time gate.
            onPress: recognizeReleasedHold,
            onPressOut: event => {
              // RNW normalizes the release contact, while onPress gets raw click.
              // Termination and keyboard events are not contact releases.
              if (
                'type' in event.nativeEvent &&
                (event.nativeEvent.type === 'mouseup' ||
                  event.nativeEvent.type === 'touchend')
              )
                recognizeReleasedHold(event)
            },
            onPressMove: event => {
              if (
                'type' in event.nativeEvent &&
                event.nativeEvent.type === 'mousemove'
              )
                cancelMovedHold(event)
            },
            onTouchMove: cancelMovedHold,
            onTouchCancel: () => {
              held.current.cancelled = true
            },
            onLongPress: actions.length > 0 ? openActions : undefined,
            delayLongPress: 500
          },
          canOpen: event => {
            recognizeReleasedHold(event)
            return (
              !held.current.cancelled &&
              !held.current.recognized &&
              (!held.current.pointer ||
                held.current.generation ===
                  (props.gestureGeneration?.current ?? 0))
            )
          }
        }
      : undefined
  const sender = message.mine
    ? lstrings.chat_you
    : (message.senderName ?? lstrings.chat_former_member)
  const said = statusText(message)
  const previewUrl = message.preview?.url
  const previewAddress = useMemo(
    () =>
      previewUrl != null &&
      said == null &&
      firstPreviewUrl(message.body) === previewUrl
        ? chatLinkSpans(message.body)[0]?.text
        : undefined,
    [message.body, previewUrl, said]
  )
  const read = message.mine
    ? readLine(message, conversation, members, lstrings.chat_former_member)
    : undefined
  const readWords =
    read == null
      ? undefined
      : read.kind === 'sent'
        ? `✓ ${lstrings.chat_sent}`
        : read.kind === 'count'
          ? `✓✓ ${sprintf(lstrings.chat_seen_by, read.count)}`
          : `✓✓ ${sprintf(lstrings.chat_read_by, read.names.join(', '))}`
  const edited = message.edited && message.status === 'ok'
  const card = previewAddress == null ? undefined : message.preview
  const cardId =
    card == null
      ? undefined
      : JSON.stringify([card.url, card.siteName, card.title, card.description])
  const quote =
    message.quote == null ? undefined : quoteId(message.quote, props.userId)
  // Names what the footer's parts stand beside.
  const footerParts = JSON.stringify([props.pinned === true, edited, readWords])
  const content = JSON.stringify([
    sender,
    said,
    quote,
    cardId,
    message.body,
    message.attachments.map(attachment => attachment.id),
    footerParts,
    message.sentBeforeSafetyNumberChange
  ])
  const footerEnd = useRef<React.ComponentRef<typeof View>>(null)
  const asides = {
    shown: actions.length > 0,
    gap: theme.rem(BUBBLE_ROW_GAP_REM)
  }

  // Whether there is more than words to it. Read while it can be, so what goes
  // with a deletion goes as it was drawn.
  const grouped = useRef(false)
  if (said == null) grouped.current = message.attachments.length > 0
  const words = (shown: boolean, above = false): React.ReactElement => (
    // Changed words are there whole at once on a phone, and only crossfade: its
    // list hears late of a height that eases, and the rows would waver. What
    // moves them is the screen's one offset.
    <ChatPresence shown={shown} outgoing resizes={Platform.OS === 'web'}>
      <ChatCrossfade id={message.body} style={above ? styles.above : undefined}>
        <ChatMessageText
          body={message.body}
          style={styles.body}
          selectable={desktop && props.selected !== true}
          gesture={messageGesture}
          onOpen={props.selected === true ? undefined : props.onOpenLink}
        />
      </ChatCrossfade>
    </ChatPresence>
  )
  const shownAttachment = (attachment: AttachmentRef): React.ReactElement => (
    <AttachmentView
      key={attachment.id}
      attachment={attachment}
      engine={props.engine}
      files={props.files}
      side={grid.side}
      sent={message.mine}
      messageGesture={messageGesture}
      onPicture={picture => {
        if (picture == null) pictures.current.delete(attachment.id)
        else pictures.current.set(attachment.id, picture)
      }}
      onOpenMedia={
        props.onOpenMedia == null || message.status !== 'ok'
          ? undefined
          : id => {
              latest.current.onOpenMedia?.(latest.current.message, id)
            }
      }
      onTile={(id, node) => {
        latest.current.onTile?.(message.id, id, node)
      }}
    />
  )
  const bubbleRow = (
    <View
      ref={row}
      collapsable={false}
      testID={`chat-message-${message.id}`}
      style={[styles.row, message.mine && styles.rowMine]}
    >
      <ChatScale
        testID={`chat-highlight-${message.id}`}
        shown={props.highlighted === true}
        from={1}
        fadesIn
        style={styles.highlight}
      >
        {null}
      </ChatScale>
      <View style={[styles.bubbleRow, message.mine && styles.bubbleRowMine]}>
        {desktop && props.selected !== true && message.mine && (
          <ChatAside {...asides} side="right">
            <HoverActions
              hovered={hovered}
              reply={actions.includes('reply')}
              react={actions.includes('react')}
              onReply={() => {
                onReply(message)
              }}
              onReact={() => props.onReact?.(message)}
              onMore={anchor => {
                onLongPress(message, anchor)
              }}
            />
          </ChatAside>
        )}
        {!message.mine && props.selected !== true && (
          <View
            testID={`chat-avatar-lane-${message.id}`}
            style={styles.avatarLane}
          >
            <ChatCrossfade
              id={props.showSenderAvatar === false ? undefined : 'avatar'}
            >
              <ChatAvatar
                identity={memberIdentity(
                  members.find(member => member.userId === message.senderUserId)
                )}
                size={AVATAR_REM}
              />
            </ChatCrossfade>
          </View>
        )}
        <BubbleContainer
          ref={bubble}
          collapsable={false}
          testID={'chat-bubble-' + message.id}
          {...immediatePressProps}
          {...messageGesture?.pressProps}
          // The words inside stay their own elements to a screen reader and
          // to the UI tests: no label of its own.
          accessible={false}
          style={[
            styles.bubble,
            { maxWidth: props.maxWidth },
            props.selected === true && { width: props.maxWidth }
          ]}
        >
          <BubbleFrame
            content={content}
            mine={message.mine}
            muted={said != null}
            maxWidth={props.maxWidth}
            fixed={props.selected === true}
          >
            {!message.mine && (
              <BubbleLane>
                <ChatCrossfade id={sender}>
                  <Text style={styles.sender}>{sender}</Text>
                </ChatCrossfade>
              </BubbleLane>
            )}
            <ChatPresence shown={quote != null} outgoing gapBefore={gap}>
              {message.quote != null && (
                <ReplyQuote
                  quote={message.quote}
                  userId={props.userId}
                  onJump={props.selected === true ? undefined : props.onJump}
                  messageGesture={messageGesture}
                />
              )}
            </ChatPresence>
            <BubbleLane>
              <View
                ref={props.bodyRef}
                collapsable={false}
                onLayout={props.onBodyLayout}
                testID={
                  props.selected === true
                    ? undefined
                    : `chat-message-body-${message.id}`
                }
              >
                <ChatPresence shown={card != null} outgoing resizes>
                  <ChatCrossfade id={cardId}>
                    {card != null && (
                      <ChatLinkPreviewCard
                        preview={card}
                        loadThumbnail={props.engine.openPreviewThumbnail}
                        address={previewAddress}
                        gesture={messageGesture}
                        onOpen={
                          props.selected === true ? undefined : props.onOpenLink
                        }
                      />
                    )}
                  </ChatCrossfade>
                </ChatPresence>
                <ChatPresence shown={said != null} outgoing resizes>
                  <ChatCrossfade id={said}>
                    <Text style={styles.status}>{said}</Text>
                  </ChatCrossfade>
                </ChatPresence>
                {/* Words alone need no box around their own. */}
                {grouped.current ? (
                  <ChatPresence shown={said == null} outgoing>
                    {words(message.body !== '', true)}
                    {/* As wide as the widest of them, not as the bubble, whose
                        width a changed caption eases. */}
                    <View style={styles.attachments}>
                      {mediaRows(photos, grid.columns).map(tiles => (
                        <View key={tiles[0].id} style={styles.tiles}>
                          {tiles.map(attachment =>
                            props.selected === true ? (
                              <LiftedTile
                                key={attachment.id}
                                attachment={attachment}
                                side={grid.side}
                                sent={message.mine}
                                picture={props.pictures?.get(attachment.id)}
                              />
                            ) : (
                              shownAttachment(attachment)
                            )
                          )}
                        </View>
                      ))}
                      {documents.map(attachment =>
                        props.selected === true ? (
                          <FileRow
                            key={attachment.id}
                            attachment={attachment}
                            sent={message.mine}
                          />
                        ) : (
                          shownAttachment(attachment)
                        )
                      )}
                    </View>
                  </ChatPresence>
                ) : (
                  words(said == null && message.body !== '')
                )}
              </View>
            </BubbleLane>
            <BubbleLane end eases>
              <View style={styles.footer}>
                {Platform.OS === 'web' && (
                  <View ref={footerEnd} style={styles.footerEnd} />
                )}
                <ChatFooterPart
                  shown={props.pinned === true}
                  end={footerEnd}
                  beside={footerParts}
                  style={styles.meta}
                  label={lstrings.chat_message_pinned}
                >
                  {`⌖ ${lstrings.chat_pinned}`}
                </ChatFooterPart>
                <ChatFooterPart
                  end={footerEnd}
                  beside={footerParts}
                  style={styles.meta}
                >
                  {clock(message.sentAt)}
                </ChatFooterPart>
                <ChatFooterPart
                  shown={edited}
                  end={footerEnd}
                  beside={footerParts}
                  style={styles.meta}
                >
                  {lstrings.chat_edited}
                </ChatFooterPart>
                <ChatCrossfade id={readWords}>
                  <Text style={styles.meta}>{readWords}</Text>
                </ChatCrossfade>
              </View>
            </BubbleLane>
            <ChatPresence
              shown={message.sentBeforeSafetyNumberChange}
              outgoing
              resizes
              gapBefore={gap}
            >
              <BubbleLane>
                <Text style={styles.meta}>
                  {message.mine
                    ? lstrings.chat_sent_before_your_change
                    : sprintf(lstrings.chat_sent_before_change, sender)}
                </Text>
              </BubbleLane>
            </ChatPresence>
          </BubbleFrame>
        </BubbleContainer>
        {desktop && props.selected !== true && !message.mine && (
          <ChatAside {...asides} side="left">
            <HoverActions
              hovered={hovered}
              reply={actions.includes('reply')}
              react={actions.includes('react')}
              onReply={() => {
                onReply(message)
              }}
              onReact={() => props.onReact?.(message)}
              onMore={anchor => {
                onLongPress(message, anchor)
              }}
            />
          </ChatAside>
        )}
        {!desktop && props.selected !== true && (
          <ChatAside {...asides} side="left">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={lstrings.chat_more_message_actions}
              onPress={() => {
                presentActions(false)
              }}
              style={{ padding: theme.rem(MORE_PADDING_REM) }}
            >
              <ButtonIcon name="more">
                <Text style={styles.meta}>•••</Text>
              </ButtonIcon>
            </Pressable>
          </ChatAside>
        )}
      </View>
      {message.reactions.length > 0 && (
        <View
          style={[
            styles.reactions,
            message.mine && styles.rowMine,
            !message.mine &&
              props.selected !== true && { marginLeft: theme.rem(2) }
          ]}
        >
          {message.reactions.map(reaction =>
            props.selected === true ? (
              <View
                key={reaction.emoji}
                accessible
                accessibilityLabel={sprintf(
                  lstrings.chat_reaction_label,
                  reaction.emoji,
                  reaction.userIds.length
                )}
                style={[styles.reaction, reaction.mine && styles.reactionMine]}
              >
                <Text style={styles.reactionText}>
                  {`${reaction.emoji} ${reaction.userIds.length}`}
                </Text>
              </View>
            ) : (
              <Pressable
                key={reaction.emoji}
                {...messageGesture?.pressProps}
                accessibilityRole="button"
                accessibilityLabel={sprintf(
                  lstrings.chat_reaction_label,
                  reaction.emoji,
                  reaction.userIds.length
                )}
                accessibilityState={{ selected: reaction.mine }}
                onPress={event => {
                  if (messageGesture?.canOpen(event) === false) return
                  props.onToggleReaction(message, reaction.emoji, reaction.mine)
                }}
                style={[styles.reaction, reaction.mine && styles.reactionMine]}
              >
                <Text style={styles.reactionText}>
                  {`${reaction.emoji} ${reaction.userIds.length}`}
                </Text>
              </Pressable>
            )
          )}
        </View>
      )}
    </View>
  )
  // The lifted copy has no swipe of its own.
  if (props.selected === true) return bubbleRow
  return (
    <SwipeToReply
      enabled={props.swipe && message.status === 'ok'}
      swipes={props.swipes}
      onReply={() => {
        onReply(message)
      }}
      onStart={() => {
        held.current.cancelled = true
      }}
    >
      {bubbleRow}
    </SwipeToReply>
  )
}

/** A photo or a video in the copy that a message's menu lifts: as it stands. */
function LiftedTile(props: {
  attachment: AttachmentRef
  side: number
  sent: boolean
  picture: LoadedChatPicture | undefined
}): React.ReactElement {
  const { attachment, side, picture } = props
  const known =
    picture?.attachment === attachment && picture.valid() ? picture : undefined
  return (
    <ChatMediaTile
      side={side}
      sent={props.sent}
      kind={attachment.contentType.startsWith('image/') ? 'photo' : 'video'}
      name={attachment.fileName}
      uri={known?.uri}
      failed={known != null && known.uri == null}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // A name stands closer to its own tile than to the one below it.
  attachments: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: theme.rem(theme.spaceSmRem)
  },
  tiles: { flexDirection: 'row', gap: theme.rem(theme.spaceXsRem) },
  above: { paddingBottom: theme.rem(theme.spaceSmRem) },
  bubbleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: theme.rem(BUBBLE_ROW_GAP_REM),
    maxWidth: '100%'
  },
  // As tall as the avatar, which comes and goes in it.
  avatarLane: {
    width: theme.rem(AVATAR_REM),
    minHeight: theme.rem(AVATAR_REM),
    flexShrink: 0
  },
  bubbleRowMine: { justifyContent: 'flex-end' },
  row: {
    alignItems: 'flex-start',
    gap: theme.rem(0.25)
  },
  rowMine: {
    alignItems: 'flex-end'
  },
  bubble: { flexShrink: 1 },
  highlight: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    borderRadius: theme.rem(1),
    backgroundColor: theme.pillBackground,
    pointerEvents: 'none'
  },
  sender: {
    alignSelf: 'flex-start',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '600',
    color: theme.secondaryTextColor
  },
  body: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  status: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    fontStyle: 'italic',
    color: theme.secondaryTextColor
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.rem(0.375),
    justifyContent: 'flex-end'
  },
  // Its right edge, by which its parts are placed on the web.
  footerEnd: { position: 'absolute', top: 0, bottom: 0, right: 0, width: 0 },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.6875),
    color: theme.secondaryTextColor
  },
  reactions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.rem(0.25)
  },
  reaction: {
    borderRadius: theme.rem(0.75),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    backgroundColor: theme.cardBackgroundColor,
    paddingHorizontal: theme.rem(0.5),
    paddingVertical: theme.rem(0.125)
  },
  reactionMine: {
    borderColor: theme.activeColor
  },
  reactionText: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.primaryTextColor
  }
}))
