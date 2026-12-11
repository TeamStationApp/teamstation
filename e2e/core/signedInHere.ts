/**
 * Who each device was signed in to by this run, kept apart from
 * accountSession so that every way of signing in or out (the harness, the
 * fixtures' form, the phone-browser rig) can update it without importing the
 * rigs accountSession uses.
 */

/**
 * The account each device was signed in to by this process, by address.
 * Display names are no identity: seeds reuse invented people (one
 * follower name is in every world), so a browser still signed in from an
 * earlier run, as another seed's same-named person, read as the wanted
 * account and a later row acted as someone else (stats-gate passed alone,
 * failed in sweeps).
 */
const signedInHere = new WeakMap<object, string>()

/** The address this run noted `device` signed in to, if any. */
export function noteOf(device: any): string | undefined {
  return signedInHere.get(device)
}

/** An account as signing in knows it: its name on screen, and its address. */
export interface AccountRef {
  displayName?: string
  email?: string
}

/**
 * Forgets what `device` was noted signed in to: whatever signs it out or
 * in other than `signInUnlessSignedIn` changes who it holds.
 */
export function forgetSignIn(device: any): void {
  signedInHere.delete(device)
}

/**
 * Notes that `device` is signed in to `account` by this process; an
 * account without an address leaves nothing noted.
 */
export function noteSignedIn(device: any, account: AccountRef): void {
  if (account.email == null) signedInHere.delete(device)
  else signedInHere.set(device, account.email)
}
