// Builds dist/index.mjs (ESM, not minified: stack traces stay readable) and the .d.ts files, and
// fails if the bundle uses anything a Worker lacks: Node built-ins, Bun, process, require.
import { rm } from 'node:fs/promises'
import { $ } from 'bun'

const dir = `${import.meta.dir}/..`
await rm(`${dir}/dist`, { recursive: true, force: true })
const out = await Bun.build({
  entrypoints: [`${dir}/src/index.ts`],
  format: 'esm',
  target: 'browser',
  outdir: `${dir}/dist`,
  naming: 'index.mjs',
})
if (!out.success) throw new AggregateError(out.logs, 'build failed')
const code = await Bun.file(`${dir}/dist/index.mjs`).text()
const bad = code.match(/\bnode:|\bBun\.|\bprocess\.|\brequire\(|\bBuffer\b/)
if (bad) throw new Error(`dist/index.mjs uses ${bad[0]}, which Workers lack`)
await $`bunx tsc -p ${dir}/tsconfig.build.json`.quiet()
// tsc keeps the source's ./bucket.ts and ./mcp.ts in the declarations; the published names end .js
for (const f of ['index', 'mcp']) {
  const types = `${dir}/dist/${f}.d.ts`
  await Bun.write(types, (await Bun.file(types).text()).replace(/'\.\/(\w+)\.ts'/g, "'./$1.js'"))
}
process.stdout.write(`dist/index.mjs ${code.length} bytes, Workers-safe\n`)
