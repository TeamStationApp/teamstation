/**
 * Puts `value` in place of the global `name` for a rig's unit test, and
 * answers the function that puts the original back. The unit run's DOM
 * setup (`src/test/scoringDomSetup.cjs`) defines `document`,
 * `getComputedStyle` and the other page globals configurable but not
 * writable, so a plain assignment throws there; the stand-in is writable
 * until restored.
 */
export function stubGlobal(name: string, value: unknown): () => void {
  const before = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value
  })
  return () => {
    if (before == null) Reflect.deleteProperty(globalThis, name)
    else Object.defineProperty(globalThis, name, before)
  }
}
