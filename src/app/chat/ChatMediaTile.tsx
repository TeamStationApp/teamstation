import React, { useRef, useState } from 'react'
import {
  ActivityIndicator,
  type GestureResponderEvent,
  Image,
  type ImageStyle,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle
} from 'react-native'

import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { PlayDisc } from '../components/PlayDisc'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import type { MessagePressGesture } from './chatInteractionModel'
import { sizeLabel } from './chatModel'
import { ChatScale } from './ChatScale'

/** How much of its square a video's mark takes. */
const DISC_PART = 0.4
/** How far the words in a square grow with the phone's text size. */
const MOST_TEXT = 1.4

export interface ChatMediaTileProps {
  side: number
  /** What it holds; not known yet of a file still being picked. */
  kind?: 'photo' | 'video' | 'document'
  /** It stands in the person's own bubble, in whose fill the grey is lost. */
  sent?: boolean
  /** Its file's name. The line for it is there from the start. */
  name?: string
  /** It lies over a history, which would show through the name's line. */
  nameFill?: boolean
  /** The picture: the photo itself, or a video's poster. */
  uri?: string
  /** A document's size in bytes. */
  bytes?: number
  /** A spinner takes the place of what is in the square. */
  busy?: boolean
  /** The words of a failure do. */
  failed?: boolean
  onRetry?: () => void
  /** The control at its corner. */
  remove?: { label: string; onPress: () => void }
  /** What a screen reader says of it: its file's name if left out. */
  label?: string
  hint?: string
  onPress?: (event: GestureResponderEvent) => void
  /** The square itself, without the line under it. */
  squareRef?: React.Ref<React.ComponentRef<typeof View>>
  gesture?: MessagePressGesture
  onPicture?: (drawn: boolean) => void
  testID?: string
  pictureID?: string
  /** Over the whole square. */
  children?: React.ReactNode
}

/**
 * A photo, a video or a file as a square, its name on a line underneath: in a
 * draft's tray and in a posted message. At rest it is made of plain views, for
 * a history draws many of them; only what changes is given one that fades.
 */
export function ChatMediaTile(props: ChatMediaTileProps): React.ReactElement {
  const { side, kind, name, uri, remove, hint, onPress, onRetry } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const busy = props.busy === true
  const failed = props.failed === true
  const label = props.label ?? name
  const square = { width: side, height: side }
  const disc = Math.round(side * DISC_PART)
  const says =
    label == null || kind == null
      ? {}
      : {
          accessible: true,
          accessibilityLabel: label,
          accessibilityHint: hint
        }
  // A screen reader takes what it says for the whole square, and would not
  // reach a control inside it. Where it is pressed, the press says it.
  const whole = remove == null && !failed
  const inside = whole ? {} : says
  const clear = !busy && !failed
  const content = (
    <>
      <Backdrop
        uri={uri}
        side={side}
        fill={props.sent === true ? styles.sentFill : styles.fill}
        covered={failed}
        says={inside}
        testID={props.pictureID}
        onDrawn={props.onPicture}
      />
      <ChatScale
        plain
        shown={kind === 'document' && clear}
        from={1}
        fadesIn
        style={styles.layer}
      >
        <View {...inside} style={[styles.layer, styles.document]}>
          <ButtonIcon
            name="description"
            size={2}
            maxArtworkSize={side * DISC_PART}
            color={theme.secondaryTextColor}
          />
          <Text
            style={styles.size}
            numberOfLines={1}
            maxFontSizeMultiplier={MOST_TEXT}
          >
            {sizeLabel(props.bytes ?? 0)}
          </Text>
        </View>
      </ChatScale>
      <ChatScale
        plain
        shown={kind === 'video' && clear}
        from={1}
        fadesIn
        style={styles.layer}
      >
        <View {...inside} style={styles.layer}>
          <PlayDisc size={disc} />
        </View>
      </ChatScale>
      <ChatScale plain shown={busy} from={1} fadesIn style={styles.layer}>
        {kind === 'video' ? (
          // Over any frame, as the mark it takes the place of.
          <View style={[styles.disc, { width: disc, height: disc }]}>
            <ActivityIndicator color="#ffffff" />
          </View>
        ) : (
          <ActivityIndicator color={theme.secondaryTextColor} />
        )}
      </ChatScale>
      <ChatScale
        plain
        shown={failed}
        from={1}
        fadesIn
        style={[
          styles.layer,
          styles.failure,
          remove != null && styles.underRemove
        ]}
      >
        <Text
          style={styles.failed}
          numberOfLines={3}
          maxFontSizeMultiplier={MOST_TEXT}
        >
          {lstrings.chat_attachment_failed}
        </Text>
        {onRetry != null && (
          <View style={styles.retry}>
            <Button
              label={lstrings.common_retry}
              kind="text"
              small
              // As wide as the smallest tile, whose words it fits at full size.
              shape="rounded"
              fit={0.6}
              style={styles.retryButton}
              onPress={onRetry}
            />
          </View>
        )}
      </ChatScale>
      {/* Over the square, so what fades in it is never made anew as it takes
          presses or no longer does. */}
      {onPress != null && !failed && (
        <Pressable
          {...props.gesture?.pressProps}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={hint}
          onPress={event => {
            onPress(event)
          }}
          style={styles.layer}
        />
      )}
      {props.children}
      {remove != null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={remove.label}
          onPress={() => {
            remove.onPress()
          }}
          style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
        >
          <View style={[styles.disc, styles.removeDisc]}>
            <ButtonIcon
              name="close"
              size={1}
              maxArtworkSize={theme.rem(1.125)}
              color="#ffffff"
            />
          </View>
        </Pressable>
      )}
    </>
  )
  return (
    <View testID={props.testID} style={{ width: side }}>
      <View
        ref={props.squareRef}
        collapsable={false}
        {...(whole && onPress == null ? says : {})}
        {...(whole && kind === 'photo' && onPress == null
          ? { accessibilityRole: 'image' as const }
          : {})}
        style={square}
      >
        {content}
      </View>
      <NameLine
        name={name}
        said={kind != null && !failed}
        fill={props.nameFill === true}
      />
    </View>
  )
}

