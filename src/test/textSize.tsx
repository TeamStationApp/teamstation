import { act } from 'react'
import { Dimensions } from 'react-native'

/**
 * Changes the phone's text size, as a person does in its settings with the
 * app open; the result puts it back.
 */
export async function changeTextSize(
  fontScale: number
): Promise<() => Promise<void>> {
  const get = Dimensions.get.bind(Dimensions)
  Dimensions.get = dimension => ({ ...get(dimension), fontScale })
  const tell = async (): Promise<void> => {
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'))
    })
  }
  await tell()
  return async () => {
    Dimensions.get = get
    await tell()
  }
}

/** The heights given to the rows of a part of a table, its head's first. */
export function rowHeights(part: Element, rows: string): string[] {
  return [...part.querySelectorAll<HTMLElement>(rows)].map(
    node => getComputedStyle(node).height
  )
}
