import { describe, it, expect } from 'vitest'
import { buildHeuristicGraph } from './connect'
import { SEED_NEWS, classifySector, SECTORS } from './seed'

const SECTOR_IDS = SECTORS.map((s) => s.id)

describe('buildHeuristicGraph', () => {
  it('returns one node per article and an array of links', () => {
    const graph = buildHeuristicGraph(SEED_NEWS)
    expect(graph.nodes.length).toBe(SEED_NEWS.length)
    expect(Array.isArray(graph.links)).toBe(true)
  })
})

describe('classifySector', () => {
  it('classifies an RBI headline into one of the known sectors', () => {
    const sector = classifySector({ title: 'RBI holds repo rate', summary: '', tickers: ['RBI'] })
    expect(typeof sector).toBe('string')
    expect(SECTOR_IDS).toContain(sector)
  })
})
