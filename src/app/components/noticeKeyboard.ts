import { type SharedValue, useSharedValue } from 'react-native-reanimated'

/** The keyboard as a notice sees it. */
export interface NoticeKeyboard {
  /**
   * How much of the window's foot the keyboard covers, as a negative number.
   * On iOS it is the keyboard's whole height, so in an iPad window whose foot
   * is above the screen's it is that much too tall, as for Search's dock;
   * a notice stops under the window's top.
   */
  height: SharedValue<number>
  /** How far open the keyboard is, 0 to 1. */
  open: SharedValue<number>
}

/**
 * A browser's notices stay where they are, a phone browser's too: its
 * keyboard is not handled (`noticeKeyboard.native.ts` is the apps').
 */
export function useNoticeKeyboard(_insetBottom: number): NoticeKeyboard {
  const height = useSharedValue(0)
  const open = useSharedValue(0)
  return { height, open }
}
