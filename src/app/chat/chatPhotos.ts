import type { AttachmentRef } from '../../common/chatContent'

/**
 * A chat's photo or video handed to the system. A browser has no share sheet
 * to depend on, so it shares none. The phones' twin is `chatPhotos.native.ts`.
 */

/** Whether the viewer has Share here. */
export const canShareMedia: boolean = false

export interface MediaShare {
  attachment: Pick<AttachmentRef, 'fileName' | 'contentType' | 'size'>
  /** Where the opened file is. It is copied, so it may be let go after. */
  uri: string
  /** The pressed button's place in the window. */
  anchor: { x: number; y: number; width: number; height: number }
  /** Asked right before the sheet opens, after everything that takes time. */
  may: () => boolean
  /** Runs right after that, as the sheet is about to open. */
  onOpens: () => void
}

/** What a platform's twin does, for the viewer to be given another's. */
export interface MediaSharing {
  canShareMedia: boolean
  shareMedia: (media: MediaShare) => Promise<boolean>
  shareClosed: () => Promise<void>
  allowCopy: (allowed: boolean) => void
}

/** Opens the share sheet, and answers whether it did. */
export async function shareMedia(_media: MediaShare): Promise<boolean> {
  throw new Error('A browser shares nothing')
}

/** Answers when the sheet has gone. */
export async function shareClosed(): Promise<void> {}

/** Whether the app's own Copy, in the sheet of an Android phone, copies. */
export function allowCopy(_allowed: boolean): void {}
