import { useEffect, useState } from 'react'

import type { ChatFileOps } from './AttachmentView'
import type { StagedFile } from './chatFileTypes'

/** What a staged file's tile shows of it: a photo itself, and of others nothing. */
export function useDraftPreview(
  file: StagedFile | undefined,
  files: Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>
): string | undefined {
  const [preview, setPreview] = useState<{ of: string; uri: string }>()
  const id = file?.stagedId
  const photo = file?.contentType.startsWith('image/') === true
  useEffect(() => {
    if (file == null || !photo) return
    let live = true
    let made: string | undefined
    files
      .bytesUri(file.bytes, file.contentType, file.fileName)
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
  }, [id, photo, files])
  return id != null && preview?.of === id ? preview.uri : undefined
}
