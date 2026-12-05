/** Download the results table with its CSV content type and filename. */
export async function shareAssessmentCsv(
  csv: string,
  _title: string
): Promise<void> {
  const url = URL.createObjectURL(
    new Blob([csv], { type: 'text/csv;charset=utf-8' })
  )
  const link = document.createElement('a')
  link.href = url
  link.download = 'assessment-results.csv'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 60000)
}
