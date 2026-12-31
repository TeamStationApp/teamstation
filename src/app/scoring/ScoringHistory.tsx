import React, { useEffect, useRef, useState } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type ViewStyle
} from 'react-native'

import type { TagTarget } from '../../common/eventTags'
import { ButtonIcon } from '../components/ButtonIcon'
import { Modal } from '../components/Modal'
import { useInsets } from '../platform/safeArea'
import { useTheme } from '../theme/ThemeContext'
import { FieldMotion, FROM_NOTHING } from './FieldMotion'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import type { PlayDescription } from './playDescription'

export function PencilBox(): React.ReactElement {
  const { scoringSurface: surface } = useTheme()
  return (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: 4,
        backgroundColor: surface.input,
        borderWidth: 1,
        borderColor: surface.border,
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      <ButtonIcon name="edit">
        <Text
          allowFontScaling={false}
          style={{
            color: surface.badges.amber.text,
            fontSize: 16,
            lineHeight: 19
          }}
        >
          ✎
        </Text>
      </ButtonIcon>
    </View>
  )
}

export interface HistoryBounds {
  x: number
  y: number
  width: number
  height: number
}

/** Display wording stays separate from the persistent tag target's identity. */
export interface HistoryRow extends TagTarget {
  display?: PlayDescription
}

/** The space between the list's foot and the Undo button. */
const GAP = 4

/**
 * The recent events over Undo, no wider than the field. It grows out of the
 * button and goes back into it, over a scrim that fades with it; its modal
 * stays up for that long. Its caller keeps it mounted until the modal has
 * gone too (`useLeavingModal`), with the bounds it opened over.
 */
export function HistoryPopup({
  open = true,
  visible = true,
  onDismiss,
  bounds,
  rows,
  viewport,
  fieldWidth,
  onSelect,
  onClose
}: {
  /** False while it goes: it takes no press. */
  open?: boolean
  /** The modal's own, off once the popup has gone back into the button. */
  visible?: boolean
  onDismiss?: () => void
  /** The Undo button, in the window. */
  bounds: HistoryBounds
  rows: HistoryRow[]
  viewport: { width: number; height: number }
  /** How much of the viewport's width, from its left, the field takes. */
  fieldWidth: number
  onSelect: (target: TagTarget) => void
  onClose: () => void
}): React.ReactElement {
  const theme = useTheme()
  const insets = useInsets()
  const overlayRef = useRef<React.ComponentRef<typeof View>>(null)
  const [frame, setFrame] = useState({ x: 0, y: 0, ...viewport })
  const modalSize = useRef<{ width: number; height: number } | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const openedSize = useRef(viewport)
  useEffect(() => {
    if (!open) return
    if (
      viewport.width !== openedSize.current.width ||
      viewport.height !== openedSize.current.height
    )
      onClose()
  }, [open, viewport.width, viewport.height, onClose])
  // The room for the panel: from the window's top down to 4 points above Undo.
  // Measured from the top, a taller window moves nothing.
  const room = Math.max(0, bounds.y - frame.y - GAP)
  // The scoring web route uses viewport-fit=cover, unlike other web routes.
  // CSS env values follow browser safe-area changes without another measurement.
  const maxHeight =
    Platform.OS === 'web'
      ? (`max(0px, calc(${room}px - max(12px, env(safe-area-inset-top, 0px))))` as ViewStyle['maxHeight'])
      : Math.max(0, room - Math.max(12, insets.top))
  const left = Math.max(12, Math.max(12, insets.left) - frame.x)
  // The field's right edge. Beside the box score, it is clear of the inset.
  const right = Math.max(
    12,
    frame.x +
      frame.width -
      fieldWidth +
      (fieldWidth < viewport.width ? 12 : Math.max(12, insets.right))
  )
  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      // Drawn under the bars, like the More menu (DropMenuView): Android
      // otherwise lays an inset Modal out twice, the window and then its
      // insets.
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
      onDismiss={onDismiss}
      supportedOrientations={MODAL_ORIENTATIONS}
    >
      <View
        ref={overlayRef}
        testID="scoring-history-viewport"
        style={{ flex: 1 }}
        onLayout={() => {
          overlayRef.current?.measureInWindow((x, y, width, height) => {
            if (!alive.current || !open || width <= 0 || height <= 0) return
            const prior = modalSize.current
            modalSize.current = { width, height }
            // A rotation closes the history; a second layout in the same
            // orientation (Android's insets arriving) only re-anchors it.
            if (
              Platform.OS !== 'web' &&
              prior != null &&
              prior.width > prior.height !== width > height
            ) {
              onClose()
              return
            }
            setFrame(current =>
              current.x === x &&
              current.y === y &&
              current.width === width &&
              current.height === height
                ? current
                : { x, y, width, height }
            )
          })
        }}
      >
        <FieldMotion
          open={open}
          style={{
            position: 'absolute',
            inset: 0,
            // Android first lays the modal out less its bars, and may draw
            // that: the scrim reaches the screen's foot in it all the same.
            ...(Platform.OS === 'android' ? { minHeight: viewport.height } : {})
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss scoring history"
            onPress={onClose}
            style={{
              flex: 1,
              backgroundColor: theme.overlayBackgroundColor
            }}
          />
        </FieldMotion>
        <View
          testID="scoring-history-frame"
          // Above the panel, a tap is the scrim's. Not in the style: a browser
          // knows no `box-none`, and would drop it.
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            left,
            right,
            top: 0,
            height: room,
            // The panel stands at its foot.
            justifyContent: 'flex-end',
            ...(Platform.OS === 'web'
              ? {
                  left: `max(12px, calc(max(12px, env(safe-area-inset-left, 0px)) - ${frame.x}px))`,
                  right: `max(12px, calc(${frame.x + frame.width - fieldWidth}px + ${fieldWidth < viewport.width ? '12px' : 'max(12px, env(safe-area-inset-right, 0px))'}))`
                }
              : {})
          }}
        >
          <FieldMotion
            open={open}
            from={FROM_NOTHING}
            origin={[bounds.x - frame.x + bounds.width / 2 - left, '100%']}
          >
            <ScoringHistory
              rows={rows}
              onSelect={onSelect}
              maxHeight={maxHeight}
            />
          </FieldMotion>
        </View>
      </View>
    </Modal>
  )
}

