import { useEffect, useState } from 'react'

import type { ChatFileOps } from './AttachmentView'
import type { StagedFile } from './chatFileTypes'

/** What a staged file's tile shows of it: a photo itself, and a video's poster. */
export function useDraftPreview(
  file: StagedFile | undefined,
  files: Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>
): string | undefined {
  const [preview, setPreview] = useState<{ of: string; uri: string }>()
  const id = file?.stagedId
  useEffect(() => {
    if (file == null) return
    const picture = file.contentType.startsWith('image/') ? file : file.poster
    if (picture == null) return
    let live = true
    let made: string | undefined
    files
      .bytesUri(
        picture.bytes,
        picture.contentType,
        picture === file ? file.fileName : 'poster.jpg'
      )
      .then(uri => {
        if (live) {
          made = uri
          setPreview({ of: file.stagedId, uri })
        } else files.releaseUri(uri).catch(() => undefined)
      })
      .catch(() => undefined)
    return () => {
      live = false
      if (made != null) files.releaseUri(made).catch(() => undefined)
    }
    // A staged file never changes under its id.
  }, [id, files])
  return id != null && preview?.of === id ? preview.uri : undefined
}
