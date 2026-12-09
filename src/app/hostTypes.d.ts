// Node's types, loaded at this point of the app's type check: before the
// rest of src/app and React Native's, as the type check has always loaded
// them. The DOM, Node and React Native each declare setTimeout,
// setInterval and fetch, and the order they load in decides which
// declaration a call resolves to, which the app's code is written against.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- only a reference loads them here; a node: import resolves after the rest
/// <reference types="node" />
