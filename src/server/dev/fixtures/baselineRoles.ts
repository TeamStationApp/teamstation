/**
 * The accounts the `baseline` world makes, by role: who each is, and whether
 * it administers the node. `runBaseline` makes them, and `e2e dump` knows a
 * stack's baseline accounts by them.
 */
export const BASELINE_ROLES = {
  admin: { person: { first: 'Ichiro', last: 'Suzuki' }, isAdmin: true },
  member: { person: { first: 'Ken', last: 'Griffey' }, isAdmin: false }
} as const
