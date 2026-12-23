/** One write to the page's overscroll, as a hook made it. */
export type OverscrollWrite = [
  property: 'overscrollBehavior' | 'overscrollBehaviorY',
  value: string
]

/**
 * The root element's overscroll as a browser keeps it: `overscrollBehavior`
 * writes both axes and `overscrollBehaviorY` one of them. jsdom keeps the two
 * apart, so a shorthand restored late would not show there. Every write is
 * recorded, in order. `restore` gives the element's own style back.
 */
export function watchOverscroll(): {
  axes: () => { x: string; y: string }
  writes: OverscrollWrite[]
  restore: () => void
} {
  const { style } = document.documentElement
  const writes: OverscrollWrite[] = []
  let x = ''
  let y = ''
  Object.defineProperty(style, 'overscrollBehavior', {
    configurable: true,
    get: () => (x === y ? x : x === '' || y === '' ? '' : `${x} ${y}`),
    set: (value: string) => {
      writes.push(['overscrollBehavior', value])
      x = value
      y = value
    }
  })
  Object.defineProperty(style, 'overscrollBehaviorY', {
    configurable: true,
    get: () => y,
    set: (value: string) => {
      writes.push(['overscrollBehaviorY', value])
      y = value
    }
  })
  return {
    axes: () => ({ x, y }),
    writes,
    restore: () => {
      Reflect.deleteProperty(style, 'overscrollBehavior')
      Reflect.deleteProperty(style, 'overscrollBehaviorY')
    }
  }
}
