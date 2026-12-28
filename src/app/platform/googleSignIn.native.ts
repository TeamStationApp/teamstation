import type { GoogleSignIn } from './googleSignInType'

/** The apps do not offer Google sign-in yet, whatever the server says. */
export const googleSignIn: GoogleSignIn = {
  offered: () => false,
  start: async () => ({ status: 'cancelled' }),
  waiting: async () => undefined,
  forget: async () => undefined,
  whenLeft: () => () => undefined
}
