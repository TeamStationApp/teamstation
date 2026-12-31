/**
 * Keeps the instants written in a zone, by any formatter, until `restore`:
 * each costs far more than a lookup, and a schedule has thousands of them.
 */
export function countFormats(): {
  /** Each instant in ISO, as often as it was written. */
  written: string[]
  restore: () => void
} {
  const proto = Intl.DateTimeFormat.prototype
  const parts = Object.getOwnPropertyDescriptor(proto, 'formatToParts')!
  const whole = Object.getOwnPropertyDescriptor(proto, 'format')!
  const written: string[] = []
  const keep = (at?: Date | number): void => {
    written.push(new Date(at ?? Date.now()).toISOString())
  }
  Object.defineProperty(proto, 'formatToParts', {
    ...parts,
    value(this: Intl.DateTimeFormat, at?: Date | number) {
      keep(at)
      return parts.value.call(this, at)
    }
  })
  Object.defineProperty(proto, 'format', {
    ...whole,
    get(this: Intl.DateTimeFormat) {
      const write = whole.get!.call(this) as Intl.DateTimeFormat['format']
      return (at?: Date | number) => {
        keep(at)
        return write(at)
      }
    }
  })
  return {
    written,
    restore: () => {
      Object.defineProperty(proto, 'formatToParts', parts)
      Object.defineProperty(proto, 'format', whole)
    }
  }
}
