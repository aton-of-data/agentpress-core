# order_status

The agent looks up an order by its number in your shop's HTTP API and tells the customer where it is.

| | |
|---|---|
| Tool | `order_status_lookup({ order_id })` |
| Setting | `api_key` (secret), sent as `Authorization: Bearer <key>` |
| Permission | `network:orders.example.com` |
| Calls | `GET https://orders.example.com/v1/orders/<order_id>` |
| Returns | `{ order_id, status, carrier, estimated_delivery, tracking_url }`, or `{ error }` |

## What it demonstrates

- **A permission that names the host.** `ctx.fetch` refuses any other host, redirects, and private
  addresses. Change `orders.example.com` in `index.js` and in `permissions` to your API.
- **The model's argument is checked** before it reaches a URL: letters, digits and dashes, up to 40
  characters.
- **Only listed fields come back.** The API may return an e-mail or an internal note; `shape()` keeps
  four fields, caps their length and accepts only an `https` tracking link. Text from an external
  system is data, and what you do not return cannot be injected.
- **Failures are answers.** A missing key, a 404, a 5xx and a dead API each return an `{ error }` the
  agent can turn into "I could not find that order".

## What it does not do

- It does not page, retry or cache.
- It assumes the API answers JSON with `status`, `carrier`, `estimated_delivery` and `tracking_url`.
  Map your own fields in `shape()`.
- It does not check that the customer owns the order. If order numbers are guessable, your API must
  require something only the customer knows (an e-mail or a phone), and the tool must ask for it.

## Run the test

```bash
node --test examples/plugins/order_status/test.mjs
```

To use it, see [../README.md](../README.md#use-one). To enable it for a client, add the tool to an
agent and turn the plugin on:

```yaml
spec:
  agents:
    - slug: support
      name: Support
      description: Orders and delivery.
      instructions: For "where is my order", ask for the order number and call order_status_lookup.
      tier: small
      tools: [knowledge_search, order_status_lookup]
  plugins:
    order_status: { enabled: true }
```

The key is typed in Studio → Plugins: it is a `secret` and never goes into a blueprint.
