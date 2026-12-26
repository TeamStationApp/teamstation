import { asObject } from 'cleaners'

export const PLAYER_NAME_MAX_LENGTH = 100

/** Both parts are sent together; a player must keep at least one name. */
export function asPlayerSettingsName(raw: unknown): {
  firstName: string
  lastName: string
} {
  const part = (value: unknown): string => {
    if (typeof value !== 'string') throw new TypeError('Expected a name')
    const name = value.trim()
    if (name.length > PLAYER_NAME_MAX_LENGTH) {
      throw new TypeError(
        `A name is at most ${PLAYER_NAME_MAX_LENGTH} characters`
      )
    }
    return name
  }
  const name = asObject({ firstName: part, lastName: part })(raw)
  if (name.firstName === '' && name.lastName === '') {
    throw new TypeError('Enter a player name.')
  }
  return name
}
