import type { AgentTool } from '../types'

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const extractTableTool: AgentTool = {
  name: 'extract_table',
  description: 'Extract structured tabular data from a web page. Returns tables as formatted text. Use this for financial data, stock comparisons, or any structured data.',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The URL to extract tables from'
      },
      selector: {
        type: 'string',
        description: 'Optional CSS selector hint (e.g. "rates", "stock") — used to find matching tables by class or id'
      }
    },
    required: ['url']
  },
  execute: async (args) => {
    const url = args.url as string
    const selector = args.selector as string | undefined
    if (!url) return JSON.stringify({ error: 'URL is required' })

    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(20000),
        redirect: 'follow',
      })

      if (!response.ok) {
        return JSON.stringify({ error: `Failed to fetch: HTTP ${response.status}` })
      }

      const html = await response.text()

      let tablesHtml: string[] = []
      if (selector) {
        const selectorLower = selector.toLowerCase()
        const tableRegex = new RegExp(`<table[^>]*(?:class|id|data-[^=]*)="[^"]*${selectorLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^"]*"[^>]*>([\\s\\S]*?)<\\/table>`, 'gi')
        let m
        while ((m = tableRegex.exec(html)) !== null) {
          tablesHtml.push(`<table>${m[1]}</table>`)
        }
      }

      if (tablesHtml.length === 0) {
        const tableRegex = /<table[^>]*>([\s\S]*?)<\/table>/gi
        let m
        while ((m = tableRegex.exec(html)) !== null) {
          tablesHtml.push(`<table>${m[1]}</table>`)
        }
      }

      if (tablesHtml.length === 0) {
        return JSON.stringify({ url, tables: [], message: 'No tables found on this page.' })
      }

      const extracted: string[] = []

      for (let idx = 0; idx < Math.min(tablesHtml.length, 5); idx++) {
        const tableHtml = tablesHtml[idx]
        const rows: string[][] = []
        const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi

        let rowMatch
        while ((rowMatch = rowRegex.exec(tableHtml)) !== null) {
          const cells: string[] = []
          const cellRegex = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi
          let cellMatch
          while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
            cells.push(cellMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
          }
          if (cells.length > 0) rows.push(cells)
        }

        if (rows.length > 0) {
          const maxCols = Math.max(...rows.map(r => r.length))
          const normalized = rows.map(r => {
            while (r.length < maxCols) r.push('')
            return r
          })

          const header = normalized[0]
          const body = normalized.slice(1)

          let tableText = `Table ${idx + 1}:\n`
          tableText += '| ' + header.join(' | ') + ' |\n'
          tableText += '| ' + header.map(() => '---').join(' | ') + ' |\n'
          body.forEach(row => {
            tableText += '| ' + row.join(' | ') + ' |\n'
          })

          extracted.push(tableText)
        }
      }

      return JSON.stringify({
        url,
        tableCount: extracted.length,
        tables: extracted.map(t => t.substring(0, 3000))
      })
    } catch (err: any) {
      return JSON.stringify({ error: err.message || 'Failed to extract tables' })
    }
  }
}
