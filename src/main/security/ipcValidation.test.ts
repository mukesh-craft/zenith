import { describe, it, expect } from 'vitest'
import { validateChannel, validatePayload } from './ipcValidation'

describe('validateChannel', () => {
  it('accepts a known channel', () => {
    expect(validateChannel('news:getGraph')).toBe(true)
  })

  it('rejects an unknown channel', () => {
    expect(validateChannel('totally:unknown')).toBe(false)
  })
})

describe('validatePayload', () => {
  it('accepts a valid options:price payload', () => {
    const payload = { S: 1, K: 1, T: 0.1, r: 0.05, sigma: 0.2, type: 'call' }
    expect(validatePayload('options:price', payload)).toBe(true)
  })

  it('rejects an invalid options:price payload', () => {
    expect(validatePayload('options:price', { S: 'x' })).toBe(false)
  })
})
