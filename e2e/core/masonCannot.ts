/**
 * Whether a Mason device command's error says Mason cannot do that command
 * at all — the device or the client lacks it — rather than that this call of
 * it failed. Every Mason-gap helper (gestures, samplers, traffic shaping)
 * asks this one question, so the same wording is a `mason-gap` Blocked
 * everywhere and never a harness break in one place and a gap in another.
 *
 * Mason's answers: the code `UNSUPPORTED`, or a message saying UNSUPPORTED,
 * "unknown command", "unknown step", "not supported" or "no such command".
 * A client that has no method for the command (`startSampler is not a
 * function`) cannot do it either, for the `commands` named. `also` adds a
 * helper's own wording (a phone with no traffic shaper).
 */
export function masonCannot(
  error: unknown,
  options: { commands?: readonly string[]; also?: readonly RegExp[] } = {}
): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'UNSUPPORTED') return true
  const said = String(error instanceof Error ? error.message : error)
  if (
    /\bUNSUPPORTED\b|\bunknown (command|step)\b|\bnot supported\b|\bno such command\b/i.test(
      said
    )
  )
    return true
  if (
    error instanceof TypeError &&
    (options.commands ?? []).some(name =>
      new RegExp(`\\b${name} is not a function`).test(said)
    )
  )
    return true
  return (options.also ?? []).some(pattern => pattern.test(said))
}
