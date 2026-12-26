import React, { useEffect, useRef, useState } from 'react'
import { Image, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { tsLogoSource } from '../assets'
import { CardThemeScope } from '../components/ActionRow'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { readPicked } from './chatFiles'
import type { ChatDropTargetProps } from './chatFileTypes'

/** A single stable file-only overlay for this open conversation's pane. */
export function ChatDropTarget(props: ChatDropTargetProps): React.ReactElement {
  const target = useRef<React.ComponentRef<typeof View>>(null)
  const latest = useRef(props)
  latest.current = props
  const [active, setActive] = useState(false)
  const styles = getStyles(useTheme())
  useEffect(() => {
    const pane = target.current
    if (!(pane instanceof HTMLElement)) return
    let depth = 0
    const clear = (): void => {
      depth = 0
      setActive(false)
    }
    const filesOnly = (event: DragEvent): boolean =>
      event.dataTransfer != null &&
      (Array.from(event.dataTransfer.types).includes('Files') ||
        Array.from(event.dataTransfer.items).some(
          item => item.kind === 'file'
        ) ||
        event.dataTransfer.files.length > 0)
    const enter = (event: DragEvent): void => {
      if (!filesOnly(event)) return
      event.preventDefault()
      depth += 1
      setActive(true)
    }
    const over = (event: DragEvent): void => {
      if (!filesOnly(event)) return
      event.preventDefault()
      if (event.dataTransfer != null) event.dataTransfer.dropEffect = 'copy'
      setActive(true)
    }
    const leave = (event: DragEvent): void => {
      depth = Math.max(0, depth - 1)
      if (
        event.relatedTarget instanceof Node &&
        pane.contains(event.relatedTarget)
      )
        return
      const bounds = pane.getBoundingClientRect()
      if (
        depth === 0 ||
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom
      )
        clear()
    }
    const drop = (event: DragEvent): void => {
      if (!filesOnly(event)) {
        clear()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      clear()
      const files = Array.from(event.dataTransfer!.files)
      const current = latest.current
      if (current.disabledReason != null)
        current.onReject(current.disabledReason)
      else
        current.onPrepare(
          async (remaining, signal) =>
            await readPicked(files, undefined, remaining, signal),
          { name: files[0]?.name }
        )
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') clear()
    }
    pane.addEventListener('dragenter', enter)
    pane.addEventListener('dragover', over)
    pane.addEventListener('dragleave', leave)
    pane.addEventListener('drop', drop)
    window.addEventListener('dragend', clear)
    window.addEventListener('blur', clear)
    window.addEventListener('keydown', key)
    return () => {
      pane.removeEventListener('dragenter', enter)
      pane.removeEventListener('dragover', over)
      pane.removeEventListener('dragleave', leave)
      pane.removeEventListener('drop', drop)
      window.removeEventListener('dragend', clear)
      window.removeEventListener('blur', clear)
      window.removeEventListener('keydown', key)
    }
  }, [])
  return (
    <View
      ref={target}
      testID="chat-drop-target"
      style={{ flex: 1, minHeight: 0 }}
    >
      {props.children}
      {active && (
        <Animated.View
          entering={FADE_IN}
          exiting={FADE_OUT}
          pointerEvents="none"
          testID="chat-drop-overlay"
          accessibilityLiveRegion="polite"
          style={[styles.over, styles.overlay]}
        >
          {/* The words stand on the card, not in what makes it translucent. */}
          <View style={[styles.over, styles.card]} />
          <Image
            source={tsLogoSource}
            accessibilityLabel="TeamStation"
            style={styles.logo}
          />
          <CardThemeScope>
            <OverlayWords />
          </CardThemeScope>
        </Animated.View>
      )}
    </View>
  )
}

function OverlayWords(): React.ReactElement {
  const styles = getStyles(useTheme())
  return <Text style={styles.words}>{lstrings.chat_drop_to_attach}</Text>
}

const getStyles = cacheStyles((theme: Theme) => ({
  over: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  overlay: {
    zIndex: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.rem(1)
  },
  card: { backgroundColor: theme.cardBackgroundColor, opacity: 0.92 },
  logo: { width: theme.rem(4), height: theme.rem(4) },
  words: {
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.25)
  }
}))
