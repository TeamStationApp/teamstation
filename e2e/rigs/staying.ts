/**
 * What `css` names and is not on its way out. A menu, a sheet or a view over
 * the field that closes stays on the page while it leaves, marked
 * `aria-hidden`, and a reader that looks once counts it as gone.
 */
export const staying = (css: string): string =>
  `:is(${css}):not([aria-hidden="true"], [aria-hidden="true"] *)`
