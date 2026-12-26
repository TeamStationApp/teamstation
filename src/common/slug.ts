/**
 * The shape of a person's or a group's slug: a base of `a-z0-9`, one dash, and
 * a suffix of the 34 characters the database draws from (no `l` or `o`).
 */
const SHAPE = /^([a-z0-9]{1,30})-([a-kmnp-z0-9]+)$/

/** Every dash a keyboard, or a page something was copied from, puts for `-`. */
const DASHES = /[\u2010-\u2015\u2212]/g

/**
 * The slug `text` is, as the database stores it, or undefined when the whole
 * text is not one. The suffix is exactly as long as its base makes it
 * (`160slugs`), so a slug still being typed is not one, nor is `jean-pierre`.
 */
export function slugOf(text: string): string | undefined {
  const slug = text.trim().toLowerCase().replace(DASHES, '-')
  const [, base, suffix] = SHAPE.exec(slug) ?? []
  if (base == null || suffix.length !== Math.max(4, 12 - base.length))
    return undefined
  return slug
}
