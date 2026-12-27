import type { CodegenTypes, TurboModule } from 'react-native'
import { TurboModuleRegistry } from 'react-native'

/** A small JPEG in the app's cache, which the caller deletes. */
export interface VideoPosterFile {
  uri: string
  width: CodegenTypes.Int32
  height: CodegenTypes.Int32
}

export interface Spec extends TurboModule {
  /** A frame of the video at `uri`, for its poster; rejects when it has none. */
  make: (uri: string) => Promise<VideoPosterFile>
}
export default TurboModuleRegistry.get<Spec>('NativeChatVideoPoster')
