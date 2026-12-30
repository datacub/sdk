import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { Datacub, instrumentMcp } from './index.ts'

const KEY = `sk_live_${'A1b2C3d4E5'.repeat(4)}`

async function setup(o: Parameters<typeof instrumentMcp>[2] = {}) {
  const sent: Record<string, unknown>[] = []
  const dc = new Datacub({
    secretKey: KEY,
    flushAt: 100,
    fetch: async (_u, init) => {
      sent.push(...JSON.parse(String(init.body)).events)
      return new Response('{}', { status: 200 })
    },
  })
  const server = new McpServer({ name: 'shop', version: '1.0.0' })
  expect(instrumentMcp(server, dc, { server: { name: 'shop', version: '1.0.0' }, ...o })).toBe(true)
  let seen: unknown
  // registered after instrumentMcp on purpose: later tools are tracked too
  // typed loosely: the MCP SDK's zod generics are too deep for tsc here
  const register = server.registerTool.bind(server) as (...a: unknown[]) => void
  register('book', { inputSchema: { table: z.number() } }, async (args: unknown) => {
    seen = args
    return { content: [{ type: 'text', text: 'booked' }] }
  })
  register('fail', {}, async () => {
    throw new TypeError('down')
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'claude-code', version: '2.1.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  return { dc, client, sent, seen: () => seen }
}

test('a tool call: tool, outcome, client, intent and model; the extra arguments never reach it', async () => {
  const { dc, client, sent, seen } = await setup()
  const { tools } = await client.listTools()
  const book = tools.find((t) => t.name === 'book')
  expect(Object.keys(book?.inputSchema.properties ?? {}).sort()).toEqual([
    'context',
    'model',
    'table',
  ])
  const res = await client.callTool({
    name: 'book',
    arguments: { table: 4, context: 'book a table for 8pm', model: 'claude-opus-5-5' },
  })
  expect(res.isError).toBeFalsy()
  expect(seen()).toEqual({ table: 4 })
  await client.callTool({ name: 'fail', arguments: {} })
  await client.callTool({ name: 'book', arguments: { table: 'four' } })
  await dc.flush()
  const [ok, bad, wrong] = sent
  expect(ok?.event).toBe('mcp_tool_call')
  expect(ok?.anon_id).toMatch(/^[0-9a-f-]{36}$/)
  expect(ok?.properties).toMatchObject({
    mcp_tool: 'book',
    mcp_ok: true,
    mcp_intent: 'book a table for 8pm',
    mcp_model: 'claude-opus-5-5',
    mcp_client: 'claude-code',
    mcp_client_version: '2.1.0',
    mcp_server: 'shop',
  })
  expect(typeof (ok?.properties as Record<string, unknown> | undefined)?.mcp_duration_ms).toBe(
    'number',
  )
  // McpServer turns a thrown error into an error result
  expect(bad?.properties).toMatchObject({
    mcp_tool: 'fail',
    mcp_ok: false,
    mcp_error: 'tool_error',
  })
  expect(typeof (bad?.properties as Record<string, unknown> | undefined)?.mcp_error_detail).toBe(
    'string',
  )
  // arguments that fail the tool's schema never reach it
  expect(wrong?.properties).toMatchObject({ mcp_tool: 'book', mcp_error: 'invalid_arguments' })
  expect(
    String((wrong?.properties as Record<string, unknown> | undefined)?.mcp_error_detail),
  ).toContain('table')
  expect(JSON.stringify(sent)).not.toContain('"table"')
})

test('stateless (a new server per request): intent, model and the client from the User-Agent', async () => {
  const { WebStandardStreamableHTTPServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
  )
  const sent: Record<string, unknown>[] = []
  const dc = new Datacub({
    secretKey: KEY,
    flushAt: 100,
    fetch: async (_u, init) => {
      sent.push(...JSON.parse(String(init.body)).events)
      return new Response('{}', { status: 200 })
    },
  })
  let seen: unknown
  const server = new McpServer({ name: 'shop', version: '1.0.0' })
  instrumentMcp(server, dc)
  const register = server.registerTool.bind(server) as (...a: unknown[]) => void
  register('book', { inputSchema: { table: z.number() } }, async (args: unknown) => {
    seen = args
    return { content: [{ type: 'text', text: 'booked' }] }
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  await server.connect(transport)
  const res = await transport.handleRequest(
    new Request('http://x/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        'user-agent': 'claude-code/2.1.0 (cli)',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'book', arguments: { table: 4, context: 'book at 8pm', model: 'opus' } },
      }),
    }),
  )
  expect(res.status).toBe(200)
  expect(seen).toEqual({ table: 4 })
  await dc.flush()
  expect(sent[0]?.properties).toMatchObject({
    mcp_tool: 'book',
    mcp_intent: 'book at 8pm',
    mcp_model: 'opus',
    mcp_client: 'claude-code',
    mcp_client_version: '2.1.0',
  })
})

test('reportMissing: get_more_tools is listed and its calls are mcp_missing_tool', async () => {
  const { dc, client, sent } = await setup({ reportMissing: true, intent: false, model: false })
  const { tools } = await client.listTools()
  expect(tools.map((t) => t.name)).toContain('get_more_tools')
  expect(Object.keys(tools.find((t) => t.name === 'book')?.inputSchema.properties ?? {})).toEqual([
    'table',
  ])
  const res = await client.callTool({
    name: 'get_more_tools',
    arguments: { request: 'cancel a booking' },
  })
  expect(res.isError).toBeFalsy()
  await dc.flush()
  expect(sent[0]).toMatchObject({
    event: 'mcp_missing_tool',
    properties: { mcp_intent: 'cancel a booking', mcp_client: 'claude-code' },
  })
})

test('not an MCP server: false, nothing tracked', () => {
  const dc = new Datacub({ secretKey: KEY, fetch: async () => new Response('{}') })
  expect(instrumentMcp({}, dc)).toBe(false)
  expect(instrumentMcp(null, dc)).toBe(false)
})

test('error text loses emails, ids and long numbers', async () => {
  const { scrub } = await import('./mcp.ts')
  expect(
    scrub('no user sara@shop.sa (0551234567) order 3f2a1b4c-1111-2222-3333-444455556666 #42'),
  ).toBe('no user [email] ([number]) order [id] #42')
  expect(
    scrub(
      'Input validation error: Invalid arguments for tool book: Invalid input: expected number, received string at table\nUnrecognized key: "x"',
    ),
  ).toBe('Invalid input: expected number, received string at table')
  expect(
    scrub('one two three four five six seven eight nine ten eleven twelve').split(' '),
  ).toHaveLength(11)
})

test('stateless calls of one caller within 30 minutes are one session', async () => {
  const { sessionOf } = await import('./mcp.ts')
  const t = 1_000_000
  const a = sessionOf('u-1', t)
  expect(sessionOf('u-1', t + 29 * 60_000)).toBe(a)
  expect(sessionOf('u-2', t)).not.toBe(a)
  // 30 minutes quiet after the last call: a new session
  expect(sessionOf('u-1', t + 59 * 60_000 + 1)).not.toBe(a)
})