/**
 * The file's name. One not known at first fades in on the line kept for it.
 * Where the square says it already (`said`), a screen reader skips it.
 */
function NameLine(props: {
  name: string | undefined
  said: boolean
}): React.ReactElement {
  const { name, said, fill } = props
  const styles = getStyles(useTheme())
  fill: boolean
  const unknown = useRef(name == null)
  const line = (words: string, hidden: boolean): React.ReactElement => (
    <Text
      style={[styles.name, fill && words.trim() !== '' && styles.nameFill]}
      numberOfLines={1}
      ellipsizeMode="tail"
      aria-hidden={hidden || undefined}
      accessible={!hidden}
      importantForAccessibility={hidden ? 'no' : 'auto'}
    >
      {words}
    </Text>
  )
  if (!unknown.current) return line(name ?? '', said)
  return (
    <View>
      {line('\u00a0', true)}
      <ChatScale
        shown={name != null}
        from={1}
        fadesIn
        style={StyleSheet.absoluteFill}
      >
        {line(name ?? '', said)}
      </ChatScale>
    </View>
  )
}

/**
 * The grey of the square, and the picture under it: once that is drawn the grey
 * fades off it and is gone, so a picture needs no view that fades for as long
 * as it shows.
 */
function Backdrop(props: {
  uri: string | undefined
  side: number
  fill: StyleProp<ViewStyle & ImageStyle>
  /** The grey is over the picture, for words to be read on. */
  covered: boolean
  says: object
  testID: string | undefined
  onDrawn: ((drawn: boolean) => void) | undefined
}): React.ReactElement {
  const { uri, side, fill, onDrawn } = props
  const styles = getStyles(useTheme())
  const [drawn, setDrawn] = useState<string>()
  return (
    <>
      {uri != null && (
        <Image
          key={uri}
          {...props.says}
          testID={props.testID}
          source={{ uri }}
          resizeMode="cover"
          // Android's own fade would come under the grey's.
          fadeDuration={0}
          onLoad={() => {
            setDrawn(uri)
            onDrawn?.(true)
          }}
          onError={() => {
            onDrawn?.(false)
          }}
          style={[styles.square, fill, { width: side, height: side }]}
        />
      )}
      <ChatScale
        plain
        testID="chat-tile-backdrop"
        shown={props.covered || uri == null || drawn !== uri}
        from={1}
        fadesIn
        goesIn={180}
        style={[styles.layer, styles.square, fill]}
      >
        {null}
      </ChatScale>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // Under a picture that has clear parts it stays.
  square: { borderRadius: theme.rem(theme.radiusRem) },
  fill: { backgroundColor: theme.inactiveBackgroundColor },
  sentFill: { backgroundColor: theme.cardBackgroundColor },
  layer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center'
  },
  document: {
    gap: theme.rem(theme.spaceXsRem),
    borderRadius: theme.rem(theme.radiusRem),
    backgroundColor: theme.containerBackgroundColor
  },
  size: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor
  },
  failure: { paddingHorizontal: theme.rem(theme.spaceXsRem) },
  failed: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    lineHeight: theme.rem(0.9375),
    textAlign: 'center',
    color: theme.dangerColor
  },
  retry: { alignSelf: 'stretch' },
  retryButton: { paddingHorizontal: 0 },
  // Clear of the control at the corner.
  underRemove: { justifyContent: 'flex-end' },
  // As large as a finger, with its disc in the tile's corner.
  remove: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 44,
    height: 44,
    alignItems: 'flex-end',
    padding: theme.rem(theme.spaceXsRem)
  },
  removeDisc: { width: theme.rem(1.5), height: theme.rem(1.5) },
  disc: {
    borderRadius: theme.radiusPill,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { opacity: 0.6 },
  name: {
    paddingTop: theme.rem(0.125),
    // Clear of the name beside it.
    paddingRight: theme.rem(theme.spaceXsRem),
  },
  nameFill: {
    paddingLeft: theme.rem(theme.spaceXsRem),
    borderRadius: theme.rem(0.375),
    backgroundColor: theme.containerBackgroundColor,
    overflow: 'hidden'
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.primaryTextColor
  }
}))
