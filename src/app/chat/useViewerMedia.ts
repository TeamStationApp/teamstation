import { useEffect, useRef, useState } from 'react'

import type { AttachmentRef } from '../../common/chatContent'
import {
  type AttachmentViewProps,
  type ChatFileOps,
  openFile,
  useOpened,
  useSameFile
} from './AttachmentView'
import { isPhoto, type OpenedFile, openedMediaOf } from './openedMedia'

/**
 * The file of a full-screen page, held for as long as the page is there: its
 * own hold, so a row of the history that goes takes nothing away. What a tile
 * has opened already is there from the first render.
 */
export function useViewerMedia(
  given: AttachmentRef,
  wanted: boolean,
  engine: AttachmentViewProps['engine'],
  files: ChatFileOps
): { file: OpenedFile | undefined; failed: boolean; retry: () => void } {
  const attachment = useSameFile(given) ?? given
  const store = openedMediaOf(engine, files)
  const first = useRef<OpenedFile | undefined>(undefined)
  const [began] = useState(wanted)
  const looked = useRef(false)
  if (!looked.current) {
    looked.current = true
    if (began) first.current = store.peek(attachment)
  }
  const { uri, failed, retry } = useOpened(
    attachment,
    openFile,
    engine,
    files,
    wanted
  )
  const own = uri ?? (wanted && !failed ? first.current?.uri : undefined)
  // Once it has a hold of its own, or none any more, that one is what counts.
  if (uri != null || !wanted) first.current = undefined
  const [measured, setMeasured] = useState<OpenedFile | undefined>(
    first.current
  )
  const { width, height } = attachment
  const says = width != null && height != null && width > 0 && height > 0
  useEffect(() => {
    if (uri == null || says || !isPhoto(attachment)) return
    let live = true
    store.measure(attachment).then(
      found => {
        if (live && found?.uri === uri) setMeasured(found)
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [uri, says, attachment, store])
  return {
    file:
      own == null ? undefined : measured?.uri === own ? measured : { uri: own },
    failed,
    retry
  }
}
