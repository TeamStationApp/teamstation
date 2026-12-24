/** Freezes a value and everything in it: a write to any of it then throws. */
export function deepFreeze<T>(value: T): T {
  if (value == null || typeof value !== 'object' || Object.isFrozen(value))
    return value
  Object.freeze(value)
  for (const item of Object.values(value)) deepFreeze(item)
  return value
}
