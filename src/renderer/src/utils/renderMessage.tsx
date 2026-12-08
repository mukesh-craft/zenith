import React, { lazy, Suspense } from 'react'
import { escapeHtml, isSafeHttpUrl } from './safeHtml'
import { cleanChatText } from './chatText'

// Links open in the Zenith Browser panel (active tab), never dead target=_blank.
export function openUrlInZenithBrowser(url: string) {
  if (!/^https?:\/\//i.test(url)) return
  window.dispatchEvent(new CustomEvent('zenith:open-browser-url', { detail: { url } }))
}

// Loaded on demand: chart.js only ships when an answer actually contains a chart.
const InteractiveChart = lazy(() =>
  import('@/components/InteractiveChart').then((m) => ({ default: m.InteractiveChart }))
)

interface Block {
  type: 'paragraph' | 'table' | 'blank' | 'code' | 'list' | 'heading' | 'svg' | 'chart' | 'math'
  content?: string
  rows?: string[][]
  language?: string
  level?: number
  ordered?: boolean
  items?: { text: string; indent: number }[]
  chartData?: { type: string; title: string; labels: string[]; values: number[] }
}

const SECTION_TITLES = new Set([
  'snapshot', 'fundamentals', 'valuation', 'calculated values', 'calculations',
  'news & drivers', 'news and drivers', 'drivers', 'key drivers',
  'social sentiment', 'sentiment', 'simulation', 'monte carlo simulation',
  'risks', 'risk factors', 'what to watch next', 'what to watch', 'summary',
  'conclusion', 'portfolio', 'holdings', 'backtest', 'strategy', 'outlook',
  'technical analysis', 'price action', 'verdict', 'recommendation', 'thesis',
  'key takeaways',
])

function isTableLine(line: string): boolean {
  const t = line.trim()
  if (!t.includes('|')) return false
  const nonEmpty = t.split('|').filter(c => c.trim().length > 0).length
  return nonEmpty >= 2
}

function parseBlocks(content: string): Block[] {
  const blocks: Block[] = []
  const lines = content.split(/\r?\n/)
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.trim() === '') {
      blocks.push({ type: 'blank' })
      i++
      continue
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.*)/)
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, content: headingMatch[2] })
      i++
      continue
    }

    if (isTableLine(line)) {
      const tableRows: string[][] = []
      while (i < lines.length && isTableLine(lines[i])) {
        if (/^\|[\s\-:|]+\|?$/.test(lines[i].trim()) || /^[-\s:|]+$/.test(lines[i].trim())) {
          i++
          continue
        }
        tableRows.push(parseTableRow(lines[i]))
        i++
      }
      if (tableRows.length >= 2) {
        blocks.push({ type: 'table', rows: tableRows })
      } else {
        for (const row of tableRows) {
          blocks.push({ type: 'paragraph', content: row.join(' | ') })
        }
      }
      continue
    }

    if (line.trim().startsWith('<svg')) {
      const svgLines = [line]
      let joined = line
      while (!joined.includes('</svg>') && i + 1 < lines.length) {
        i++
        joined += '\n' + lines[i]
        svgLines.push(lines[i])
      }
      i++
      blocks.push({ type: 'svg', content: svgLines.join('\n') })
      continue
    }

    if (line.startsWith('```')) {
      const lang = line.slice(3).trim()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++
      const codeContent = codeLines.join('\n')
      if (lang === 'chart' || lang === 'json') {
        try {
          const parsed = JSON.parse(codeContent)
          if (parsed.chart && parsed.chart.labels && parsed.chart.values) {
            blocks.push({ type: 'chart', chartData: parsed.chart })
            continue
          }
        } catch {}
      }
      blocks.push({ type: 'code', language: lang, content: codeContent })
      continue
    }

    if (line.trim().startsWith('{') && line.trim().endsWith('}')) {
      try {
        const parsed = JSON.parse(line.trim())
        if (parsed.chart && parsed.chart.labels && parsed.chart.values) {
          blocks.push({ type: 'chart', chartData: parsed.chart })
          continue
        }
      } catch {}
    }

    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const items: { text: string; indent: number; ordered: boolean }[] = []
      let ordered = /^\s*\d+\.\s+/.test(line)
      while (
        i < lines.length &&
        /^\s*([-*+]|\d+\.)\s+/.test(lines[i])
      ) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)/)
        if (m) {
          items.push({ text: m[3], indent: m[1].length, ordered: /^\s*\d+\./.test(lines[i]) })
        }
        i++
      }
      if (items.length > 0) {
        ordered = items[0].ordered
        blocks.push({ type: 'list', items: items.map(it => ({ text: it.text, indent: it.indent })), ordered })
      }
      continue
    }

    {
      const cand = line.trim().replace(/:\s*$/, '')
      if (cand.length <= 40 && cand.split(/\s+/).length <= 5 && SECTION_TITLES.has(cand.toLowerCase())) {
        blocks.push({ type: 'heading', level: 2, content: cand })
        i++
        continue
      }
    }

    if (/^#{1,6}\s/.test(line)) {
      const m = line.match(/^(#{1,6})\s+(.*)/)
      if (m) {
        blocks.push({ type: 'heading', level: m[1].length, content: m[2] })
      }
      i++
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !isTableLine(lines[i]) &&
      !lines[i].startsWith('```') &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', content: paraLines.join('\n') })
    }
  }

  return blocks
}

