import type React from 'react'

/** What a player answers to beside its own controls. */
export interface ChatPlayer {
  /** Its page has been left: it stays where it is until the person plays it. */
  pause: () => void
  /**
   * The share sheet is about to cover it. It still counts as playing, if it
   * was: what stops it is not the person.
   */
  pauseForSheet: () => void
  /** The sheet has gone: it plays on if it was playing, and still may. */
  sheetClosed: (plays: boolean) => void
}

/** What both video twins take: where the opened file is, and its box. */
export interface ChatVideoProps {
  /** A Blob URL on the web, a `file://` cache path on a phone. */
  uri: string
  width: number
  height: number
  label: string
  /** Whoever shows it is closing: its player is taken out at once. */
  stopped?: boolean
  player?: React.Ref<ChatPlayer>
  /** On the web, the element that the tap which opened it made. */
  element?: HTMLVideoElement
  /** Its picture's own size, once a phone's player knows it. */
  onSize?: (size: { width: number; height: number }) => void
  /** It has a frame to show. */
  onShows?: () => void
  /** It cannot be played, or the browser would not start it. */
  onError?: () => void
  /** On a phone, it goes into the platform's own full screen, or leaves it. */
  onFullscreen?: (full: boolean) => void
}
