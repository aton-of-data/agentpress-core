// Example plugin: the agent looks up an order in the shop's own HTTP API.
// Not loaded from here. To use it, copy this folder to plugins/order_status/ and
// change the SDK import below to '../../packages/core/src/sdk.js'. Guide: docs/extending/.
import { definePressPlugin } from '../../../packages/core/src/sdk.js'

const ORDER_ID = /^[A-Za-z0-9-]{1,40}$/
const TEXT_MAX = 120

/** Keep only the fields the agent may repeat. The API's other fields never reach the model. */
export function shape(order) {
  const text = v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) : undefined)
  return {
    status: text(order?.status),
    carrier: text(order?.carrier),
    estimated_delivery: text(order?.estimated_delivery),
    tracking_url: typeof order?.tracking_url === 'string' && /^https:\/\//.test(order.tracking_url) ? order.tracking_url.slice(0, 300) : undefined,
  }
}

export default definePressPlugin({
  id: 'order_status',
  name: 'Order status',
  description: 'Lets the agent look up an order by its number in your shop API.',
  version: '1.0.0',
  category: 'examples',
  // The host name is part of the permission. Change it to your API's host.
  permissions: ['network:orders.example.com'],
  settings: [
    { key: 'api_key', label: 'API key', type: 'secret', help: 'Sent as a Bearer token to the orders API.' },
  ],
  tools: [{
    name: 'order_status_lookup',
    description: 'Look up one order by its order number. Returns status, carrier, estimated delivery and a tracking link. Call it when the customer gives an order number and asks where the order is. Do not guess a number.',
    parameters: { order_id: { type: 'string', description: 'Order number, letters, digits and dashes only' } },
    required: ['order_id'],
    async execute({ order_id }, ctx) {
      const id = String(order_id ?? '').trim()
      if (!ORDER_ID.test(id)) return { error: 'That does not look like an order number. Ask the customer to check it.' }
      if (!ctx.settings.api_key) return { error: 'The orders API is not configured for this client.' }
      let res
      try {
        res = await ctx.fetch(`https://orders.example.com/v1/orders/${encodeURIComponent(id)}`, {
          headers: { authorization: `Bearer ${ctx.settings.api_key}`, accept: 'application/json' },
          signal: ctx.signal,
        })
      } catch (e) {
        ctx.log.warn(`order lookup failed: ${e.message}`)
        return { error: 'The orders system did not answer. Offer a human instead of guessing.' }
      }
      if (res.status === 404) return { error: 'No order with that number.' }
      if (!res.ok) return { error: `The orders system answered HTTP ${res.status}.` }
      let body
      try { body = await res.json() } catch { return { error: 'The orders system sent an answer that is not JSON.' } }
      return { order_id: id, ...shape(body) }
    },
  }],
})
