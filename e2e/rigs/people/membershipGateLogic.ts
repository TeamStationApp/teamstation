/**
 * The pure part of the membership gate specs (`people/membership/*`):
 * values in, values out, no page, device or stack.
 */

/**
 * The path of the sign-in link in a sign-in e-mail's body
 * (`/signin/<token>` or `/signin-browser/<token>`), without the server it
 * names: the scenario opens it on the stack it runs against, as the legacy
 * module opened the captured link on its own server. `undefined` when the
 * body holds no such link.
 */
export function signInPath(body: string): string | undefined {
  const found = /https?:\/\/[^\s"'<>]+?(\/signin(?:-browser)?\/[\w-]+)/.exec(
    body
  )
  return found == null ? undefined : found[1]
}

/** The sign-in code in a sign-in e-mail's subject, or `undefined`. */
export function signInCodeOf(subject: string): string | undefined {
  return /^(\d{6}) is your TeamStation sign-in code$/.exec(subject)?.[1]
}

/**
 * Signs in from nobody: whoever the phone's browser still has is signed out
 * first (`signOut` with no name), then `signIn` runs. The harness keeps a
 * Safari session whose display name matches, and worlds seeded apart reuse
 * their people's names, so a sweep's earlier row can leave another world's
 * namesake signed in (L52). A guard here until L72 fixes that in core.
 */
export async function signInFromNobody<T>(
  m: unknown,
  signIn: () => Promise<T>,
  signOut: (m: unknown, name: undefined) => Promise<unknown>
): Promise<T> {
  await signOut(m, undefined)
  return await signIn()
}
