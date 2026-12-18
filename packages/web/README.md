# @datacub/web

datacub product analytics for websites. Page views, route changes, clicks, forms and errors are tracked automatically.

Stable: semver from 1.0, so minor and patch releases never break your code.

```sh
npm install @datacub/web
```

```ts
import datacub from '@datacub/web'

datacub.init('YOUR_PROJECT_ID')

datacub.track('signup_completed', { plan: 'pro' }) // a custom event
datacub.identify(user.id, { email, name }) // after login
datacub.reset() // at logout

// only when the project asks for consent first: init(key, { requireConsent: true })
datacub.consent.grant()
datacub.consent.revoke()
```

## Feature flags and experiments

```ts
import { flag, flagValue, flagPayload, setFlagProperties, experiment } from '@datacub/web/flags'

await flag('new_checkout') // true when on, with any variant
await flagValue('theme') // false, true, or the variant key: 'dark'
await flagPayload('theme') // the flag's JSON value, or its variant's; null when off or none
setFlagProperties({ person: { plan: 'pro' }, groups: { company: { seats: 12 } } }) // for rules
await experiment('pricing') // the variant key; records one exposure per page
```

With the script tag, add `<script src="https://in.datacub.to/v1/flags.js"></script>` after the snippet and call `datacub.flag(…)` and the rest. Nothing throws: when the answer is unknown (offline, before consent, on the server) a flag is off and an experiment shows `'A'`, or the control when the rules leave the person out (no exposure then). Flags and payloads are readable with the public key: never use them for access control or secrets.

`experiment()` returns the variant key as a string (`'A'` or `'B'` for an A/B test, any key for more variants). Properties passed to `setFlagProperties` stay in the page and are cleared at `reset()` or when another user logs in: set them again after login.

Flags assign by the user id once `identify()` ran, else by the anon id, the same id [`@datacub/server`](https://www.npmjs.com/package/@datacub/server) uses, so the browser and your backend give the same answer. Flags created before December 2026 assign by the anon id only.

**Server-rendered pages, no flicker.** Pass what `@datacub/server`'s `getBootstrap(user.id)` returned, and identify the same user at once:

```ts
datacub.init('YOUR_PROJECT_ID', { bootstrap: window.__DATACUB__ })
datacub.identify(user.id)
```

While the visitor's id is the bootstrap's `distinctId` (or before tracking starts, with consent pending), flags and experiments answer from it at once with no request, so the first render matches the server's. An experiment the bootstrap leaves out is decided in the page, and so is an older flag when the server had no `anonId`.

**Your backend and this visitor.** `datacub.getAnonId()` is the browser's anon id, or null before tracking starts (consent) and after a revoke. Send it to your backend as `anonId` to link server events and older flags to this visitor.

No form values, passwords, card numbers or IDs are collected. First-party cookies, no fingerprinting.

Install with an AI agent, options, cookies, proxy and CSP: [docs.datacub.to](https://docs.datacub.to/sdk/web). Source: [datacub/sdk](https://github.com/datacub/sdk).
