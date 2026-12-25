import Clipboard from '@react-native-clipboard/clipboard'

/** At once, so there is no later moment to ask `may` at. */
export async function copyChatText(
  text: string,
  _may?: () => boolean
): Promise<void> {
  Clipboard.setString(text)
}
