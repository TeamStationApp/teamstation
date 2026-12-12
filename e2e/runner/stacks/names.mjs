// What a pool stack's resources and a browser droplet are called, and the
// API wrapper every stack command reads through.
//
// A stack id is `e2e-stack-<label>-<YYYYMMDD-HHMMSS>`: the label says what
// it is for (by default the TeamStation branch it serves, without its owner
// prefix, in kebab case), and the stamp when it was made. Stacks made before
// labels are `e2e-stack-<stamp>`; both forms parse, because the stamp is read
// from the end. The id is also the stack's Space bucket, which must be
// lowercase and at most 63 characters, so a label is `[a-z0-9-]` and at most
// LABEL_MAX characters.

/** The stack pool's ids, keys, droplets and buckets all start with it. */
export const STACK_PREFIX = 'e2e-stack-'
/** A browser droplet's name starts with it. */
export const BROWSER_PREFIX = 'e2e-browser-'
/** Every browser droplet's tag, apart from the stacks' and the legacy runner's. */
export const BROWSER_TAG = 'teamstation-e2e-browser'
/** The longest label: `e2e-stack-` + 30 + `-` + the 15-character stamp is 56, inside a bucket name's 63. */
export const LABEL_MAX = 30
/** The longest Space bucket name. */
export const BUCKET_MAX = 63

const STAMP = '\\d{8}-\\d{6}'
/** A stack id, labelled or not: the stamp is the end of it. */
export const ID = new RegExp(
  `^${STACK_PREFIX}(?:([a-z0-9](?:[a-z0-9-]{0,${LABEL_MAX - 2}}[a-z0-9])?)-)?(${STAMP})$`
)

/**
 * Text as a label: words split at case changes and at anything but a letter
 * or digit, lowercased, joined by single hyphens, and cut to LABEL_MAX
 * characters (never ending in a hyphen). Answers '' when nothing is left.
 */
export function labelOf(text) {
  const words = String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word !== '')
  return words.join('-').slice(0, LABEL_MAX).replace(/-+$/, '')
}

/** A branch's label: without its owner prefix (`paul/improveScoring` is `improve-scoring`). */
export function labelFromBranch(branch) {
  const name = String(branch ?? '')
  const slash = name.indexOf('/')
  return labelOf(slash === -1 ? name : name.slice(slash + 1))
}

/** A stack id: labelled, or the old form with no label. */
export function stackId(label, stamp) {
  const clean = label == null || label === '' ? '' : labelOf(label)
  return clean === ''
    ? `${STACK_PREFIX}${stamp}`
    : `${STACK_PREFIX}${clean}-${stamp}`
}

/** A stack id's label and stamp, or undefined for a name that is not one. */
export function parseId(id) {
  const found = ID.exec(String(id))
  return found == null ? undefined : { label: found[1], stamp: found[2] }
}

/** The run stamp an `e2e-stack-…<stamp>…` resource name carries, labelled or not, with any suffix after it (`-pub`, `-admin-up`). */
export const stampIn = name =>
  new RegExp(`^${STACK_PREFIX}(?:[a-z0-9-]*?-)?(${STAMP})(?![0-9])`).exec(
    String(name)
  )?.[1]

/** A browser droplet's name: `e2e-browser-<label>-<stamp>-<NN>`. */
export function browserDropletName(label, stamp, index) {
  const clean = labelOf(label)
  const number = String(index).padStart(2, '0')
  return clean === ''
    ? `${BROWSER_PREFIX}${stamp}-${number}`
    : `${BROWSER_PREFIX}${clean}-${stamp}-${number}`
}

/** The label of the daily integration run's machines (the deploy repository's), which `reap` leaves alone. */
export const DAILY_TAG = 'teamstation-daily'

/** A stamp for names: the run's start, to the second, in UTC. */
export const stampOf = (date = new Date()) =>
  date
    .toISOString()
    .replace(/[-:]/g, '')
    .slice(0, 15)
    .replace('T', '-')
    .toLowerCase()
