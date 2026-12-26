import type React from 'react'

import type { ScreenProps } from './Screen'
import type { FadeWith } from './usePageKeyboard'

export interface StickySectionLayoutProps {
  hero: React.ReactNode
  sections: React.ReactNode
  children: React.ReactNode
  onScroll: () => void
  wide?: boolean
  scrollRef?: ScreenProps['scrollRef']
  /** As `usePageKeyboard`'s: undefined but on Android. */
  fadeRef?: React.RefObject<FadeWith | undefined>
  contentStyle?: ScreenProps['contentStyle']
  pagedList?: boolean
}
