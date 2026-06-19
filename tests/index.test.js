import { describe, it, expect, vi, beforeEach } from 'vitest'
import crypto from 'crypto'
import { twilio } from '../src/index.js'

const make = (extra = {}) => twilio({ accountSid: 'AC123', authToken: 'tok', from: '+15550000000', ...extra })

beforeEach(() => {
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ sid: 'SM123', status: 'queued' }) }))
})

describe('contract', () => {
  it('throws without accountSid/authToken', () => {
    expect(() => twilio({ accountSid: 'x' })).toThrow(/accountSid and authToken/)
  })
})

describe('send', () => {
  it('posts to the Messages API and returns the sid', async () => {
    const out = await make().send({ to: '+359888123456', body: 'hi' })
    expect(out).toEqual({ messageId: 'SM123' })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toContain('/Accounts/AC123/Messages.json')
    expect(opts.headers.Authorization).toMatch(/^Basic /)
    const body = opts.body.toString()
    expect(body).toContain('To=%2B359888123456')
    expect(body).toContain('Body=hi')
    expect(body).toContain('From=%2B15550000000')
  })

  it('throws with code + status on a 4xx', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ code: 21211, message: 'invalid To' }) }))
    await expect(make().send({ to: 'x', body: 'y' })).rejects.toMatchObject({ code: 21211, status: 400 })
  })
})

describe('parseInbound / parseStatus', () => {
  it('parses an inbound form body', () => {
    const out = make().parseInbound({ body: { From: '+359', To: '+1', Body: 'hey', MessageSid: 'SM1', NumMedia: '0' } })
    expect(out).toMatchObject({ from: '+359', to: '+1', body: 'hey', messageId: 'SM1' })
  })
  it('maps a status callback (in-flight statuses → undefined)', () => {
    const p = make()
    expect(p.parseStatus({ body: { MessageSid: 'SM1', MessageStatus: 'delivered', To: '+359' } })).toMatchObject({ messageId: 'SM1', status: 'delivered', recipient: '+359' })
    expect(p.parseStatus({ body: { MessageSid: 'SM1', MessageStatus: 'queued' } }).status).toBeUndefined()
  })
})

describe('verifySignature', () => {
  it('validates a correct X-Twilio-Signature', () => {
    const p = make({ webhookBaseUrl: 'https://wb.example.com' })
    const params = { To: '+359', Body: 'hi' }
    const url = 'https://wb.example.com/sms/webhooks/twilio/status'
    const data = Object.keys(params).sort().reduce((a, k) => a + k + params[k], url)
    const sig = crypto.createHmac('sha1', 'tok').update(Buffer.from(data, 'utf-8')).digest('base64')
    const req = { body: params, originalUrl: '/sms/webhooks/twilio/status', get: (h) => (h === 'X-Twilio-Signature' ? sig : null) }
    expect(p.verifySignature(req)).toBe(true)
    expect(p.verifySignature({ ...req, get: () => 'wrong' })).toBe(false)
  })
  it('skips when validateWebhooks is false', () => {
    expect(make({ validateWebhooks: false }).verifySignature({ get: () => null, body: {} })).toBe(true)
  })
})

describe('classifyError', () => {
  it('marks invalid-number codes permanent, transient otherwise', () => {
    expect(make().classifyError({ code: 21211, message: 'invalid' }).permanent).toBe(true)
    expect(make().classifyError({ code: 30001, message: 'queue overflow' }).permanent).toBe(false)
  })
})
