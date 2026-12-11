// What a runner process may print: every secret it has seen, and any URL carrying
// credentials, are taken out of what it prints.

const secrets = new Set()

/** Another value this process must never print. */
export const rememberSecret = value => {
  if (typeof value === 'string' && value !== '') secrets.add(value)
}

/** Text with every secret this process has seen, and any URL carrying credentials, taken out. */
export function hide(text) {
  let out = String(text)
  for (const secret of secrets) out = out.replaceAll(secret, '<hidden>')
  return out.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/]*@\S*/gi, '<address>')
}
