function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInline(text: string): string {
  let result = escapeHtml(text)
  // Images
  result = result.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" />')
  // Links
  result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
  // Inline code
  result = result.replace(/`([^`]+)`/g, '<code>$1</code>')
  // Bold
  result = result.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  result = result.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  // Italic
  result = result.replace(/\*([^*]+)\*/g, '<em>$1</em>')
  result = result.replace(/_([^_]+)_/g, '<em>$1</em>')
  // Strikethrough
  result = result.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  return result
}

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const output: string[] = []
  let i = 0
  let inCode = false
  let codeLang = ''
  let codeLines: string[] = []
  let inList = false
  let listType: 'ul' | 'ol' = 'ul'

  const closeList = (): void => {
    if (inList) {
      output.push(listType === 'ul' ? '</ul>' : '</ol>')
      inList = false
    }
  }

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    const fence = line.match(/^```(\w*)\s*$/)
    if (fence) {
      if (inCode) {
        output.push(`<pre><code class="language-${escapeHtml(codeLang)}">${escapeHtml(codeLines.join('\n'))}</code></pre>`)
        codeLines = []
        inCode = false
      } else {
        closeList()
        inCode = true
        codeLang = fence[1] || ''
      }
      i += 1
      continue
    }
    if (inCode) {
      codeLines.push(line)
      i += 1
      continue
    }

    // Blank line
    if (line.trim() === '') {
      closeList()
      i += 1
      continue
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      closeList()
      const level = heading[1].length
      output.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      i += 1
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      closeList()
      output.push('<hr />')
      i += 1
      continue
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      closeList()
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i += 1
      }
      output.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`)
      continue
    }

    // Table (basic): header + separator
    if (i + 1 < lines.length && /^\|/.test(line.trim()) && /^\|?\s*[-:| ]+\|?\s*$/.test(lines[i + 1].trim())) {
      closeList()
      const headerCells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      i += 2
      const rows: string[][] = []
      while (i < lines.length && /^\|/.test(lines[i].trim())) {
        rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
        i += 1
      }
      output.push('<table><thead><tr>')
      for (const cell of headerCells) output.push(`<th>${renderInline(cell)}</th>`)
      output.push('</tr></thead><tbody>')
      for (const row of rows) {
        output.push('<tr>')
        for (const cell of row) output.push(`<td>${renderInline(cell)}</td>`)
        output.push('</tr>')
      }
      output.push('</tbody></table>')
      continue
    }

    // Unordered list
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/)
    if (ulMatch) {
      if (!inList || listType !== 'ul') {
        closeList()
        inList = true
        listType = 'ul'
        output.push('<ul>')
      }
      output.push(`<li>${renderInline(ulMatch[2])}</li>`)
      i += 1
      continue
    }

    // Ordered list
    const olMatch = line.match(/^(\s*)\d+\.\s+(.*)$/)
    if (olMatch) {
      if (!inList || listType !== 'ol') {
        closeList()
        inList = true
        listType = 'ol'
        output.push('<ol>')
      }
      output.push(`<li>${renderInline(olMatch[2])}</li>`)
      i += 1
      continue
    }

    // Paragraph
    closeList()
    const paraLines: string[] = [line]
    i += 1
    while (i < lines.length && lines[i].trim() !== '' && !lines[i].match(/^(#{1,6}\s|```|[-*+]\s|\d+\.\s|>|\|)/)) {
      paraLines.push(lines[i])
      i += 1
    }
    output.push(`<p>${renderInline(paraLines.join(' '))}</p>`)
  }

  closeList()
  if (inCode) {
    output.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
  }
  return output.join('\n')
}