/** Chronological rows end with the newest event, directly above Undo. */
export function ScoringHistory({
  rows,
  onSelect,
  maxHeight
}: {
  rows: HistoryRow[]
  onSelect: (target: TagTarget) => void
  maxHeight?: ViewStyle['maxHeight']
}): React.ReactElement {
  const theme = useTheme()
  const surface = theme.scoringSurface
  const [headingHeight, setHeadingHeight] = useState(32)
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  return (
    <View
      testID="scoring-tag-history"
      style={{
        borderRadius: 8,
        backgroundColor: surface.idle,
        borderColor: surface.border,
        borderWidth: 1
      }}
    >
      <Text
        onLayout={event => {
          if (event.nativeEvent.layout.height > 0)
            setHeadingHeight(event.nativeEvent.layout.height)
        }}
        style={{
          color: surface.text,
          fontFamily: theme.regularTextFont,
          fontSize: 12,
          padding: 8
        }}
      >
        Tap event to assign a tag.
      </Text>
      <ScrollView
        ref={scroll}
        testID="scoring-history-older-scroll"
        onLayout={() => {
          scroll.current?.scrollToEnd({ animated: false })
        }}
        onContentSizeChange={() => {
          scroll.current?.scrollToEnd({ animated: false })
        }}
        style={{
          maxHeight:
            maxHeight == null
              ? undefined
              : typeof maxHeight === 'number'
                ? Math.max(0, maxHeight - headingHeight - 2)
                : (`max(0px, calc(${maxHeight} - ${headingHeight + 2}px))` as ViewStyle['maxHeight'])
        }}
      >
        {rows.map(target => {
          const title = target.display?.primary ?? target.title
          const description =
            target.display == null
              ? target.description
              : target.display.secondary
          // The label stands for the row's children, so it reads what the
          // row draws: its title, its description and the tag on its pill.
          // A pitch's description repeats its title, and is read once.
          const label = [
            `Tag event: ${title}`,
            description == null || description === '' || description === title
              ? null
              : description,
            target.tag == null ? null : `tagged ${target.tag}`
          ]
            .filter(part => part != null)
            .join(', ')
          return (
            <Pressable
              key={target.id}
              accessibilityRole="button"
              accessibilityLabel={label}
              testID={`tag-history-${target.id}`}
              onPress={() => {
                onSelect(target)
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 8,
                padding: 8,
                minHeight: 48,
                borderTopColor: surface.divider,
                borderTopWidth: 1
              }}
            >
              <PencilBox />
              <View
                pointerEvents="none"
                style={{ flex: 1, minWidth: 0, gap: 3 }}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    gap: 8
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      color: surface.text,
                      fontFamily: theme.regularTextFont,
                      fontSize: 12,
                      fontWeight: '700'
                    }}
                  >
                    {title}
                  </Text>
                  {target.tag != null && (
                    <View
                      testID={`history-tag-${target.id}`}
                      style={{
                        maxWidth: '40%',
                        flexShrink: 1,
                        minHeight: 16,
                        borderRadius: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 1,
                        borderWidth: 1,
                        borderColor: surface.border,
                        backgroundColor: surface.input
                      }}
                    >
                      <Text
                        style={{
                          color: surface.badges.amber.text,
                          fontFamily: theme.regularTextFont,
                          fontSize: 9,
                          lineHeight: 12
                        }}
                      >
                        {target.tag}
                      </Text>
                    </View>
                  )}
                </View>
                {description != null && description !== '' && (
                  <Text
                    testID={`history-description-${target.id}`}
                    style={{
                      color: surface.secondaryText,
                      fontFamily: theme.regularTextFont,
                      fontSize: 9
                    }}
                  >
                    {description}
                  </Text>
                )}
              </View>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}
