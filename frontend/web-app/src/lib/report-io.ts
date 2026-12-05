import { downloadFile } from '@/components/file-download'

type CsvValue = string | number | boolean | null | undefined
export function createCsv(headers: readonly string[], rows: readonly (readonly CsvValue[])[]) {
  const quote = (value: CsvValue) => {
    let text = String(value ?? '')
    if (/^\s*[=+\-@]|^[\t\r\n]/.test(text)) text = `'${text}`
    return `"${text.replaceAll('"', '""')}"`
  }
  return `\uFEFF${[headers, ...rows].map(row => row.map(quote).join(',')).join('\r\n')}\r\n`
}
export function downloadBlob(filename: string, blob: Blob) {
  downloadFile(filename.replace(/[\\/:*?"<>|]/g, '-'), blob)
}
export function downloadCsv(filename: string, headers: readonly string[], rows: readonly (readonly CsvValue[])[]) {
  downloadBlob(filename, new Blob([createCsv(headers, rows)], { type: 'text/csv;charset=utf-8' }))
}
