/**
 * What the `identity-full-width` world is made of, apart from the database:
 * its people, its group, the target's text and its manifest. The world
 * itself is `identityFullWidth.ts`.
 */
import { gumboOfUserId } from '../../../common/userId'
import type { FixtureAccount, FixtureManifest, Person } from './accounts'

export const WORLD = 'identity-full-width'

/**
 * Invented people, with MLB players' names. `fullWidth` is a fresh account,
 * whose id is a full 128-bit one with no scoring (gumbo) id; `legacyPeer` is
 * an account migrated from the scoring ids.
 */
export const PEOPLE = {
  fullWidth: { first: 'Hideo', last: 'Nomo' },
  legacyPeer: { first: 'Harmon', last: 'Killebrew' }
} satisfies Record<string, Person>

/** The team whose Members chat holds both, before the nonce. */
export const GROUP_TITLE = 'Granite Grebes'

/** The legacy peer's message the full-width viewer replies to. */
export const TARGET_BODY = 'Grebes batting order is up.'

/**
 * How I2 meets the viewer: a fresh browser profile that links as a new
 * device. Only the wide web layout may (`conversationScenarios.ts`'s
 * `signIn`), which is the layout `checkScenario` runs at unless told.
 */
export const I2_TARGET = 'new-empty'

/** The I2 descriptor: which accounts are full-width, which legacy, and the target mode. */
export interface IdentityDescriptor {
  fullWidthActors: string[]
  legacyActors: string[]
  i2Target: 'retained-linked' | 'new-empty'
}

export interface IdentityFullWidthManifest extends FixtureManifest {
  identity: IdentityDescriptor
}

/**
 * The world's manifest. It refuses a viewer whose id is a scoring id's, or a
 * peer whose id is not, since I2 is about exactly that difference.
 */
export function identityManifest(world: {
  nonce: string
  accounts: { fullWidth: FixtureAccount; legacyPeer: FixtureAccount }
  group: string
}): IdentityFullWidthManifest {
  const { fullWidth, legacyPeer } = world.accounts
  if (gumboOfUserId(fullWidth.userId) != null)
    throw new Error('The full-width viewer must have no scoring id')
  if (gumboOfUserId(legacyPeer.userId) == null)
    throw new Error('The legacy peer must be a scoring id’s account')
  return {
    world: WORLD,
    nonce: world.nonce,
    accounts: { fullWidth, legacyPeer },
    ids: { group: world.group },
    identity: {
      fullWidthActors: ['fullWidth'],
      legacyActors: ['legacyPeer'],
      i2Target: I2_TARGET
    }
  }
}
