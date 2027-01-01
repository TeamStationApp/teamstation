import React, { useRef, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { ParentPreview } from '../../common/groupLinks'
import type { BreakParentSheetProps } from '../components/BreakParentSheet'
import { BreakParentSheet } from '../components/BreakParentSheet'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { HeldSheet } from '../scoring/useHeldSheet'

/**
 * Breaking a child's parent link from a league or division page: ask the
 * server what would change, show that in the sheet, and apply exactly the
 * reviewed preview when the person confirms.
 */
export function useBreakParent(
  client: TeamStationClient,
  onBroken: () => void,
  copy: Partial<
    Pick<
      BreakParentSheetProps,
      'title' | 'warning' | 'confirmLabel' | 'cancelLabel' | 'danger'
    >
  > = {}
): {
  review: (child: GroupRef, parent: GroupRef) => void
  sheet: React.ReactNode
  error: string
  busy: boolean
} {
  const [preview, setPreview] = useState<ParentPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sheetError, setSheetError] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const begin = useLatestRequest()
  // Both are read at the press: the button crossing to its busy look still
  // takes one, and calls the `apply` it was last drawn with.
  const writing = useRef(false)
  // The preview that can still be answered: its sheet is drawn as it leaves.
  const up = useRef<ParentPreview>(undefined)
  const review = (child: GroupRef, parent: GroupRef): void => {
    if (writing.current) return
    setError('')
    setSheetError('')
    setReviewing(true)
    const current = begin()
    client
      .parentPreview([{ operation: 'detach', child, parent }])
      .then(
        value => {
          if (!current()) return
          up.current = value
          setPreview(value)
        },
        (caught: unknown) => {
          if (current())
            setError(
              caught instanceof Error
                ? caught.message
                : 'The relationship could not be reviewed. Retry.'
            )
        }
      )
      .finally(() => {
        if (current()) setReviewing(false)
      })
  }
  const apply = (): void => {
    if (preview == null || writing.current || up.current !== preview) return
    writing.current = true
    const current = begin()
    setBusy(true)
    setSheetError('')
    client
      .changeParents(preview)
      .then(
        () => {
          if (!current()) return
          up.current = undefined
          setPreview(undefined)
          onBroken()
        },
        (caught: unknown) => {
          if (!current()) return
          setSheetError(
            caught instanceof Error
              ? caught.message
              : 'The relationship could not be removed. Retry.'
          )
        }
      )
      .finally(() => {
        writing.current = false
        if (current()) setBusy(false)
      })
  }
  return {
    review,
    error,
    busy: busy || reviewing,
    // Held, it slides back down as it came, with what it last showed.
    sheet: (
      <HeldSheet>
        {preview != null && (
          <BreakParentSheet
            {...copy}
            preview={preview}
            busy={busy}
            error={sheetError}
            onBreak={apply}
            onKeep={() => {
              if (writing.current || up.current !== preview) return
              begin()
              up.current = undefined
              setPreview(undefined)
              setSheetError('')
            }}
          />
        )}
      </HeldSheet>
    )
  }
}
