import React, {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, View } from 'react-native'

import { ButtonIcon } from '../components/ButtonIcon'
import { Modal } from '../components/Modal'
import { lstrings } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { RichFrame } from './RichFrame'
import { useTessOverlay } from './TessOverlay'
import type { Place } from './TessOverlayLayer'

/** A view on the screen, whose place in the window is read as it moves. */
type Placed = RefObject<React.ComponentRef<typeof View> | null>

/**
 * The scrolling list the chat's controls are in: one scrolled out of it is
 * nowhere to go back to.
 */
export const ControlListContext = createContext<Placed | null>(null)

/** Where a view is in the window; none for one gone, or not laid out. */
function placeOf(view: Placed | null): Place | undefined {
  const node = view?.current
  if (node == null) return
  const { x, y, width, height } = node.getBoundingClientRect()
  return width > 0 && height > 0 ? { x, y, width, height } : undefined
}

export interface RichViewerProps {
  /** The page on show: none closes it. */
  html: string | undefined
  onClose: () => void
  /** The control that opens it, which it grows from and shrinks back to. */
  control: Placed
}

/**
 * A table or chart at full size, scrollable both ways, with a floating X.
 * Over the content pane beside the right-hand Tess column when the Shell
 * provides a place for it, otherwise full screen. Its owner keeps it drawn
 * while it is closed, so that it leaves along the path it came by: over the
 * pane the layer shrinks back to its control (`TessOverlayHost`), and full
 * screen the modal fades out.
 */
export function RichViewer({
  html,
  onClose,
  control
}: RichViewerProps): React.ReactElement | null {
  const overlay = useTessOverlay()
  const list = useContext(ControlListContext)
  const key = useId()
  const close = useRef(onClose)
  close.current = onClose
  const open = html != null
  // Where the control last was: it can go, or be scrolled away, meanwhile.
  const last = useRef<Place | undefined>(undefined)
  const from = useCallback((): Place | undefined => {
    const now = placeOf(control)
    const within = placeOf(list)
    if (
      now != null &&
      (within == null ||
        (now.y < within.y + within.height && now.y + now.height > within.y))
    )
      last.current = now
    return last.current
  }, [control, list])
  useEffect(() => {
    if (overlay == null || html == null) return
    const closing = (): void => {
      close.current()
    }
    overlay.show({
      key,
      from,
      close: closing,
      draw: open => <ViewerLayer html={html} open={open} onClose={closing} />
    })
  }, [overlay, html, key, from])
  useEffect(() => {
    if (overlay == null || !open) return
    return () => {
      overlay.hide(key)
    }
  }, [overlay, open, key])
  // The page the modal fades out with.
  const page = useRef(html)
  if (html != null) page.current = html
  const full = open && overlay == null
  const [mounted, setMounted] = useState(full)
  if (full && !mounted) setMounted(true)
  // Android never says that a modal has gone, so there it goes at once.
  if (!full && (!mounted || Platform.OS === 'android')) return null
  return (
    <Modal
      visible={full}
      animationType="fade"
      onRequestClose={onClose}
      onDismiss={() => {
        setMounted(false)
      }}
    >
      <ViewerLayer html={page.current ?? ''} open={full} onClose={onClose} />
    </Modal>
  )
}

function ViewerLayer({
  html,
  open,
  onClose
}: {
  html: string
  /** Off while it goes: it takes no touches, so the page under it can. */
  open: boolean
  onClose: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const insets = useInsets()
  return (
    <View testID="Tess rich viewer" style={styles.layer}>
      <View
        style={[
          styles.frame,
          { paddingTop: insets.top, paddingBottom: insets.bottom }
        ]}
      >
        <RichFrame html={html} interactive={open} />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={lstrings.tess_rich_close}
        onPress={onClose}
        style={({ pressed }) => [
          styles.close,
          { top: insets.top + 12 },
          pressed && styles.pressed
        ]}
      >
        <ButtonIcon name="close" size={1.5} />
      </Pressable>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  layer: { flex: 1, backgroundColor: theme.cardBackgroundColor },
  frame: { flex: 1 },
  close: {
    position: 'absolute',
    right: 12,
    width: theme.rem(3),
    height: theme.rem(3),
    borderRadius: theme.rem(1.5),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.25)'
  },
  pressed: { opacity: 0.6 }
}))
