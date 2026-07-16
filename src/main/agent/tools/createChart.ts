import type { AgentTool } from '../types'

const COLORS = [
  '#0ea5e9', '#89ceff', '#44e2cd', '#03c6b2', '#f59e0b',
  '#ef4444', '#8b5cf6', '#ec4899', '#10b981', '#6366f1',
  '#f97316', '#14b8a6', '#a855f7', '#e11d48', '#06b6d4',
]

function escSvg(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function createPieChart(data: { label: string; value: number }[], title: string, size = 400): string {
  const total = data.reduce((s, d) => s + Math.max(0, d.value), 0)
  if (total === 0) return '<svg></svg>'

  const cx = size / 2
  const cy = size / 2
  const r = size * 0.35
  let cumAngle = -Math.PI / 2

  const slices: string[] = []
  const legendItems: string[] = []

  data.forEach((d, i) => {
    const angle = (Math.max(0, d.value) / total) * 2 * Math.PI
    if (angle < 0.001) return

    const x1 = cx + r * Math.cos(cumAngle)
    const y1 = cy + r * Math.sin(cumAngle)
    const x2 = cx + r * Math.cos(cumAngle + angle)
    const y2 = cy + r * Math.sin(cumAngle + angle)
    const largeArc = angle > Math.PI ? 1 : 0
    const color = COLORS[i % COLORS.length]

    slices.push(
      `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z" fill="${color}" stroke="#0b1326" stroke-width="1.5"/>`
    )

    const pct = ((d.value / total) * 100).toFixed(1)
    const midAngle = cumAngle + angle / 2
    const labelR = r * 0.65
    const lx = cx + labelR * Math.cos(midAngle)
    const ly = cy + labelR * Math.sin(midAngle)
    if (angle > 0.3) {
      slices.push(
        `<text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle" fill="#fff" font-size="11" font-weight="600" font-family="Inter,sans-serif">${escSvg(pct)}%</text>`
      )
    }

    legendItems.push(
      `<rect x="0" y="${i * 22}" width="14" height="14" rx="3" fill="${color}"/>` +
      `<text x="20" y="${i * 22 + 11}" fill="#c8d6e5" font-size="12" font-family="Inter,sans-serif">${escSvg(d.label)} (${escSvg(String(d.value))})</text>`
    )

    cumAngle += angle
  })

  const legendWidth = 180
  const totalWidth = size + legendWidth + 20

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${size}" width="${totalWidth}" height="${size}" style="background:#0f1a2e;border-radius:12px;">
  <text x="${size / 2}" y="24" text-anchor="middle" fill="#e2e8f0" font-size="14" font-weight="700" font-family="Inter,sans-serif">${escSvg(title)}</text>
  <g transform="translate(0, 35)">${slices.join('\n  ')}</g>
  <g transform="translate(${size + 16}, 60)">${legendItems.join('\n  ')}</g>
</svg>`
}

function createBarChart(data: { label: string; value: number }[], title: string, width = 600, height = 350): string {
  if (data.length === 0) return '<svg></svg>'

  const maxVal = Math.max(...data.map(d => d.value))
  const barWidth = Math.min(50, (width - 80) / data.length - 8)
  const chartHeight = height - 80
  const chartWidth = data.length * (barWidth + 8)
  const offsetX = (width - chartWidth) / 2

  const bars: string[] = []
  const labels: string[] = []

  // Grid lines
  for (let i = 0; i <= 4; i++) {
    const y = 40 + chartHeight - (chartHeight * i) / 4
    const val = ((maxVal * i) / 4).toFixed(0)
    bars.push(`<line x1="${offsetX - 5}" y1="${y}" x2="${offsetX + chartWidth}" y2="${y}" stroke="#1e3a5f" stroke-width="0.5"/>`)
    bars.push(`<text x="${offsetX - 10}" y="${y + 4}" text-anchor="end" fill="#8899aa" font-size="10" font-family="Inter,sans-serif">${escSvg(val)}</text>`)
  }

  data.forEach((d, i) => {
    const barH = maxVal > 0 ? (d.value / maxVal) * chartHeight : 0
    const x = offsetX + i * (barWidth + 8)
    const y = 40 + chartHeight - barH
    const color = COLORS[i % COLORS.length]

    bars.push(
      `<rect x="${x}" y="${y}" width="${barWidth}" height="${barH}" rx="4" fill="${color}" opacity="0.9">
        <animate attributeName="height" from="0" to="${barH}" dur="0.5s" fill="freeze"/>
        <animate attributeName="y" from="${40 + chartHeight}" to="${y}" dur="0.5s" fill="freeze"/>
      </rect>`
    )

    const pct = maxVal > 0 ? ((d.value / maxVal) * 100).toFixed(1) : '0'
    bars.push(
      `<text x="${x + barWidth / 2}" y="${y - 6}" text-anchor="middle" fill="#c8d6e5" font-size="10" font-family="Inter,sans-serif">${escSvg(String(d.value))}</text>`
    )

    const labelX = x + barWidth / 2
    const labelY = 40 + chartHeight + 16
    const label = d.label.length > 8 ? d.label.slice(0, 7) + '...' : d.label
    labels.push(
      `<text x="${labelX}" y="${labelY}" text-anchor="middle" fill="#8899aa" font-size="10" font-family="Inter,sans-serif" transform="rotate(-25 ${labelX} ${labelY})">${escSvg(label)}</text>`
    )
  })

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="background:#0f1a2e;border-radius:12px;">
  <text x="${width / 2}" y="24" text-anchor="middle" fill="#e2e8f0" font-size="14" font-weight="700" font-family="Inter,sans-serif">${escSvg(title)}</text>
  <g>${bars.join('\n  ')}</g>
  <g>${labels.join('\n  ')}</g>
</svg>`
}

export const createChartTool: AgentTool = {
  name: 'create_chart',
  description: 'Generate a pie chart or bar graph as an SVG image. Provide labels and values. Returns an SVG string the renderer will display inline.',
  parameters: {
    type: 'object',
    properties: {
      chart_type: {
        type: 'string',
        enum: ['pie', 'bar'],
        description: 'Type of chart: "pie" for pie/donut chart, "bar" for vertical bar graph'
      },
      title: {
        type: 'string',
        description: 'Chart title'
      },
      labels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Array of category labels'
      },
      values: {
        type: 'array',
        items: { type: 'number' },
        description: 'Array of numeric values (same length as labels)'
      }
    },
    required: ['chart_type', 'title', 'labels', 'values']
  },
  execute: async (args) => {
    const chartType = (args.chart_type as string) || 'bar'
    const title = (args.title as string) || 'Chart'
    const labels = args.labels as string[] | undefined
    const values = args.values as number[] | undefined

    if (!labels || !values || labels.length === 0) {
      return JSON.stringify({ error: 'labels and values arrays are required' })
    }
    if (labels.length !== values.length) {
      return JSON.stringify({ error: 'labels and values must have the same length' })
    }

    const data = labels.map((label, i) => ({ label, value: Number(values[i]) || 0 }))

    let svg: string
    if (chartType === 'pie') {
      svg = createPieChart(data, title)
    } else {
      svg = createBarChart(data, title)
    }

    return JSON.stringify({ chart_type: chartType, title, svg })
  },
}
