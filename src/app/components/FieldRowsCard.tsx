import React from 'react'
import Animated from 'react-native-reanimated'

import { CardThemeScope } from './ActionRow'
import { ListCard } from './ListCard'
import { useMovedAround } from './Moved'
import { Reveal, useLeaving } from './Reveal'

/** The card's own key among its rows'. */
const CARD = ' card'

const idOf = ({ id }: { id: string }): string => id

/**
 * A step's fields, one card of rows. A field added to them grows in, one taken
 * off shrinks out, drawn as it last was, and what is below moves with it.
 * `sizeOf` names what decides a row's height besides its words. With Reduce
 * Motion on, what moves the whole card cross-fades it, and what changes the
 * card's own height cross-fades its other rows (`useMovedAround`).
 */
export function FieldRowsCard<F extends { id: string }>({
  fields,
  sizeOf = () => '',
  row
}: {
  /** Kept between renders: a new list is news to `useLeaving`. */
  fields: readonly F[]
  sizeOf?: (field: F) => string
  row: (field: F) => React.ReactElement
}): React.ReactElement {
  const rows = useLeaving(fields, idOf)
  const sizes = fields.map(field => [field.id, sizeOf(field)] as const)
  const { moved, resized } = useMovedAround(
    new Map([...sizes, [CARD, sizes.join(' ')]])
  )
  const own = resized.has(CARD)
  return (
    <CardThemeScope>
      <Animated.View layout={own ? undefined : moved}>
        <ListCard>
          {rows.entries.map(({ key, item, shown, fresh }) => (
            <Reveal
              key={key}
              shown={shown}
              appear={fresh}
              layout={shown && own && !resized.has(key) ? moved : undefined}
              onGone={() => {
                rows.gone(key)
              }}
            >
              {shown && row(item)}
            </Reveal>
          ))}
        </ListCard>
      </Animated.View>
    </CardThemeScope>
  )
}
