import type { PublicNode } from './chat2Maestro'

/**
 * A text field's Clear button, only when it can be pressed, among nodes read
 * through `publicWebNodes` or `flattenPublicHierarchy`. Since #519 an empty
 * field keeps its Clear mounted but disabled, hidden and untouchable: native
 * trees and the page's own shown nodes leave it out, while maestro-d's web
 * hierarchy lists it with `enabled: false` and its web assertVisible still
 * finds it. A disabled button's inner nodes can carry its name without its
 * state, so any disabled node of that name means there is none to press.
 */
export function liveClear(
  nodes: readonly PublicNode[],
  label: string
): PublicNode | undefined {
  const name = `Clear ${label}`
  const named = nodes.filter(node => node.text === name || node.id === name)
  if (named.some(node => node.enabled === false)) return undefined
  return named.find(
    node =>
      node.bounds != null && node.bounds.width > 0 && node.bounds.height > 0
  )
}
