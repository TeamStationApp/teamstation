/**
 * The sign-in form's field ids, which the end-to-end sign-in taps
 * (e2e/core/signIn.ts) on both phone apps: a tap by the label can land on
 * the label above the field, and on a Device Farm iPhone such a tap leaves
 * the field without focus or keyboard. On iOS the id becomes the field's
 * accessibility identifier, which the sign-in reads typed values back by,
 * the label staying its accessibility label. The web keeps its fields as
 * they are: its tests find them by label.
 */
export const LOGIN_EMAIL_ID = 'login-email'
export const LOGIN_PASSWORD_ID = 'login-password'

/** The testID a sign-in field takes on platform `os`: its id on a phone app, none on the web. */
export function loginFieldTestId(id: string, os: string): string | undefined {
  return os === 'web' ? undefined : id
}
