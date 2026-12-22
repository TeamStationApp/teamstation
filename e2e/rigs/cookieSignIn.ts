import type { FixtureAccount } from '../core/fixtures'
import type { HarnessContext } from '../core/spec'

type SignIn = (
  baseUrl: string,
  who: { email: string; password: string }
) => Promise<string>

/** The API's own password sign-in, loaded only when a row uses it. */
const byPassword: SignIn = async (baseUrl, who) => {
  const { signInTestAccount } = await import('../../src/test/passwordFixtures')
  return await signInTestAccount(baseUrl, who)
}

/**
 * Signs a browser in as `account` by the session cookie the API's password
 * sign-in hands out. The sign-in form's own check reads the phone layout's
 * menu, so a wide window that is not to be resized signs in this way.
 */
export async function signInByCookie(
  ctx: Pick<HarnessContext, 'stack'>,
  m: { setCookies: (options: { cookies: unknown[] }) => Promise<unknown> },
  account: Pick<FixtureAccount, 'email' | 'password'>,
  signIn: SignIn = byPassword
): Promise<string> {
  const { origin } = ctx.stack
  const token = await signIn(`${origin}/api/v1`, account)
  await m.setCookies({
    cookies: [
      {
        name: 'ts_session',
        value: encodeURIComponent(token),
        domain: new URL(origin).hostname,
        path: '/'
      }
    ]
  })
  return token
}
