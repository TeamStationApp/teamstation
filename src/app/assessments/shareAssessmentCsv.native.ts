import { Share } from 'react-native'

/** Send the results table through the phone's share sheet. */
export async function shareAssessmentCsv(
  csv: string,
  title: string
): Promise<void> {
  await Share.share({ title, message: csv })
}
