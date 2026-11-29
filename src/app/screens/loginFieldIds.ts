/**
 * The sign-in form's field ids, which the end-to-end sign-in taps on
 * Android (e2e/core/signIn.ts): there a tap by the label can land on the
 * label above the field, and Android's tree gives no value to read back.
 * Only Android gets them. On iOS an id replaces the label as the field's
 * name, which the sign-in reads typed values back by.
 */
export const LOGIN_EMAIL_ID = 'login-email'
export const LOGIN_PASSWORD_ID = 'login-password'
