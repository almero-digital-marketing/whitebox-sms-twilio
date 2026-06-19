import crypto from 'crypto'

// Twilio provider for whitebox-pro-server-plugin-sms. Raw REST (no SDK): send via the
// Messages API, inbound + status webhooks parsed from form bodies, X-Twilio-
// Signature verification. Compose: sms({ provider: twilio({ … }) }).

const API = 'https://api.twilio.com/2010-04-01/Accounts'

// Twilio MessageStatus → whitebox canonical status (queued/sending/accepted/
// scheduled are in-flight → no advance).
const STATUS_MAP = { sent: 'sent', delivered: 'delivered', undelivered: 'undelivered', failed: 'failed' }

// Error codes that mean the number is unusable (don't retry / blocklist).
const PERMANENT_CODES = new Set([21211, 21214, 21217, 21219, 21610, 21612, 21614, 21408])

export function twilio({ accountSid, authToken, from, messagingServiceSid, statusCallback, webhookBaseUrl, validateWebhooks = true } = {}) {
  if (!accountSid || !authToken) throw new Error('twilio(): accountSid and authToken are required')
  const auth = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64')

  function webhookUrl(req) {
    const path = req.originalUrl || req.url || ''
    if (webhookBaseUrl) return webhookBaseUrl.replace(/\/$/, '') + path
    return `${req.protocol}://${req.get?.('host') || req.headers?.host}${path}`
  }

  return {
    name: 'twilio',

    async send({ to, from: msgFrom, body, media }) {
      const params = new URLSearchParams()
      params.set('To', to)
      if (messagingServiceSid) params.set('MessagingServiceSid', messagingServiceSid)
      else params.set('From', msgFrom || from)
      if (body) params.set('Body', body)
      for (const m of media || []) params.append('MediaUrl', m)
      if (statusCallback) params.set('StatusCallback', statusCallback)

      const resp = await fetch(`${API}/${accountSid}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params,
      })
      const json = await resp.json().catch(() => ({}))
      if (!resp.ok) throw Object.assign(new Error(json.message || `Twilio ${resp.status}`), { code: json.code, status: resp.status })
      return { messageId: json.sid || null }
    },

    verifySignature(req /* , kind */) {
      if (!validateWebhooks) return true
      const signature = req.get?.('X-Twilio-Signature') || req.headers?.['x-twilio-signature']
      if (!signature) return false
      const params = req.body || {}
      const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], webhookUrl(req))
      const expected = crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64')
      try { return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature))) } catch { return false }
    },

    parseInbound(req) {
      const b = req.body || {}
      const media = []
      const n = parseInt(b.NumMedia || '0', 10)
      for (let i = 0; i < n; i++) if (b[`MediaUrl${i}`]) media.push(b[`MediaUrl${i}`])
      return { from: b.From, to: b.To, body: b.Body, media, messageId: b.MessageSid }
    },

    parseStatus(req) {
      const b = req.body || {}
      return {
        messageId: b.MessageSid || null,
        status: STATUS_MAP[b.MessageStatus],
        recipient: b.To || null,
        errorMessage: b.ErrorCode ? `Twilio error ${b.ErrorCode}` : null,
      }
    },

    classifyError(err) {
      if (!err) return { permanent: false }
      const code = Number(err.code ?? err.statusCode)
      const msg = String(err.message || '')
      const permanent = PERMANENT_CODES.has(code) || /invalid|not a valid|unsubscrib|cannot route|not.*mobile|blacklist/i.test(msg)
      return { permanent, statusCode: err.status ?? (Number.isFinite(code) ? code : null), message: msg }
    },
  }
}

export default twilio
