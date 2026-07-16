import React, { useRef } from 'react'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js'
import { Bar, Line, Pie, Doughnut } from 'react-chartjs-2'

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler,
)

interface ChartData {
  type: 'bar' | 'line' | 'pie' | 'doughnut'
  title: string
  labels: string[]
  values: number[]
  highValues?: number[]
  lowValues?: number[]
  currency?: string
}

const COLORS = {
  primary: '#89ceff',
  secondary: '#44e2cd',
  accent: '#0ea5e9',
  high: '#22c55e',
  mid: '#89ceff',
  low: '#ef4444',
  surface: '#1e293b',
  text: '#e2e8f0',
  grid: 'rgba(139,206,239,0.1)',
}

function formatCurrency(value: number, currency: string): string {
  if (value >= 1e12) return `${currency}${(value / 1e12).toFixed(2)}T`
  if (value >= 1e9) return `${currency}${(value / 1e9).toFixed(2)}B`
  if (value >= 1e6) return `${currency}${(value / 1e6).toFixed(2)}M`
  if (value >= 1e3) return `${currency}${(value / 1e3).toFixed(1)}k`
  return `${currency}${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export const InteractiveChart = React.memo(function InteractiveChart({ data }: { data: ChartData }) {
  const chartRef = useRef<any>(null)

  if (!data || !data.labels || !data.values || data.labels.length === 0) return null

  const isPie = data.type === 'pie' || data.type === 'doughnut'
  const currency = data.currency || '$'
  const hasProjection = data.highValues && data.lowValues && data.highValues.length > 0

  const pieColors = [
    '#89ceff', '#44e2cd', '#0ea5e9', '#f59e0b', '#ef4444',
    '#8b5cf6', '#10b981', '#f97316', '#06b6d4', '#ec4899',
  ]

  const chartData = isPie
    ? {
        labels: data.labels,
        datasets: [{
          data: data.values,
          backgroundColor: pieColors.slice(0, data.labels.length),
          borderColor: COLORS.surface,
          borderWidth: 2,
        }],
      }
    : hasProjection
      ? {
          labels: data.labels,
          datasets: [
            {
              label: 'Projected High',
              data: data.highValues,
              borderColor: COLORS.high,
              backgroundColor: 'rgba(34,197,94,0.1)',
              borderWidth: 2,
              borderDash: [6, 3],
              fill: false,
              pointBackgroundColor: COLORS.high,
              pointBorderColor: COLORS.surface,
              pointBorderWidth: 2,
              pointRadius: 4,
              pointHoverRadius: 7,
              tension: 0.3,
              order: 1,
            },
            {
              label: 'Projected Mid',
              data: data.values,
              borderColor: COLORS.mid,
              backgroundColor: 'rgba(137,206,255,0.15)',
              borderWidth: 3,
              fill: true,
              pointBackgroundColor: COLORS.mid,
              pointBorderColor: COLORS.surface,
              pointBorderWidth: 2,
              pointRadius: 5,
              pointHoverRadius: 8,
              tension: 0.3,
              order: 0,
            },
            {
              label: 'Projected Low',
              data: data.lowValues,
              borderColor: COLORS.low,
              backgroundColor: 'rgba(239,68,68,0.1)',
              borderWidth: 2,
              borderDash: [6, 3],
              fill: false,
              pointBackgroundColor: COLORS.low,
              pointBorderColor: COLORS.surface,
              pointBorderWidth: 2,
              pointRadius: 4,
              pointHoverRadius: 7,
              tension: 0.3,
              order: 2,
            },
          ],
        }
      : {
          labels: data.labels,
          datasets: [{
            label: data.title,
            data: data.values,
            backgroundColor: data.type === 'bar'
              ? data.values.map((_, i) => i === 0 ? COLORS.primary : COLORS.secondary)
              : 'rgba(137,206,255,0.2)',
            borderColor: data.type === 'bar'
              ? data.values.map((_, i) => i === 0 ? COLORS.primary : COLORS.secondary)
              : COLORS.primary,
            borderWidth: data.type === 'bar' ? 2 : 2,
            borderRadius: data.type === 'bar' ? 6 : 0,
            fill: data.type === 'line',
            pointBackgroundColor: COLORS.primary,
            pointBorderColor: COLORS.surface,
            pointBorderWidth: 2,
            pointRadius: 5,
            pointHoverRadius: 8,
            tension: 0.3,
          }],
        }

  const formatVal = (v: number) => formatCurrency(v, currency)

  const options: any = isPie
    ? {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'bottom' as const,
            labels: { color: COLORS.text, font: { size: 12 }, padding: 16 },
          },
          title: {
            display: true,
            text: data.title,
            color: COLORS.text,
            font: { size: 14, weight: 'bold' as const },
            padding: { bottom: 16 },
          },
          tooltip: {
            backgroundColor: COLORS.surface,
            titleColor: COLORS.text,
            bodyColor: COLORS.text,
            borderColor: COLORS.primary,
            borderWidth: 1,
            callbacks: {
              label: (ctx: any) => {
                const total = ctx.dataset.data.reduce((a: number, b: number) => a + b, 0)
                const pct = ((ctx.parsed / total) * 100).toFixed(1)
                return ` ${ctx.label}: ${formatVal(ctx.parsed)} (${pct}%)`
              },
            },
          },
        },
      }
    : {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index' as const,
          intersect: false,
        },
        scales: {
          x: {
            grid: { color: COLORS.grid },
            ticks: { color: COLORS.text, font: { size: 11 } },
          },
          y: {
            grid: { color: COLORS.grid },
            ticks: {
              color: COLORS.text,
              font: { size: 11 },
              callback: (v: any) => formatVal(v),
            },
          },
        },
        plugins: {
          legend: hasProjection ? {
            display: true,
            position: 'bottom' as const,
            labels: {
              color: COLORS.text,
              font: { size: 11 },
              padding: 16,
              usePointStyle: true,
              pointStyle: 'line',
            },
          } : { display: false },
          title: {
            display: true,
            text: data.title,
            color: COLORS.text,
            font: { size: 14, weight: 'bold' as const },
            padding: { bottom: 16 },
          },
          tooltip: {
            backgroundColor: COLORS.surface,
            titleColor: COLORS.text,
            bodyColor: COLORS.text,
            borderColor: COLORS.primary,
            borderWidth: 1,
            callbacks: {
              label: (ctx: any) => {
                const val = ctx.parsed?.y ?? ctx.parsed ?? 0
                return ` ${ctx.dataset.label}: ${formatVal(val)}`
              },
            },
          },
        },
      }

  const ChartComponent = data.type === 'bar' ? Bar
    : data.type === 'line' ? Line
    : data.type === 'doughnut' ? Doughnut
    : Pie

  return (
    <div className="my-4 p-4 rounded-xl bg-surface-container/80 border border-outline-variant/30 backdrop-blur-md">
      <div style={{ height: isPie ? '280px' : '320px' }}>
        <ChartComponent ref={chartRef} data={chartData} options={options} />
      </div>
      {hasProjection && (
        <div className="flex justify-center gap-6 mt-2 text-[11px]">
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 rounded" style={{ backgroundColor: COLORS.high }}></span>
            <span className="text-on-surface-variant">High</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 rounded" style={{ backgroundColor: COLORS.mid }}></span>
            <span className="text-on-surface-variant">Mid</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 rounded" style={{ backgroundColor: COLORS.low }}></span>
            <span className="text-on-surface-variant">Low</span>
          </span>
        </div>
      )}
    </div>
  )
})
