# Changelog

## [0.3.3](https://github.com/datacub/sdk/compare/server-v0.3.2...server-v0.3.3) (2026-12-30)


### Bug Fixes

* **server:** stateless calls of one user are one session (30 min idle) ([add24e7](https://github.com/datacub/sdk/commit/add24e72ba896f42e09f9fba54c5553f251cd7dd))

## [0.3.2](https://github.com/datacub/sdk/compare/server-v0.3.1...server-v0.3.2) (2026-12-28)


### Bug Fixes

* **server:** error detail short enough to survive capture ([7f37908](https://github.com/datacub/sdk/commit/7f37908482cc737a7b7297b3d73c35feef361652))

## [0.3.1](https://github.com/datacub/sdk/compare/server-v0.3.0...server-v0.3.1) (2026-12-28)


### Bug Fixes

* **server:** error text as mcp_error_detail, capture redacts *_message keys ([7d6c3e2](https://github.com/datacub/sdk/commit/7d6c3e214d218233ff3736b99584897866d923aa))

## [0.3.0](https://github.com/datacub/sdk/compare/server-v0.2.2...server-v0.3.0) (2026-12-28)


### Features

* **server:** send the error message on failed calls, scrubbed ([46ad4bf](https://github.com/datacub/sdk/commit/46ad4bf16fc2e8d209e5eb58888b9e402c060a51))

## [0.2.2](https://github.com/datacub/sdk/compare/server-v0.2.1...server-v0.2.2) (2026-12-28)


### Bug Fixes

* **server:** ask agents for model on every call, tell bad args apart ([f905682](https://github.com/datacub/sdk/commit/f905682c84ae3852a0bc115e6b5bf0b9a0da044c))

## [0.2.1](https://github.com/datacub/sdk/compare/server-v0.2.0...server-v0.2.1) (2026-12-28)


### Bug Fixes

* **server:** stateless mcp servers lost client, model and intent ([55476e9](https://github.com/datacub/sdk/commit/55476e9d88c9ebe63edee3235dfe9f404d932807))

## [0.2.0](https://github.com/datacub/sdk/compare/server-v0.1.0...server-v0.2.0) (2026-12-26)


### Features

* **server:** instrumentMcp, track how ai agents use your mcp server ([7e4df92](https://github.com/datacub/sdk/commit/7e4df920a620f1c143c479e96df278e9ca39db98))

## 0.1.0 (2026-12-17)


### Features

* first release: events, feature flags, experiments and bootstrap for Node.js, Bun, Deno and Cloudflare Workers ([05f34cc](https://github.com/datacub/sdk/commit/05f34ccae0247ffbffd48113bfb6af0c6f5a8b09))
