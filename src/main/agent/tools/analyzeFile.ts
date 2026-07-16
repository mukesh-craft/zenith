import type { AgentTool } from '../types'
import { getUploadedFileContent } from '../../storage/files'

const MAX_CONTEXT_CHARS = 30000

function parseCsv(content: string): { headers: string[]; rows: string[][]; summary: string } {
  const lines = content.trim().split('\n')
  if (lines.length === 0) return { headers: [], rows: [], summary: 'Empty file' }

  const parseRow = (line: string): string[] => {
    const cells: string[] = []
    let current = ''
    let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') { current += '"'; i++ }
        else if (ch === '"') inQuotes = false
        else current += ch
      } else {
        if (ch === '"') inQuotes = true
        else if (ch === ',' || ch === '\t') { cells.push(current.trim()); current = '' }
        else current += ch
      }
    }
    cells.push(current.trim())
    return cells
  }

  const headers = parseRow(lines[0])
  const rows = lines.slice(1).filter(l => l.trim()).map(parseRow)

  // Compute numeric stats
  const numericCols: number[] = []
  headers.forEach((_, ci) => {
    const vals = rows.map(r => parseFloat(r[ci]?.replace(/[₹$€£¥,]/g, ''))).filter(v => !isNaN(v))
    if (vals.length > rows.length * 0.5) numericCols.push(ci)
  })

  let summary = `CSV: ${headers.length} columns, ${rows.length} rows.\n`
  summary += `Columns: ${headers.join(', ')}\n`

  for (const ci of numericCols) {
    const vals = rows.map(r => parseFloat(r[ci]?.replace(/[₹$€£¥,]/g, ''))).filter(v => !isNaN(v))
    if (vals.length === 0) continue
    const min = Math.min(...vals)
    const max = Math.max(...vals)
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length
    summary += `${headers[ci]}: min=${min}, max=${max}, avg=${avg.toFixed(2)}\n`
  }

  // Show first 5 rows as markdown table
  summary += '\nFirst rows:\n| ' + headers.join(' | ') + ' |\n| ' + headers.map(() => '---').join(' | ') + ' |\n'
  for (const row of rows.slice(0, 5)) {
    summary += '| ' + row.join(' | ') + ' |\n'
  }

  return { headers, rows, summary }
}

function parseJson(content: string): { data: unknown; summary: string } {
  try {
    const data = JSON.parse(content)
    let summary = ''

    if (Array.isArray(data)) {
      summary = `JSON array: ${data.length} items.\n`
      if (data.length > 0 && typeof data[0] === 'object' && data[0] !== null) {
        const keys = Object.keys(data[0])
        summary += `Fields: ${keys.join(', ')}\n`
        // Numeric field stats
        for (const k of keys) {
          const vals = data.map((item: any) => item[k]).filter((v: any) => typeof v === 'number')
          if (vals.length > data.length * 0.5) {
            const min = Math.min(...vals)
            const max = Math.max(...vals)
            const avg = vals.reduce((a: number, b: number) => a + b, 0) / vals.length
            summary += `${k}: min=${min}, max=${max}, avg=${avg.toFixed(2)}\n`
          }
        }
        summary += '\nFirst items:\n' + JSON.stringify(data.slice(0, 3), null, 2)
      }
    } else if (typeof data === 'object' && data !== null) {
      const keys = Object.keys(data)
      summary = `JSON object with ${keys.length} fields: ${keys.join(', ')}\n`
      summary += JSON.stringify(data, null, 2).substring(0, 3000)
    } else {
      summary = `JSON value: ${JSON.stringify(data)}`
    }

    return { data, summary }
  } catch {
    return { data: null, summary: content.substring(0, 5000) }
  }
}

export const analyzeUploadedFileTool: AgentTool = {
  name: 'analyze_uploaded_file',
  description:
    "Read and analyze a finance data file the user uploaded (CSV / JSON / TXT). Provide the file_id returned by the upload API. You can also pass an optional 'query' to focus on a specific aspect. The tool returns the file's plain-text content (truncated if large) which you should use as the authoritative source.",
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description: 'The ID of the uploaded file to analyze',
      },
      query: {
        type: 'string',
        description: 'Optional specific aspect of the file the user is asking about',
      },
    },
    required: ['file_id'],
  },
  execute: async (args) => {
    const fileId = (args.file_id as string) || ''
    const query = (args.query as string) || ''
    if (!fileId) return JSON.stringify({ error: 'file_id is required' })

    try {
      const file = getUploadedFileContent(fileId)
      if (!file) return JSON.stringify({ error: 'File not found' })

      let content = file.content || ''
      let structuredSummary = ''

      const name = file.original_name.toLowerCase()
      if (name.endsWith('.csv') || name.endsWith('.tsv')) {
        const parsed = parseCsv(content)
        structuredSummary = parsed.summary
      } else if (name.endsWith('.json')) {
        const parsed = parseJson(content)
        structuredSummary = parsed.summary
      }

      const truncated = content.length > MAX_CONTEXT_CHARS
      if (truncated) content = content.substring(0, MAX_CONTEXT_CHARS) + '\n\n... [truncated]'

      return JSON.stringify({
        file_id: file.id,
        name: file.original_name,
        mime: file.mime_type,
        size_bytes: file.size_bytes,
        query,
        content,
        truncated,
        summary: file.summary || '',
        structured_analysis: structuredSummary || undefined,
      })
    } catch (err: any) {
      return JSON.stringify({ error: err.message || 'Failed to read uploaded file' })
    }
  },
}
