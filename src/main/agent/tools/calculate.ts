import { runInNewContext } from 'vm'
import type { AgentTool } from '../types'

const BLOCKLIST = /\b(require|import|process|global|constructor|prototype|eval|function|=>|await|async|fetch|window|document|__|proxy)\b/g

function clampNum(n: number): number {
  if (!isFinite(n)) throw new Error('Result is not a finite number')
  if (Math.abs(n) > 1e15) throw new Error('Result out of safe range')
  return n
}

// Evaluate a plain arithmetic expression in an isolated sandbox (no Node globals).
function evalExpression(expr: string): number {
  const cleaned = expr.replace(BLOCKLIST, '').replace(/[^\d+\-*/().%\s,]/g, '')
  if (cleaned.trim().length === 0) throw new Error('Empty expression')
  if (cleaned.length > 200) throw new Error('Expression too long')
  const sandbox = {
    Math,
    abs: Math.abs, min: Math.min, max: Math.max, sqrt: Math.sqrt,
    pow: Math.pow, round: Math.round, floor: Math.floor, ceil: Math.ceil,
    log: Math.log, log10: Math.log10, exp: Math.exp, sign: Math.sign,
    PI: Math.PI, E: Math.E,
  }
  const result = runInNewContext(`(${cleaned})`, sandbox, { timeout: 500 })
  return clampNum(Number(result))
}

function fmt(n: number, decimals = 2): string {
  return Number(n.toFixed(decimals)).toLocaleString('en-US', { maximumFractionDigits: decimals })
}

export const calculateTool: AgentTool = {
  name: 'calculate',
  description:
    'Deterministically compute financial math with NO hallucination: arithmetic, percentages, P/E, CAGR, margin, % change. ' +
    'Use this whenever you need a ratio, percentage, or derived number instead of estimating it. ' +
    'Pass either { expression: "250 / 5" } or a named formula with its inputs ' +
    '(pe: price,eps | pctChange: old,new | cagr: start,end,years | margin: revenue,profit | ratio: a,b).',
  parameters: {
    type: 'object',
    properties: {
      expression: { type: 'string', description: 'Arithmetic expression, e.g. "250 / 5 * 100"' },
      formula: {
        type: 'string',
        enum: ['pe', 'pctChange', 'cagr', 'margin', 'ratio'],
        description: 'Named formula to compute',
      },
      price: { type: 'number' },
      eps: { type: 'number' },
      old: { type: 'number' },
      new: { type: 'number' },
      start: { type: 'number' },
      end: { type: 'number' },
      years: { type: 'number' },
      revenue: { type: 'number' },
      profit: { type: 'number' },
      a: { type: 'number' },
      b: { type: 'number' },
    },
  },
  async execute(args: Record<string, unknown>): Promise<string> {
    try {
      let value: number
      let label = ''

      if (args.formula && typeof args.formula === 'string') {
        switch (args.formula) {
          case 'pe': {
            const price = Number(args.price)
            const eps = Number(args.eps)
            if (!price || !eps) throw new Error('pe requires price and eps')
            value = clampNum(price / eps)
            label = `P/E = ${fmt(price)} / ${fmt(eps)} = ${fmt(value)}`
            break
          }
          case 'pctChange': {
            const oldV = Number(args.old)
            const newV = Number(args.new)
            if (!oldV) throw new Error('pctChange requires old and new (old != 0)')
            value = clampNum(((newV - oldV) / Math.abs(oldV)) * 100)
            label = `% change = (${fmt(newV)} - ${fmt(oldV)}) / ${fmt(oldV)} × 100 = ${fmt(value)}%`
            break
          }
          case 'cagr': {
            const start = Number(args.start)
            const end = Number(args.end)
            const years = Number(args.years)
            if (!start || !years) throw new Error('cagr requires start, end, years')
            value = clampNum((Math.pow(end / start, 1 / years) - 1) * 100)
            label = `CAGR = (${fmt(end)} / ${fmt(start)})^(1/${fmt(years)}) - 1 = ${fmt(value)}%`
            break
          }
          case 'margin': {
            const revenue = Number(args.revenue)
            const profit = Number(args.profit)
            if (!revenue) throw new Error('margin requires revenue and profit (revenue != 0)')
            value = clampNum((profit / revenue) * 100)
            label = `Margin = ${fmt(profit)} / ${fmt(revenue)} × 100 = ${fmt(value)}%`
            break
          }
          case 'ratio': {
            const a = Number(args.a)
            const b = Number(args.b)
            if (!b) throw new Error('ratio requires a and b (b != 0)')
            value = clampNum(a / b)
            label = `Ratio = ${fmt(a)} / ${fmt(b)} = ${fmt(value)}`
            break
          }
          default:
            throw new Error('Unknown formula')
        }
      } else if (args.expression && typeof args.expression === 'string') {
        value = evalExpression(String(args.expression))
        label = `${String(args.expression)} = ${fmt(value)}`
      } else {
        throw new Error('Provide either "expression" or "formula" with inputs')
      }

      return JSON.stringify({ ok: true, value: Number(value.toFixed(6)), display: label })
    } catch (err: any) {
      return JSON.stringify({ ok: false, error: err.message || 'Calculation failed' })
    }
  },
}
