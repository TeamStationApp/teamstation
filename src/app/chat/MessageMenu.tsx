import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { Button } from '../components'
import { ButtonIcon } from '../components/ButtonIcon'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ChatAnchoredMenu } from './ChatAnchoredMenu'
import type { MessageSource } from './chatMessageSource'
import { type MessageAction, QUICK_REACTIONS } from './chatModel'
import { focusPopupControl } from './chatWebInteractions'
import type { MessageView } from './engine/apply'
import { MessageActionOverlay } from './MessageActionOverlay'

export interface MessageMenuProps {
  message: MessageView
  actions: MessageAction[]
  desktop?: boolean
  anchor?: unknown
  /**
   * The chat is being read again: the menu stays, names nobody and takes no
   * press.
   */
  held?: boolean
  /**
   * Its message is no longer in the chat: all it says is out of sight at once,
   * and what is left of it goes by its own exit. For good, once so.
   */
  gone?: boolean
  selected?: React.ReactNode
  source?: MessageSource
  onReply?: () => void
  onEdit?: () => void
  onReact: (emoji: string) => void
  onMoreEmoji: () => void
  onCopy?: () => Promise<void>
  /** The menu has gone by the time these two end. */
  onSavePhotos?: () => void
  onDownloadPhotos?: () => void
  onCopyPhoto?: () => Promise<void>
  onPin?: (pinned: boolean) => void
  onSafetyAction?: (action: 'block' | 'report' | 'reportAndBlock') => void
  onDelete: () => void
  onDeleteForEveryone?: () => void
  onClose: () => void
}

/** Out of a screen reader's and the keyboard's reach, as out of sight. */
const OUT_OF_SIGHT = {
  'aria-hidden': true,
  // The browser's own, which React Native's types do not have.
  ...(Platform.OS === 'web' ? { inert: true } : undefined)
}

