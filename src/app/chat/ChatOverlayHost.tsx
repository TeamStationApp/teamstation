import React, {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, View } from 'react-native'

import { useChatOverlayCommit } from './chatWebInteractions'

interface OverlayEntry {
  /** Its portal's: what it draws stays the same views for as long. */
  key: string
  node: React.ReactNode
  modal: boolean
}

interface OverlayPlaces {
  set: React.Dispatch<React.SetStateAction<OverlayEntry | null>>
  /** Draws what a portal leaves behind, until told that it is over. */
  linger: (key: string, make: (over: () => void) => React.ReactNode) => void
}

const OverlayContext = createContext<OverlayPlaces | undefined>(undefined)

/** How long what a portal leaves behind may take. */
const LINGER_MS = 300

/** Whether an overlay holds the host's one place, closing ones included. */
const OverlayBusyContext = createContext(false)

export function useChatOverlayBusy(): boolean {
  return useContext(OverlayBusyContext)
}

/** A same-window host lets Android's native blur sample the actual chat. */
export function ChatOverlayHost({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const [overlay, setOverlay] = useState<OverlayEntry | null>(null)
  const [left, setLeft] = useState<OverlayEntry[]>([])
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const running = timers.current
    return () => {
      for (const timer of running) clearTimeout(timer)
    }
  }, [])
  const places = useMemo<OverlayPlaces>(
    () => ({
      set: setOverlay,
      linger: (key, make) => {
        const over = (): void => {
          clearTimeout(timer)
          timers.current.delete(timer)
          setLeft(entries => entries.filter(entry => entry.key !== key))
        }
        const timer = setTimeout(over, LINGER_MS)
        timers.current.add(timer)
        const node = make(over)
        if (node == null) over()
        else setLeft(entries => [...entries, { key, node, modal: false }])
      }
    }),
    []
  )
  const modal = overlay?.modal === true
  // iOS ends editing when the focused composer leaves the window or loses
  // interaction, so opening message actions would drop the keyboard. The chat
  // view is never flattened, or the modal props below would re-parent it under
  // a new native view, and 'box-only' swallows touches where 'none' would turn
  // interaction off.
  const hiddenTouches = Platform.OS === 'web' ? 'none' : 'box-only'
  return (
    <OverlayContext.Provider value={places}>
      <OverlayBusyContext.Provider value={overlay != null}>
        <View style={{ flex: 1 }}>
          <View
            aria-hidden={modal}
            collapsable={false}
            style={{ flex: 1 }}
            pointerEvents={modal ? hiddenTouches : 'auto'}
            accessibilityElementsHidden={modal}
            importantForAccessibility={modal ? 'no-hide-descendants' : 'auto'}
          >
            {children}
          </View>
          {/* One that opens beside what another has left takes its own place,
              and neither is made anew. */}
          {[...left, ...(overlay == null ? [] : [overlay])].map(entry => (
            <React.Fragment key={entry.key}>{entry.node}</React.Fragment>
          ))}
        </View>
      </OverlayBusyContext.Provider>
    </OverlayContext.Provider>
  )
}

export function ChatOverlayPortal({
  children,
  modal = true,
  lingers
}: {
  children: React.ReactNode
  modal?: boolean
  /**
   * Asked as it goes for good: what of it is still to be drawn for a moment,
   * the same views, taking no touch and holding no place.
   */
  lingers?: (over: () => void) => React.ReactNode
}): React.ReactElement | null {
  const places = useContext(OverlayContext)
  const host = places?.set
  const key = useId()
  // The web twin publishes controls before React restores their DOM values.
  useChatOverlayCommit(() => {
    if (host == null) return
    const entry = { key, node: children, modal }
    host(entry)
    // Only its own: another overlay may have taken the place since.
    return () => {
      host(current => (current === entry ? null : current))
    }
  }, [host, key, children, modal])
  const leaves = useRef(lingers)
  leaves.current = lingers
  useChatOverlayCommit(
    () => () => {
      const make = leaves.current
      if (make != null) places?.linger(key, make)
    },
    [places, key]
  )
  return host == null ? <>{children}</> : null
}
