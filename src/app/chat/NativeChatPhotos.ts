import type { CodegenTypes, TurboModule } from 'react-native'
import { TurboModuleRegistry } from 'react-native'

/** A photo's file in the app's cache, and what the library calls it. */
export interface SavedPhoto {
  path: string
  name: string
  contentType: string
}

export interface Spec extends TurboModule {
  /**
   * Opens the system's share sheet on a file in the app's cache, and answers
   * once it is open. The rectangle, the pressed button's place in the window,
   * is what an iPad's sheet points at.
   */
  share: (
    path: string,
    contentType: string,
    x: CodegenTypes.Double,
    y: CodegenTypes.Double,
    width: CodegenTypes.Double,
    height: CodegenTypes.Double
  ) => Promise<void>
  /** Answers when that sheet has gone; at once with none open. */
  shareClosed: () => Promise<void>
  /**
   * Whether the Copy that the app itself adds to Android's sheet does
   * anything. Not until it is told so.
   */
  allowCopy: (allowed: boolean) => void
  /**
   * Whether photos may be added to the library. An iPhone asks the person the
   * first time, for adding alone.
   */
  requestSave: () => Promise<boolean>
  /** Adds the photos to the library, in this order: all of them, or none. */
  savePhotos: (photos: SavedPhoto[]) => Promise<void>
}
export default TurboModuleRegistry.get<Spec>('TSChatPhotos')
