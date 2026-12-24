import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'

import { Button } from '../components'
import { ButtonIcon } from '../components/ButtonIcon'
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
  const [error, setError] = useState(false)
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
  useEffect(() => {
    if (closingNow.current && latest.current.gone === true) return
    if (permissionKey !== initialPermissions.current) latest.current.onClose()
  }, [permissionKey])
  const finish = (): void => {
    if (!live.current) return
    const after = afterClose.current
    afterClose.current = undefined
    latest.current.onClose()
    after?.()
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
  const words = confirming ? (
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
  ) : (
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
            if (!takes() || !latest.current.actions.includes('copy')) return
            setError(false)
            setCopying(true)
            // Invoke before teardown: browser clipboard requires this user gesture.
            let work: Promise<void> | undefined
            try {
              work = latest.current.onCopy?.()
            } catch {
              work = undefined
            }
            if (work == null) {
              setCopying(false)
              setError(true)
              return
            }
            work
              .then(() => {
                dismiss()
              })
              .catch(() => {
                if (live.current && !closingNow.current) setError(true)
              })
              .finally(() => {
                if (live.current && !closingNow.current) setCopying(false)
              })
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
      {error && (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {lstrings.chat_copy_failed}
        </Text>
      )}
    </>
  )
  const children = (
    <View
      {...(gone ? OUT_OF_SIGHT : undefined)}
      style={[
        { gap: theme.rem(props.desktop === true ? 0.125 : 0.25) },
        gone && styles.unseen
      ]}
    >
      {words}
    </View>
  )
  return props.desktop === true ? (
    <ChatAnchoredMenu
      anchor={props.anchor}
      label={label}
      closing={gone}
      onClosed={finish}
      onClose={() => {
        dismiss()
      }}
    >
      {children}
    </ChatAnchoredMenu>
  ) : (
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
          {props.selected ?? (
            <View style={styles.selected}>
              <Text style={styles.detail}>{name}</Text>
              <Text style={styles.detail} numberOfLines={5}>
                {props.message.body}
              </Text>
            </View>
          )}
        </View>
      }
    >
      {children}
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
