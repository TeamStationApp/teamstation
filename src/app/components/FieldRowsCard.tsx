import React, { useMemo } from 'react'

import { CardThemeScope } from './ActionRow'
import { ListCard } from './ListCard'
import { useMovedAround } from './Moved'
import { Reveal, useLeaving } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

const idOf = ({ id }: { id: string }): string => id

/** The card's key, for `useMovedAround`, and its only one with motion on. */
const CARD = 'card'

/**
 * A step's fields, one card of rows. A field added to them grows in, one taken
 * off shrinks out, drawn as it last was, and what is below moves with it. With
 * Reduce Motion on the whole card gives way to one of its new rows instead: it
 * fades out where it stood while that one fades in where the page now has it,
 * for a row fading out alone would be cut where the card now ends. `sizeOf`
 * names what decides a row's height besides its words.
 */
export function FieldRowsCard<F extends { id: string }>({
  fields,
  sizeOf = () => '',
  testID,
  row
}: {
  /** Kept between renders: a new list is news to `useLeaving`. */
  fields: readonly F[]
  sizeOf?: (field: F) => string
  /** The card's own. */
  testID?: string
  row: (field: F) => React.ReactElement
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const rows = useLeaving(fields, idOf)
  const size = fields.map(field => `${field.id}/${sizeOf(field)}`).join(' ')
  const { moved, resized } = useMovedAround(new Map([[CARD, size]]))
  const id = reduced ? size : CARD
  const list = useMemo(() => [{ id }], [id])
  const cards = useLeaving(list, idOf)
  return (
    <CardThemeScope>
      {cards.entries.map(card => (
        <Reveal
          key={card.key}
          shown={card.shown}
          appear={card.fresh}
          // A card that stays is moved by what comes and goes above it; a new
          // one fades in where it is.
          layout={card.shown && !resized.has(CARD) ? moved : undefined}
          onGone={() => {
            cards.gone(card.key)
          }}
        >
          {card.shown && (
            <ListCard testID={testID}>
              {reduced
                ? fields.map(field => (
                    <React.Fragment key={field.id}>{row(field)}</React.Fragment>
                  ))
                : rows.entries.map(({ key, item, shown, fresh }) => (
                    <Reveal
                      key={key}
                      shown={shown}
                      appear={fresh}
                      // Its screen may draw much else as it comes.
                      paced
                      onGone={() => {
                        rows.gone(key)
                      }}
                    >
                      {shown && row(item)}
                    </Reveal>
                  ))}
            </ListCard>
          )}
        </Reveal>
      ))}
    </CardThemeScope>
  )
}
