/**
 * Runs `run` with the engine's own `String.prototype.normalize` throwing, so
 * a password path that still asks the engine for a form fails its test.
 */
export async function withoutEngineNormalize<T>(
  run: () => T | Promise<T>
): Promise<T> {
  const strings: object = String.prototype
  const original = Object.getOwnPropertyDescriptor(strings, 'normalize')!
  Object.defineProperty(strings, 'normalize', {
    ...original,
    value: () => {
      throw new Error("The engine's normalize was called")
    }
  })
  try {
    return await run()
  } finally {
    Object.defineProperty(strings, 'normalize', original)
  }
}
