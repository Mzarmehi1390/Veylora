const BOM = '\uFEFF'

export interface DecodedText {
  content: string
  eol: 'LF' | 'CRLF'
  bom: boolean
  binary: boolean
}

export function decodeText(buffer: Buffer): DecodedText {
  const binary = buffer.subarray(0, 8192).includes(0)
  let text = buffer.toString('utf8')
  const bom = text.startsWith(BOM)
  if (bom) text = text.slice(1)
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length
  const eol: 'LF' | 'CRLF' = crlf > lf ? 'CRLF' : 'LF'
  const content = text.replace(/\r\n/g, '\n')
  return { content: binary ? '' : content, eol, bom, binary }
}

export function encodeText(content: string, eol: 'LF' | 'CRLF', bom: boolean): string {
  const normalized = content.replace(/\r\n/g, '\n')
  const withEol = eol === 'CRLF' ? normalized.replace(/\n/g, '\r\n') : normalized
  return bom ? BOM + withEol : withEol
}

export function isProbablyBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8192).includes(0)
}
