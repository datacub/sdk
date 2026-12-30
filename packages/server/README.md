# @datacub/server

datacub for servers: events, feature flags and experiments from Node.js 20+, Bun, Deno and Cloudflare Workers. No dependencies; it uses only `fetch`, `crypto`, `setTimeout` and `TextEncoder`.

```sh
npm install @datacub/server
```

Create a server key in datacub under **Settings → Connect and AI → Server keys**. It starts with `sk_live_`. Keep it on the server, in an environment variable.

```ts
import { Datacub } from '@datacub/server'

const datacub = new Datacub({ secretKey: process.env.DATACUB_SECRET_KEY })
```

No method throws. Bad input, a dropped batch or a failed flags request goes to `onError` (default: `console.error`).

## Events

```ts
datacub.capture({
  distinctId: user.id, // your user id, sent as user_id
  event: 'subscription_created',
  properties: { plan: 'pro' },
  idempotencyKey: subscription.id, // optional: a retried call is stored once
})
```

`capture` returns at once. Events are sent in batches of up to 100: when `flushAt` (20) wait, or after `flushIntervalMs` (1 s). Network errors, 429 and 5xx are retried up to 3 times with the same event uuids, so nothing is stored twice; `Retry-After` is honoured. A refused key (401, 403) stops sending and is reported once.

Also: `anonId` (the browser's anon id, to join the event to that visitor), `timestamp` (up to 7 days back), `uuid`, and `consentBasis` (`consent`, `consent_elsewhere`, `contract` or `legitimate_interest`; needed when the project asks for consent).

When the project asks for consent, set the basis once for every event this client sends, exposures included: `new Datacub({ secretKey, consentBasis: 'legitimate_interest' })`. A `consentBasis` in `capture` overrides it.

Before the process exits, send what waits:

```ts
await datacub.shutdown()
```

## Feature flags

Flags are evaluated on your server, from definitions fetched with the key and refreshed every `flagsRefreshMs` (30 s). If datacub cannot be reached, the last good definitions are used; before any arrive, every flag is off.

```ts
if (await datacub.isFeatureEnabled('new_checkout', user.id)) {
  // …
}
await datacub.getFeatureFlag('pricing_page', user.id) // false, true or a variant key
await datacub.getFeatureFlagPayload('pricing_page', user.id) // its JSON payload, or null
await datacub.getAllFlags(user.id) // { new_checkout: true, pricing_page: 'yearly' }: the flags that are on
```

Targeting rules read the properties you pass; datacub does not look up stored ones:

```ts
await datacub.isFeatureEnabled('new_checkout', user.id, {
  personProperties: { plan: 'pro' },
  groupProperties: { company: { seats: 12 } },
})
```

Flags created before December 2026 assign by the browser's anon id: pass `anonId` for those, or they are off. Flags are not access control: payloads can be read with the public key too, so never put secrets in them.

## Experiments

```ts
const variant = await datacub.getExperiment('checkout', user.id) // 'A', 'B', …
```

The first call for an experiment and user in a process records one `$experiment_exposure`. Pass `{ sendExposure: false }` to decide without recording, and `datacub.captureExposure('checkout', user.id)` to record when the user really sees it. People the rules leave out get the control (the first variant) and are not counted. An unknown experiment gives `'A'`.

## Server-rendered pages: no flicker

Decide on the server, then hand the answers to the web SDK so the page renders the right version at once:

```ts
const bootstrap = await datacub.getBootstrap(user.id, {
  // the cookie datacub_id_<project ID>, or what the browser's datacub.getAnonId() sent you
  anonId: req.cookies.datacub_id_YOUR_PROJECT_ID,
  personProperties: { plan: 'pro' },
})
// { distinctId, flags, payloads, experiments }
```

Pass `anonId` so flags and experiments created before December 2026 (they assign by the anon id) are in the bootstrap too; without it the browser decides them itself.

Put it in the page (`<` escaped, so no value can close the script tag):

```ts
const html = `<script>window.__DATACUB__ = ${JSON.stringify(bootstrap).replace(/</g, '\\u003c')}</script>`
```

and in the browser:

```ts
import datacub from '@datacub/web'

datacub.init('YOUR_PROJECT_ID', { bootstrap: window.__DATACUB__ })
datacub.identify(user.id) // the bootstrap is used while the visitor is its distinctId
```

`getBootstrap` records no exposure; the browser does when the experiment is shown. It lists only the experiments the user is in: one the rules leave them out of is missing, and the browser shows the control with no exposure.

## Cloudflare Workers

One client per isolate, so flag definitions are reused across requests. Send before the request ends, without making the response wait:

```ts
import { Datacub } from '@datacub/server'

let datacub

export default {
  async fetch(request, env, ctx) {
    datacub ??= new Datacub({ secretKey: env.DATACUB_SECRET_KEY })
    datacub.capture({ distinctId: 'u_123', event: 'checkout_started' })
    const response = new Response('ok')
    ctx.waitUntil(datacub.flush())
    return response
  },
}
```

## MCP servers

See how AI agents use your MCP server (built with `@modelcontextprotocol/sdk`): which tools they call, which fail, how long they take, which client (Claude Code, Cursor, ...) and model, and what they were trying to do.

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Datacub, instrumentMcp } from '@datacub/server'

const datacub = new Datacub({ secretKey: process.env.DATACUB_SECRET_KEY })
const server = new McpServer({ name: 'shop', version: '1.0.0' })
instrumentMcp(server, datacub, { server: { name: 'shop', version: '1.0.0' }, reportMissing: true })
// register tools and connect as usual
```

Each tool call sends an `mcp_tool_call` event with `mcp_tool`, `mcp_ok`, `mcp_error`, `mcp_duration_ms`, `mcp_client`, `mcp_client_version`, `mcp_model`, `mcp_intent`, `mcp_server` and `mcp_server_version`. A failed call also sends `mcp_error_detail`: the error's first line, at most 11 words, with emails, ids and long numbers taken out (`errorMessages: false` turns it off). Tool arguments and results are never sent.

- `intent` (default true) adds an optional `context` argument to every tool, where the agent says in one sentence what it is doing; `model` (default true) adds an optional `model` argument. Both are taken out before your handler runs. The agent reports them itself, so they are unverified.
- `reportMissing` (default false) adds a `get_more_tools` tool. The agent calls it when no tool does what it needs, and each call is an `mcp_missing_tool` event with the request as `mcp_intent`: what to build next.
- `distinctId: (extra) => extra.authInfo?.clientId` joins calls to your user. By default each MCP session is one pseudonymous visitor. On a stateless server (a new server per request, no session id) one user's calls less than 30 minutes apart count as one session.

`instrumentMcp` returns false, tracking nothing, when `server` is not an MCP SDK server.

## Options

| Option | Default | |
|---|---|---|
| `secretKey` | required | `sk_live_…` |
| `host` | `https://in.datacub.to` | |
| `flushAt` | `20` | events that trigger a send, 1 to 100 |
| `flushIntervalMs` | `1000` | longest an event waits |
| `flagsRefreshMs` | `30000` | how old flag definitions may get |
| `consentBasis` | none | the default for every event, exposures included |
| `fetch` | global `fetch` | your own, for tests or a proxy |
| `onError` | `console.error` | every problem, as an `Error` |

Docs: [docs.datacub.to](https://docs.datacub.to). Source: [datacub/sdk](https://github.com/datacub/sdk).
