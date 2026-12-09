/**
 * Whether a Mason device command's error says Mason cannot do that command
 * at all — the device or the client lacks it — rather than that this call of
 * it failed. Every Mason-gap helper (gestures, samplers, traffic shaping)
 * asks this one question, so the same refusal is a `mason-gap` Blocked
 * everywhere and never a harness break in one place and a gap in another.
 *
 * Only Mason's own refusals count, never a phrase that happens to appear in
 * a failure's text ("Operation not supported on socket" is a failure):
 * - the code `UNSUPPORTED`, on the error or as the message's leading word,
 *   or in a message that names one of the `commands` the helper sent;
 * - "unknown command", "unknown step" or "no such command" naming one of
 *   those `commands`;
 * - a client with no method for one of them (`startSampler is not a
 *   function`, a TypeError);
 * - a helper's own `also` wording (a phone with no traffic shaper).
 */
export function masonCannot(
  error: unknown,
  options: { commands?: readonly string[]; also?: readonly RegExp[] } = {}
): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'UNSUPPORTED') return true
  const said = String(error instanceof Error ? error.message : error)
  if (/^UNSUPPORTED\b/.test(said)) return true
  const commands = options.commands ?? []
  const names = (name: string): boolean =>
    new RegExp(`(^|[^\\w])${name}\\b`).test(said)
  if (/\bUNSUPPORTED\b/.test(said) && commands.some(names)) return true
  if (
    commands.some(name =>
      new RegExp(
        `\\b(unknown command|unknown step|no such command)\\b\\W*${name}\\b`,
        'i'
      ).test(said)
    )
  )
    return true
  if (
    error instanceof TypeError &&
    commands.some(name => new RegExp(`\\b${name} is not a function`).test(said))
  )
    return true
  return (options.also ?? []).some(pattern => pattern.test(said))
}
