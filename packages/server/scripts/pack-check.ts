// Builds, then lists what `npm pack` would publish and fails on anything unexpected or missing.
import { $ } from 'bun'

const dir = `${import.meta.dir}/..`
await $`bun ${dir}/scripts/build.ts`.cwd(dir).quiet()
const out = await $`npm pack --dry-run --json --ignore-scripts`.cwd(dir).quiet().json()
const pack = out[0] as { name: string; version: string; files: { path: string }[] }
const paths = pack.files.map((f) => f.path).sort()
const required = ['package.json', 'README.md', 'LICENSE', 'dist/index.mjs', 'dist/index.d.ts']
const allowed = [...required, 'CHANGELOG.md', 'dist/bucket.d.ts', 'dist/mcp.d.ts']
const unexpected = paths.filter((p) => !allowed.includes(p))
const missing = required.filter((p) => !paths.includes(p))
process.stdout.write(`${pack.name}@${pack.version}: ${paths.join(', ')}\n`)
if (unexpected.length || missing.length) {
  process.stderr.write(
    `unexpected: ${unexpected.join(', ') || 'none'}\nmissing: ${missing.join(', ') || 'none'}\n`,
  )
  process.exit(1)
}
