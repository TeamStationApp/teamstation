import type { CodegenTypes, TurboModule } from 'react-native'
import { TurboModuleRegistry } from 'react-native'

/**
 * Places a conversation's Android views before the frame that is about to
 * draw, with no commit of the shadow tree. Codegen contract; the caller
 * (`composerRide.native.ts`) performs the optional lookup.
 *
 * The methods answer at once, on the UI thread only, and false means nothing
 * was placed. `mark` is the conversation's own marker view. Each call carries
 * a new `stamp`, which the marker's style then shows as points of
 * translation: once it does, the other styles are on screen too, and the
 * module lets go of every view.
 *
 * Every change is told, also while the conversation is not the one on screen:
 * React would not bring back a view left at an older place. `begin` is false
 * then, and the place is written at once, with nothing held for a frame.
 */
export interface Spec extends TurboModule {
  /** Moves a view down by `y` points, and sets its opacity. */
  move: (
    mark: CodegenTypes.Double,
    stamp: CodegenTypes.Double,
    viewTag: CodegenTypes.Double,
    y: CodegenTypes.Double,
    opacity: CodegenTypes.Double,
    begin: boolean
  ) => boolean
  /** Sets a scroll view's end inset, and its offset unless that is negative. */
  scroll: (
    mark: CodegenTypes.Double,
    stamp: CodegenTypes.Double,
    viewTag: CodegenTypes.Double,
    inset: CodegenTypes.Double,
    offset: CodegenTypes.Double,
    begin: boolean
  ) => boolean
  /** Lets go of the conversation's views at once. */
  release: (mark: CodegenTypes.Double) => boolean
}
export default TurboModuleRegistry.get<Spec>('TSComposerRide')
