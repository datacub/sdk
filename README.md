<p align="center">
  <a href="https://datacub.to">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/datacub/sdk/main/.github/assets/wordmark-dark.svg">
      <img alt="datacub" src="https://raw.githubusercontent.com/datacub/sdk/main/.github/assets/wordmark.svg" height="48">
    </picture>
  </a>
</p>

<p align="center">Product analytics for Saudi businesses. TypeScript SDKs for websites, React Native apps and servers.</p>

| Package | For | npm |
|---|---|---|
| [`@datacub/web`](./packages/web) | Websites and web apps, any framework | [![npm](https://img.shields.io/npm/v/@datacub/web)](https://www.npmjs.com/package/@datacub/web) |
| [`@datacub/react-native`](./packages/react-native) | React Native and Expo (beta) | [![npm](https://img.shields.io/npm/v/@datacub/react-native)](https://www.npmjs.com/package/@datacub/react-native) |
| [`@datacub/server`](./packages/server) | Node.js, Bun, Deno and Cloudflare Workers: events and feature flags | [![npm](https://img.shields.io/npm/v/@datacub/server)](https://www.npmjs.com/package/@datacub/server) |

Each package has its own version and changelog. Other languages have their own repos: Flutter is [datacub/flutter](https://github.com/datacub/flutter).

## Install with AI

Paste this into Claude Code, Cursor, Codex or any coding agent:

```text
Add datacub analytics to this project. Follow https://docs.datacub.to/skill/datacub/SKILL.md
My datacub project ID: YOUR_PROJECT_ID
```

The agent picks the right SDK, installs it, adds your key events and checks they arrive. To keep the skill installed: `npx skills add datacub/sdk`.

## Install by hand

Web:

```sh
npm install @datacub/web
```

```ts
import datacub from '@datacub/web'

datacub.init('YOUR_PROJECT_ID')
datacub.track('signup_completed', { plan: 'pro' })
```

React Native and Expo:

```sh
npx expo install @datacub/react-native @react-native-async-storage/async-storage expo-application
```

```ts
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Application from 'expo-application'
import datacub from '@datacub/react-native'

datacub.init('YOUR_PROJECT_ID', { storage: AsyncStorage, app: Application })
datacub.screen('Home')
```

Servers:

```sh
npm install @datacub/server
```

```ts
import { Datacub } from '@datacub/server'

const datacub = new Datacub({ secretKey: process.env.DATACUB_SECRET_KEY })
datacub.capture({ distinctId: user.id, event: 'subscription_created', properties: { plan: 'pro' } })
if (await datacub.isFeatureEnabled('new_checkout', user.id)) { /* … */ }
await datacub.shutdown()
```

Your project ID is in datacub under **Settings → Connect and AI**. Server keys are on the same tab, under **Server keys**.

## Docs

[docs.datacub.to](https://docs.datacub.to)

[MIT](./LICENSE)