function parseTableRow(line: string): string[] {
  const parts = line.split('|').map(c => c.trim())
  const start = parts[0] === '' ? 1 : 0
  const end = parts.length > 0 && parts[parts.length - 1] === '' ? parts.length - 1 : parts.length
  return parts.slice(start, end)
}

function renderMathBlock(expr: string, key: string): React.ReactNode {
  // Clean the expression
  // Escape first: only markup we generate ourselves (<strong>) may reach innerHTML.
  let cleanExpr = escapeHtml(expr).replace(/^\${1,2}/g, '').replace(/\${1,2}$/g, '').trim()
  
  // Convert LaTeX to readable text
  cleanExpr = cleanExpr
    .replace(/\\text\{([^}]+)\}/g, '$1')
    .replace(/\\mathbf\{([^}]+)\}/g, '<strong>$1</strong>')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\\pm/g, '±')
    .replace(/\\sqrt/g, '√')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1/$2)')
    .replace(/\\[a-zA-Z]+\{([^}]+)\}/g, '$1')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  // Parse equation parts
  const parts = cleanExpr.split('=').map(p => p.trim()).filter(p => p.length > 0)
  
  if (parts.length >= 2) {
    const leftSide = parts.slice(0, -1).join('=')
    const rightSide = parts[parts.length - 1]
    
    return (
      <div key={key} className="my-3 px-4 py-3 bg-gradient-to-r from-surface-container/80 to-surface-container/60 rounded-xl border border-outline-variant/20 backdrop-blur-sm">
        <div className="flex items-center justify-center gap-3 flex-wrap">
          <div className="text-right flex-1 min-w-0">
            <span className="text-sm text-on-surface-variant font-mono">{leftSide}</span>
          </div>
          <span className="text-on-surface-variant/60 text-lg font-bold">=</span>
          <div className="text-left flex-1 min-w-0">
            <span 
              className="text-lg font-bold text-ivory font-mono"
              dangerouslySetInnerHTML={{ __html: rightSide }}
            />
          </div>
        </div>
      </div>
    )
  }
  
  // Single expression (no equals sign)
  return (
    <div key={key} className="my-3 px-4 py-3 bg-gradient-to-r from-surface-container/80 to-surface-container/60 rounded-xl border border-outline-variant/20 backdrop-blur-sm text-center">
      <span 
        className="text-lg font-bold text-ivory font-mono"
        dangerouslySetInnerHTML={{ __html: cleanExpr }}
      />
    </div>
  )
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = []
  let remaining = text
  let keyIdx = 0

  while (remaining.length > 0) {
    let earliest = -1
    let matchType = ''
    let matchData: RegExpExecArray | null = null

    const mathBlockMatch = /\$\$([\s\S]+?)\$\$/.exec(remaining)
    if (mathBlockMatch && (earliest === -1 || mathBlockMatch.index < earliest)) {
      earliest = mathBlockMatch.index
      matchType = 'math-block'
      matchData = mathBlockMatch
    }

    const mathInlineMatch = /\$([^\$]+?)\$/.exec(remaining)
    // Currency amounts use $...$ pairs all over finance prose - only treat
    // a $-span as math when it actually looks like math (TeX commands,
    // ^/_/braces, or a pure numeric expression). Everything else is text.
    const mathContent = mathInlineMatch ? mathInlineMatch[1] : ''
    const looksMath = !!mathInlineMatch && (/\\/.test(mathContent) || /[\^_{}]/.test(mathContent) || /^[\d\s.+\-*/()=]+$/.test(mathContent.trim()))
    if (looksMath && mathInlineMatch && (earliest === -1 || mathInlineMatch.index < earliest)) {
      earliest = mathInlineMatch.index
      matchType = 'math-inline'
      matchData = mathInlineMatch
    }

    const boldMatch = /\*\*(.+?)\*\*/.exec(remaining)
    if (boldMatch && (earliest === -1 || boldMatch.index < earliest)) {
      earliest = boldMatch.index
      matchType = 'bold'
      matchData = boldMatch
    }

    const italicMatch = /(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/.exec(remaining)
    if (italicMatch && (earliest === -1 || italicMatch.index < earliest)) {
      earliest = italicMatch.index
      matchType = 'italic'
      matchData = italicMatch
    }

    const codeMatch = /`([^`]+)`/.exec(remaining)
    if (codeMatch && (earliest === -1 || codeMatch.index < earliest)) {
      earliest = codeMatch.index
      matchType = 'code'
      matchData = codeMatch
    }

    const linkMatch = /\[([^\]]+)\]\(([^)]+)\)/.exec(remaining)
    if (linkMatch && (earliest === -1 || linkMatch.index < earliest)) {
      earliest = linkMatch.index
      matchType = 'link'
      matchData = linkMatch
    }

    const urlMatch = /(https?:\/\/[^\s<>")\]]+)/.exec(remaining)
    if (urlMatch && (earliest === -1 || urlMatch.index < earliest)) {
      earliest = urlMatch.index
      matchType = 'url'
      matchData = urlMatch
    }

    if (earliest === -1) {
      parts.push(remaining)
      break
    }

    if (earliest > 0) {
      parts.push(remaining.slice(0, earliest))
    }

    if (!matchData) break

    switch (matchType) {
      case 'math-block':
        parts.push(renderMathBlock(matchData[1], `${keyPrefix}-mb-${keyIdx++}`))
        remaining = remaining.slice(earliest + matchData[0].length)
        break
      case 'math-inline': {
        let inlineExpr = escapeHtml(matchData[1])
          .replace(/\\text\{([^}]+)\}/g, '$1')
          .replace(/\\mathbf\{([^}]+)\}/g, '<strong>$1</strong>')
          .replace(/\\times/g, '×')
          .replace(/\\div/g, '÷')
          .replace(/\\[a-zA-Z]+\{([^}]+)\}/g, '$1')
          .replace(/\\[a-zA-Z]+/g, '')
          .replace(/[{}]/g, '')
          .trim()
        parts.push(
          <span 
            key={`${keyPrefix}-mi-${keyIdx++}`} 
            className="font-mono text-[13px]"
            dangerouslySetInnerHTML={{ __html: inlineExpr }}
          />
        )
        remaining = remaining.slice(earliest + matchData[0].length)
        break
      }
      case 'bold':
        parts.push(<strong key={`${keyPrefix}-b-${keyIdx++}`} className="font-semibold text-on-surface">{matchData[1]}</strong>)
        remaining = remaining.slice(earliest + matchData[0].length)
        break
      case 'italic':
        parts.push(<em key={`${keyPrefix}-i-${keyIdx++}`} className="italic text-on-surface/80">{matchData[1]}</em>)
        remaining = remaining.slice(earliest + matchData[0].length)
        break
      case 'code':
        parts.push(
          <code key={`${keyPrefix}-c-${keyIdx++}`} className="font-mono text-[13px]">
            {matchData[1]}
          </code>
        )
        remaining = remaining.slice(earliest + matchData[0].length)
        break
      case 'link':
        parts.push(
          isSafeHttpUrl(matchData[2]) ? (
            <a
              key={`${keyPrefix}-l-${keyIdx++}`}
              href={matchData[2]}
              onClick={(e) => { e.preventDefault(); openUrlInZenithBrowser(matchData[2]) }}
              
              rel="noopener noreferrer"
              className="text-primary hover:text-primary/80 underline underline-offset-2 transition-colors"
            >
              {matchData[1]}
            </a>
          ) : (
            <span key={`${keyPrefix}-l-${keyIdx++}`} className="text-on-surface">{matchData[1]}</span>
          )
        )
        remaining = remaining.slice(earliest + matchData[0].length)
        break
      case 'url':
        parts.push(
          <a
            key={`${keyPrefix}-u-${keyIdx++}`}
            href={matchData[1]}
            onClick={(e) => { e.preventDefault(); openUrlInZenithBrowser(matchData[1]) }}
            
            rel="noopener noreferrer"
            className="text-primary hover:text-primary/80 underline underline-offset-2 break-all transition-colors"
          >
            {matchData[1]}
          </a>
        )
        remaining = remaining.slice(earliest + matchData[0].length)
        break
    }
  }

  return parts
}

function renderBlocks(content: string): React.ReactNode[] {
  const cleaned = content.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<tool_call>[\s\S]*$/, '')
  const blocks = parseBlocks(cleaned)
  return blocks.map((block, idx) => {
    switch (block.type) {
      case 'heading': {
        const lvl = block.level || 1
        const cls = lvl === 1 ? 'text-lg font-bold mt-4 mb-2 text-on-surface'
          : lvl === 2 ? 'text-base font-semibold mt-3 mb-1.5 text-on-surface'
          : 'text-sm font-semibold mt-2 mb-1 text-on-surface/90'
        const Tag = lvl <= 2 ? 'h2' : 'h3'
        return <Tag key={idx} className={cls}>{renderInline(block.content || '', `h-${idx}`)}</Tag>
      }
      case 'paragraph':
        return (
          <p key={idx} className="text-on-surface leading-relaxed whitespace-pre-wrap">
            {renderInline(block.content || '', `p-${idx}`)}
          </p>
        )
      case 'list':
        const ListTag = block.ordered ? 'ol' : 'ul'
        return (
          <ListTag key={idx} className={`${block.ordered ? 'list-decimal' : 'list-disc'} pl-5 space-y-1 text-on-surface leading-relaxed`}>
            {(block.items || []).map((item, li) => (
              <li key={li} style={{ marginLeft: item.indent * 8 }}>{renderInline(item.text, `li-${idx}-${li}`)}</li>
            ))}
          </ListTag>
        )
      case 'code':
        return (
          <div key={idx} className="my-2 rounded-lg overflow-hidden border border-outline-variant/30">
            {block.language && (
              <div className="px-3 py-1 bg-surface-container-high text-[10px] font-label-mono text-on-surface-variant uppercase tracking-wider border-b border-outline-variant/30">
                {block.language}
              </div>
            )}
            <pre className="p-3 bg-surface-container overflow-x-auto">
              <code className="text-[13px] font-mono text-on-surface/90 whitespace-pre">{block.content}</code>
            </pre>
          </div>
        )
      case 'table': {
        const rows = block.rows || []
        if (rows.length < 2) return null
        const header = rows[0]
        const body = rows.slice(1)
        return (
          <div key={idx} className="my-3 overflow-x-auto rounded-lg border border-outline-variant/30">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  {header.map((cell, ci) => (
                    <th
                      key={ci}
                      className="px-3 py-2 text-left font-semibold text-on-surface whitespace-nowrap border-b border-outline-variant/30 align-top"
                    >
                      {renderInline(cell, `th-${idx}-${ci}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {body.map((row, ri) => (
                  <tr key={ri} className="even:bg-surface-container/30 hover:bg-primary/5 transition-colors">
                    {row.map((cell, ci) => (
                      <td
                        key={ci}
                        className="px-3 py-2 text-on-surface border-b border-outline-variant/15 align-top break-words max-w-xs"
                      >
                        {renderInline(cell, `td-${idx}-${ri}-${ci}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      case 'blank':
        return <div key={idx} className="h-2" />
      case 'svg': {
        const rawSvg = block.content || ''
        const safeSvg = rawSvg
          .replace(/<script[\s\S]*?(<\/script>)?>/gi, '')
          .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
          .replace(/href\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, 'href="#"')
        return (
          <div
            key={idx}
            className="my-3 flex justify-center rounded-xl bg-[#101012] p-2 [&>svg]:h-auto [&>svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: safeSvg }}
          />
        )
      }
      case 'chart':
        return block.chartData ? (
          <Suspense key={idx} fallback={<div className="py-6 text-center text-sm text-on-surface-variant">Loading chart…</div>}>
            <InteractiveChart data={block.chartData as any} />
          </Suspense>
        ) : null
      case 'math':
        return renderMathBlock(block.content || '', `math-${idx}`)
      default:
        return null
    }
  })
}

export function RenderMessage({ content }: { content: string }) {
  return <div className="space-y-2">{renderBlocks(cleanChatText(content))}</div>
}