/** The personal actions available for this current message and permission set. */
export function MessageMenu(props: MessageMenuProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const [copying, setCopying] = useState(false)
  const live = useRef(true)
  const latest = useRef(props)
  latest.current = {
    ...props,
    onReply: props.onReply,
    onReact: props.onReact,
    onMoreEmoji: props.onMoreEmoji,
    onCopy: props.onCopy,
    onPin: props.onPin,
    onDelete: props.onDelete,
    onDeleteForEveryone: props.onDeleteForEveryone,
    onClose: props.onClose
  }
  const [closing, setClosing] = useState(false)
  const [focusHandoff, setFocusHandoff] = useState(false)
  const closingNow = useRef(false)
  const afterClose = useRef<(() => void) | undefined>(undefined)
  // The spotlight's preview as last drawn before it began to leave.
  const shownSelected = useRef<React.ReactElement | undefined>(undefined)
  const permissionKey = `${props.message.id}:${props.message.status}:${props.actions.join('|')}`
  const initialPermissions = useRef(permissionKey)
  const currentPermissions = useRef(permissionKey)
  currentPermissions.current = permissionKey
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  // Once the menu is leaving, its own exit ends it (`finish`): an action that
  // changes the message, such as an own Delete marked at once, never cuts
  // the exit short. An action deferred to the exit's end runs only under the
  // permissions it was chosen with.
  useEffect(() => {
    if (permissionKey !== initialPermissions.current && !closingNow.current)
      latest.current.onClose()
  }, [permissionKey])
  const finish = (): void => {
    if (!live.current) return
    const after = afterClose.current
    afterClose.current = undefined
    latest.current.onClose()
    if (currentPermissions.current === initialPermissions.current) after?.()
  }
  const dismiss = (after?: () => void): void => {
    if (!live.current || closingNow.current) return
    closingNow.current = true
    afterClose.current = after
    if (latest.current.desktop === true) finish()
    else setClosing(true)
  }
  const gone = props.gone === true
  useLayoutEffect(() => {
    if (!gone) return
    // No press, and nothing that was to follow one, is taken from here on.
    closingNow.current = true
    afterClose.current = undefined
  }, [gone])
  const has = (action: MessageAction): boolean => props.actions.includes(action)
  const takes = (): boolean =>
    !closingNow.current &&
    latest.current.held !== true &&
    latest.current.gone !== true
  const invoke = (
    action: MessageAction,
    work: () => void,
    focus = false
  ): void => {
    if (!takes() || !latest.current.actions.includes(action)) return
    if (focus) {
      setFocusHandoff(true)
      if (Platform.OS !== 'web') {
        // Native focus follows the host's modal release; web needs this gesture.
        dismiss(() => {
          if (
            live.current &&
            currentPermissions.current === initialPermissions.current &&
            latest.current.actions.includes(action)
          )
            work()
        })
        return
      }
    }
    work()
    dismiss()
  }
  const name = props.message.mine
    ? lstrings.chat_you
    : (props.message.senderName ?? lstrings.chat_former_member)
  const label =
    props.held === true || gone
      ? lstrings.common_loading
      : sprintf(lstrings.chat_message_actions, name)
  const reactions = has('react') && (
    <View {...(gone ? OUT_OF_SIGHT : undefined)} style={styles.reactions}>
      {QUICK_REACTIONS.map(emoji => (
        <Pressable
          key={emoji}
          accessibilityRole="button"
          accessibilityLabel={sprintf(lstrings.chat_react, emoji)}
          onPress={() => {
            invoke('react', () => {
              latest.current.onReact(emoji)
            })
          }}
          style={[styles.reaction, gone && styles.unseen]}
        >
          <Text style={styles.emoji}>{emoji}</Text>
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={lstrings.chat_more_emoji}
        onPress={() => {
          if (has('react') && takes())
            dismiss(() => {
              latest.current.onMoreEmoji()
            })
        }}
        style={[styles.reaction, gone && styles.unseen]}
      >
        <ButtonIcon name="add">
          <Text style={styles.emoji}>＋</Text>
        </ButtonIcon>
      </Pressable>
    </View>
  )
  const confirmation = (
    <DeleteConfirmation
      onClose={() => {
        dismiss()
      }}
      onDelete={() => {
        const action = has('delete') ? 'delete' : 'deleteForEveryone'
        invoke(action, () => {
          if (action === 'delete') latest.current.onDelete()
          else latest.current.onDeleteForEveryone?.()
        })
      }}
    />
  )
  // On its way out the line keeps the words it had.
  const failed = useRef(error)
  if (error != null) failed.current = error
  const failure = (
    <Text style={styles.error} accessibilityLiveRegion="polite">
      {failed.current}
    </Text>
  )
  const copy = (
    action: 'copy' | 'copyPhoto',
    begin: (() => Promise<void>) | undefined,
    failure: string
  ): void => {
    if (!takes() || copying || !latest.current.actions.includes(action)) return
    setError(undefined)
    setCopying(true)
    // Invoke before teardown: browser clipboard requires this user gesture.
    let work: Promise<void> | undefined
    try {
      work = begin?.()
    } catch {
      work = undefined
    }
    if (work == null) {
      setCopying(false)
      setError(failure)
      return
    }
    work
      .then(() => {
        dismiss()
      })
      .catch(() => {
        if (live.current && !closingNow.current) setError(failure)
      })
      .finally(() => {
        if (live.current && !closingNow.current) setCopying(false)
      })
  }
  const rows = (
    <>
      {props.desktop !== true && has('reply') && props.onReply != null && (
        <Button
          label={lstrings.chat_reply}
          kind="text"
          onPress={() => {
            invoke(
              'reply',
              () => {
                latest.current.onReply?.()
              },
              true
            )
          }}
        />
      )}
      {has('edit') && props.onEdit != null && (
        <Button
          label={lstrings.chat_edit}
          kind="text"
          onPress={() => {
            invoke('edit', () => latest.current.onEdit?.(), true)
          }}
        />
      )}
      {has('copy') && (
        <Button
          label={
            props.desktop === true
              ? lstrings.chat_copy_text
              : lstrings.chat_copy
          }
          kind="text"
          disabled={copying}
          onPress={() => {
            copy('copy', latest.current.onCopy, lstrings.chat_copy_failed)
          }}
        />
      )}
      {has('savePhotos') && (
        <Button
          label={lstrings.chat_save_photos}
          kind="text"
          onPress={() => {
            invoke('savePhotos', () => latest.current.onSavePhotos?.())
          }}
        />
      )}
      {has('copyPhoto') && (
        <Button
          label={lstrings.chat_copy_photo}
          kind="text"
          disabled={copying}
          onPress={() => {
            copy(
              'copyPhoto',
              latest.current.onCopyPhoto,
              lstrings.chat_photo_copy_failed
            )
          }}
        />
      )}
      {has('downloadPhotos') && (
        <Button
          label={lstrings.chat_download_photos}
          kind="text"
          onPress={() => {
            invoke('downloadPhotos', () => latest.current.onDownloadPhotos?.())
          }}
        />
      )}
      {(has('pin') || has('unpin')) && (
        <Button
          label={has('unpin') ? lstrings.chat_unpin : lstrings.chat_pin}
          kind="text"
          onPress={() => {
            invoke(has('unpin') ? 'unpin' : 'pin', () =>
              latest.current.onPin?.(!has('unpin'))
            )
          }}
        />
      )}
      {(has('delete') || has('deleteForEveryone')) && (
        <Button
          label={lstrings.chat_delete}
          kind="text"
          textColor={theme.dangerColor}
          onPress={() => {
            if (takes()) setConfirming(true)
          }}
        />
      )}
      {(['report', 'block', 'reportAndBlock'] as const).map(action =>
        has(action) && props.onSafetyAction != null ? (
          <Button
            key={action}
            label={
              action === 'block'
                ? lstrings.chat_block
                : action === 'report'
                  ? lstrings.chat_report
                  : lstrings.chat_report_and_block
            }
            kind="text"
            textColor={theme.dangerColor}
            onPress={() => {
              if (takes())
                dismiss(() => {
                  latest.current.onSafetyAction?.(action)
                })
            }}
          />
        ) : null
      )}
    </>
  )
  if (props.desktop === true)
    return (
      <ChatAnchoredMenu
        anchor={props.anchor}
        label={label}
        closing={gone}
        onClosed={finish}
        onClose={() => {
          dismiss()
        }}
      >
        <View
          {...(gone ? OUT_OF_SIGHT : undefined)}
          style={gone && styles.unseen}
        >
          <View style={{ gap: theme.rem(0.125) }}>
            {confirming ? confirmation : rows}
          </View>
          <Reveal
            brisk
            testID="chat-message-copy-failed"
            shown={error != null && !confirming}
            gapBefore={theme.rem(0.125)}
          >
            {failure}
          </Reveal>
        </View>
      </ChatAnchoredMenu>
    )
  const selected = (
    <>
      {props.selected ?? (
        <View style={styles.selected}>
          <Text style={styles.detail}>{name}</Text>
          <Text style={styles.detail} numberOfLines={5}>
            {props.message.body}
          </Text>
        </View>
      )}
    </>
  )
  // Leaving, the preview stays the message as it was opened: an own Delete
  // marks it removed in the render that starts the exit.
  if (!closing || shownSelected.current == null)
    shownSelected.current = selected
  // On the spotlight the actions fade out where they stand and the
  // confirmation fades in in their place, while the panel eases to its new
  // height; each keeps the gap of the column that measures it. Leaving with
  // the whole spotlight, they leave with its fade, not one of their own.
  const children = confirming ? (
    <Animated.View
      key="confirmation"
      entering={FADE_IN}
      style={{ gap: theme.rem(0.25) }}
    >
      {confirmation}
    </Animated.View>
  ) : (
    <Animated.View
      key="actions"
      exiting={closing ? undefined : FADE_OUT}
      style={{ gap: theme.rem(0.25) }}
    >
      {rows}
      <Reveal
        testID="chat-message-copy-failed"
        shown={error != null}
        // The panel's own height eases for it: grown here too, the measured
        // column would report a new height on every frame.
        still
        gapBefore={theme.rem(0.25)}
      >
        {failure}
      </Reveal>
    </Animated.View>
  )
  return (
    <MessageActionOverlay
      label={label}
      source={props.source}
      mine={props.message.mine}
      closing={closing || gone}
      focusHandoff={focusHandoff && !gone}
      onClose={() => {
        dismiss()
      }}
      onClosed={finish}
      reactions={!confirming && has('react') ? reactions : undefined}
      selected={
        <View
          {...(gone ? OUT_OF_SIGHT : undefined)}
          style={gone && styles.unseen}
        >
          {shownSelected.current}
        </View>
      }
    >
      <View
        {...(gone ? OUT_OF_SIGHT : undefined)}
        style={gone && styles.unseen}
      >
        {children}
      </View>
    </MessageActionOverlay>
  )
}
/** The confirmation mounts inside the portal, after its controls exist. */
function DeleteConfirmation(props: {
  onClose: () => void
  onDelete: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const cancel = useRef<React.ComponentRef<typeof View>>(null)
  useEffect(() => {
    focusPopupControl(cancel.current)
  }, [])
  return (
    <>
      <Text style={styles.detail}>{lstrings.chat_delete_confirm}</Text>
      <Button
        label={lstrings.chat_delete}
        kind="text"
        textColor={theme.dangerColor}
        onPress={props.onDelete}
      />
      <View ref={cancel}>
        <Button
          label={lstrings.chat_cancel}
          kind="text"
          onPress={props.onClose}
        />
      </View>
    </>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  reactions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderRadius: theme.rem(1.5),
    backgroundColor: theme.cardBackgroundColor,
    padding: theme.rem(0.25),
    minHeight: theme.rem(3)
  },
  reaction: {
    width: theme.rem(2.5),
    height: theme.rem(2.5),
    alignItems: 'center',
    justifyContent: 'center'
  },
  emoji: { fontSize: theme.rem(1.375), color: theme.primaryTextColor },
  unseen: { opacity: 0 },
  selected: {
    borderRadius: theme.rem(1),
    backgroundColor: theme.cardBackgroundColor,
    padding: theme.rem(0.75),
    gap: theme.rem(0.25)
  },
  detail: {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    padding: theme.rem(0.25)
  },
  error: {
    color: theme.dangerColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  }
}))
