import type { StreamAccess } from '../../common/api'

/** What a game's camera panel knows, on the web and on a phone. */
export interface CameraPanelKnown {
  /** Null until it is known whether anybody is. */
  signedIn: boolean | null
  /**
   * What the person may do: undefined until it has been read once, null when
   * that read was refused or failed.
   */
  access: StreamAccess | null | undefined
  /** Whether the game's cameras have been read. */
  camerasRead: boolean
  /** Whether there is a camera to list, or a take on this phone. */
  hasCameras: boolean
  /** Whether the game has a video to play. */
  hasVideo: boolean
}

/** What it draws: nothing, "No videos" with what `access` offers, or the cameras. */
export type CameraPanelDrawn =
  | { view: 'nothing' }
  | { view: 'empty'; access: StreamAccess | null }
  | { view: 'cameras' }

export type CameraPanelView = CameraPanelDrawn['view']

const NOTHING: CameraPanelDrawn = { view: 'nothing' }

/**
 * What the panel draws now, having last drawn `last`. For somebody who may
 * film, "No videos" stays as it was until the cameras are read: their read can
 * go on failing after the access one is answered, and the tab would stay blank
 * for as long.
 */
export function cameraPanelView(
  last: CameraPanelDrawn,
  known: CameraPanelKnown
): CameraPanelDrawn {
  const { signedIn, camerasRead, hasCameras, hasVideo } = known
  if (signedIn === null) return NOTHING
  const access = signedIn ? known.access : null
  if (access === undefined) return NOTHING
  if (access?.canFilm !== true)
    return hasVideo ? NOTHING : { view: 'empty', access }
  if (!camerasRead) return !hasVideo && last.view === 'empty' ? last : NOTHING
  return hasVideo || hasCameras
    ? { view: 'cameras' }
    : { view: 'empty', access }
}
