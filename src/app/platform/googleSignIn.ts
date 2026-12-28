import { attemptStore, type GoogleSignIn } from './googleSignInType'

/**
 * This tab's storage. A sign-in finishes in the tab that started it, so
 * another tab's attempt is never seen here. A browser that refuses storage
 * throws, and the start fails: with nothing kept, the return could not finish.
 */
const attempts = attemptStore({
  getItem: async key => window.sessionStorage.getItem(key),
  setItem: async (key, value) => {
    window.sessionStorage.setItem(key, value)
  },
  removeItem: async key => {
    window.sessionStorage.removeItem(key)
  }
})

/**
 * Sends the whole page to Google, which sends it back to `/google-sign-in`.
 * No script of Google's runs here.
 */
export const startGoogleSignIn: GoogleSignIn['start'] = async (
  client,
  _health,
  next
) => {
  try {
    const { requestId, clientSecret, url } = await client.startGoogleSignIn({
      platform: 'web',
      next
    })
    await attempts.keep({ requestId, clientSecret, next })
    window.location.assign(url)
    return { status: 'left' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

export const googleSignIn: GoogleSignIn = {
  offered: health => health?.web === true,
  start: startGoogleSignIn,
  waiting: async () => await attempts.waiting().catch(() => undefined),
  forget: async () => {
    await attempts.forget().catch(() => undefined)
  },
  // Back from Google's page, a browser may show this one as it was left.
  whenLeft: back => {
    const shown = (event: PageTransitionEvent): void => {
      if (event.persisted) back()
    }
    window.addEventListener('pageshow', shown)
    return () => {
      window.removeEventListener('pageshow', shown)
    }
  }
}
