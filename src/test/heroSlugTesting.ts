/** A hero card's slug line as it is drawn, for the tests of each card. */
export interface HeroSlugLine {
  /** None while its place is kept for a read, or once it has gone. */
  slug: string | null
  /** The copy button's label; none without a slug to copy. */
  copy: string | null
  /** Which of the two the line draws first. */
  first: 'slug' | 'copy'
}

const shown = (id: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].find(
    node => node.closest('[aria-hidden="true"]') == null
  ) ?? null

export const heroSlugNode = (): HTMLElement | null => shown('hero-slug')
export const heroSlugCopy = (): HTMLElement | null => shown('hero-slug-copy')

/** Each line drawn: a page's one card has one, or none. */
export function heroSlugLines(): HeroSlugLine[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[data-testid="hero-slug-line"]')
  ].map(line => {
    const within = (node: HTMLElement | null): HTMLElement | null =>
      node != null && line.contains(node) ? node : null
    const slug = within(heroSlugNode())
    const copy = within(heroSlugCopy())
    return {
      slug: slug?.textContent ?? null,
      copy: copy?.getAttribute('aria-label') ?? null,
      first:
        slug != null &&
        copy != null &&
        (slug.compareDocumentPosition(copy) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
          ? 'slug'
          : 'copy'
    }
  })
}
