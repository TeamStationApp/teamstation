import type { ViewStyle } from 'react-native'

/** What keeps a scene out of sight: on the scene, and on the clip around it. */
export interface HiddenScene {
  scene?: ViewStyle
  clip?: ViewStyle
}

/**
 * How a scene under the top is kept out of sight while it stays mounted and
 * laid out, on `os` and for scenes `width` wide.
 *
 * In a browser it keeps its layout, and with it its scrollers' places: a
 * browser drops a scroller's offset when it is taken out of layout
 * (`display: none`), so Back would show the covered screen at its top. A
 * hidden scene takes no pointer and no Tab focus.
 *
 * On iOS it waits beside the screen at its full opacity, where the
 * navigator's container cuts it off. iOS never draws Liquid Glass made under
 * a transparent parent, not even once that parent is opaque, and a covered
 * scene can have its glass made while it waits: a full-screen modal takes
 * every scene out of the window and puts it back, and a scene two deep is
 * mounted again covered. At `opacity: 0` its strips would come back with no
 * pill.
 *
 * Only the clip is moved, by a plain style: the scene's own transform is the
 * move's, and the clip is back in place in the commit that begins one, while
 * the top still covers all of it.
 */
export function hiddenScene(os: string, width: number): HiddenScene {
  if (os === 'web')
    return { scene: { visibility: 'hidden' } as unknown as ViewStyle }
  if (os === 'ios') return { clip: { transform: [{ translateX: 2 * width }] } }
  return { scene: { opacity: 0 } }
}
