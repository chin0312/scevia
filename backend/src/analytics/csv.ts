/** Spreadsheet-safe CSV text. Quoting encodes the cell; the leading apostrophe neutralizes its formula semantics. */
export function csvText(value: string | null | undefined) {
  const text = value ?? ''
  const first = text.trimStart().replace(/^[\p{Cc}\p{Cf}\s]+/u, '')
  const safe = /^[=+\-@＝＋－＠]/u.test(first) || /^[\t\r\n]/.test(text) ? "'" + text : text
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
}

/** Only validated signed decimals are emitted as numeric cells. */
export function csvNumber(value: string | null) {
  if (value === null) return ''
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw new Error('invalid_csv_decimal')
  return value
}
