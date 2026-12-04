import { definePressPlugin } from '../../packages/core/src/sdk.js'

/** Sample business endpoints the starter blueprints call. Local demo only (PRESS_DEMO=1). */
export default definePressPlugin({
  id: 'demo_business_api',
  name: 'API de demonstração',
  description: 'Endpoints falsos de agenda e pedidos usados pelos blueprints de exemplo. Só em demo.',
  version: '1.0.0',
  category: 'demo',
  inject: ['webServer'],
  setup(ctx) {
    if (process.env.PRESS_DEMO !== '1') return
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path: '/press/demo-api', handler: (req, res) => {
        const url = new URL(req.url, 'http://x')
        const parts = url.pathname.split('/').filter(Boolean)
        let body
        if (parts[2] === 'orders' && parts[3]) {
          const id = decodeURIComponent(parts[3])
          const n = [...id].reduce((a, c) => a + c.charCodeAt(0), 0)
          body = { order_id: id, status: ['processing', 'shipped', 'out for delivery', 'delivered'][n % 4], carrier: 'Correios', eta_days: (n % 5) + 1, items: (n % 3) + 1 }
        } else if (parts[2] === 'appointments') {
          body = { day: url.searchParams.get('day') || 'next business day', free_slots: ['09:00', '10:30', '14:00', '16:30'] }
        }
        res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body ?? { error: 'not found' }))
      },
    }))
  },
})
