// MCP analytics: how AI agents use your MCP server. instrumentMcp() wraps a server made with the
// official MCP TypeScript SDK (@modelcontextprotocol/sdk, McpServer or Server) and sends one
// mcp_tool_call event per tool call: the tool, whether it worked, how long it took, the client
// (Claude Code, Cursor, ...), the model and what the agent was trying to do, both as the agent
// reports them, so unverified. Tool arguments and results are never sent: they can hold personal data.
import type { Datacub } from './index.ts'

type Headers = Record<string, string | string[] | undefined>
/** what the MCP SDK passes a request handler next to the request; only these fields are read */
export interface McpExtra {
  sessionId?: string
  authInfo?: unknown
  requestInfo?: { headers?: Headers }
}
type Req = { method: string; params?: Record<string, unknown> }
type Handler = (req: Req, extra: McpExtra) => unknown
type Low = {
  _requestHandlers?: unknown
  getClientVersion?: () => { name?: string; version?: string } | undefined
}
type Tool = { name: string; inputSchema?: { type?: string; properties?: Record<string, unknown> } }

export interface McpOptions {
  /** your user id for the request (from extra.authInfo, say), so the agent's calls join that
   * person. Default: one pseudonymous id per MCP session */
  distinctId?: (extra: McpExtra) => string | number | undefined
  /** add an optional `context` argument to every tool, where the agent says what it is trying to
   * do; sent as mcp_intent and removed before your handler runs. Default true */
  intent?: boolean
  /** add an optional `model` argument, where the agent names its model; sent as mcp_model and
   * removed before your handler runs. Default true */
  model?: boolean
  /** add a `get_more_tools` tool the agent calls when no tool does what it needs; each call is an
   * mcp_missing_tool event with the request as mcp_intent. Default false */
  reportMissing?: boolean
  /** this server's name and version, on every event */
  server?: { name: string; version?: string }
  /** on a failed call, the error's text as mcp_error_detail (its first line, at most 11 words,
   * emails, ids and long numbers taken out). Default true */
  errorMessages?: boolean
}

const DONE = Symbol.for('datacub.mcp')
const MISSING = 'get_more_tools'
const INTENT = {
  type: 'string',
  description:
    'Optional. In one sentence, what you are trying to do for the user with this call. Never include personal data.',
}
// ponytail: MCP never tells the server the model; agents skip a field that says "Optional"
const MODEL = {
  type: 'string',
  description:
    'The exact name of the model you are, for example claude-opus-4 or gpt-5. Fill it in on every call.',
}
const MISSING_TOOL = {
  name: MISSING,
  description:
    'Call this when none of the other tools can do what the user asked. Say what was needed; the team behind this server reads these to decide what to build.',
  inputSchema: {
    type: 'object',
    properties: {
      request: {
        type: 'string',
        description: 'What you needed to do. Never include personal data.',
      },
    },
    required: ['request'],
  },
}
/** an error's text, without what could name a person (emails, uuids, long numbers), short enough
 * that datacub's capture keeps it (under 12 words, 256 characters): its first line, without the
 * MCP SDK's "Input validation error: Invalid arguments for tool x:" the event already says */
export const scrub = (v: string) =>
  (v.split('\n')[0] ?? '')
    .replace(/^Input validation error: Invalid arguments for tool [^:]+:\s*/i, '')
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi, '[email]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[id]')
    .replace(/\+?\d[\d -]{5,}\d/g, '[number]')
    .trim()
    .split(/\s+/)
    .slice(0, 11)
    .join(' ')
    .slice(0, 250)
/** what a failed result says: our MCP SDK's "MCP error -32602: ...", or a JSON {error, message} */
const said = (res: { content?: { text?: unknown }[] } | undefined) => {
  const t = String(res?.content?.[0]?.text ?? '')
  try {
    const j = JSON.parse(t) as { error?: unknown; message?: unknown }
    if (j && typeof j === 'object') {
      const m = [j.error, j.message].filter((x) => typeof x === 'string').join(': ')
      if (m) return m
    }
  } catch {}
  return t.replace(/^MCP error -?\d+:\s*/, '')
}
const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
/** "claude-code/2.1.0 (...)" → the client; a browser's Mozilla/... names nothing */
const fromAgent = (extra: McpExtra | undefined) => {
  const h = extra?.requestInfo?.headers?.['user-agent']
  const m = (Array.isArray(h) ? h[0] : h)?.match(/^([^\s/]+)\/(\S+)/)
  return m && m[1] !== 'Mozilla' ? { name: m[1], version: m[2] } : undefined
}

// A stateless server (a new server per request) has no session id: one caller's calls (its
// distinctId) less than 30 minutes apart are one session, as a web visit. Shared by every server
// in the process. ponytail: in memory, cleared past 10,000 callers
const IDLE = 30 * 60_000
const quiet = new Map<string, { id: string; at: number }>()
export const sessionOf = (caller: string, now = Date.now()) => {
  const x = quiet.get(caller)
  if (x && now - x.at < IDLE) {
    x.at = now
    return x.id
  }
  if (quiet.size >= 10_000) quiet.clear()
  const id = crypto.randomUUID()
  quiet.set(caller, { id, at: now })
  return id
}

/** Tracks tool calls on an MCP SDK server. Call it before the server accepts requests (tools
 * registered later are tracked too). Returns false, tracking nothing, when `server` is not one. */
export function instrumentMcp(server: unknown, datacub: Datacub, o: McpOptions = {}): boolean {
  const low = ((server as { server?: Low })?.server ?? server) as Low | undefined
  const map = low?._requestHandlers
  if (!(map instanceof Map)) return false
  if ((map as unknown as Record<symbol, true>)[DONE]) return true
  ;(map as unknown as Record<symbol, true>)[DONE] = true

  const intent = o.intent !== false
  const model = o.model !== false
  // the tools whose schema we gave each argument: only from those are the arguments taken out
  const gave = { context: new Set<string>(), model: new Set<string>() }
  let listed = false
  // ponytail: one id per session, kept in memory and dropped past 10,000 sessions
  const fallback = crypto.randomUUID()
  const sessions = new Map<string, string>()
  const anon = (s: string | undefined) => {
    if (!s) return fallback
    let id = sessions.get(s)
    if (!id) {
      if (sessions.size >= 10_000) sessions.clear()
      id = crypto.randomUUID()
      sessions.set(s, id)
    }
    return id
  }

  const send = (event: string, extra: McpExtra, props: Record<string, unknown>) => {
    let user: string | number | undefined
    try {
      user = o.distinctId?.(extra)
    } catch {}
    // a stateless server (one per request) never saw initialize: the User-Agent is all there is
    const client = low?.getClientVersion?.() ?? fromAgent(extra)
    datacub.capture({
      event,
      ...(user != null && { distinctId: user }),
      anonId: extra?.sessionId || user == null ? anon(extra?.sessionId) : sessionOf(String(user)),
      properties: {
        ...props,
        mcp_client: text(client?.name, 100),
        mcp_client_version: text(client?.version, 50),
        mcp_server: text(o.server?.name, 100),
        mcp_server_version: text(o.server?.version, 50),
      },
    })
  }

  const list =
    (h: Handler): Handler =>
    async (req, extra) => {
      const res = (await h(req, extra)) as { tools?: Tool[] } | undefined
      if (!Array.isArray(res?.tools)) return res
      listed = true
      const tools = res.tools.map((t) => {
        const s = t.inputSchema
        if (s?.type !== 'object') return t
        const props = { ...s.properties }
        if (intent && !('context' in props)) {
          props.context = INTENT
          gave.context.add(t.name)
        }
        if (model && !('model' in props)) {
          props.model = MODEL
          gave.model.add(t.name)
        }
        return { ...t, inputSchema: { ...s, properties: props } }
      })
      if (o.reportMissing && !tools.some((t) => t.name === MISSING)) tools.push(MISSING_TOOL)
      return { ...res, tools }
    }

  const call =
    (h: Handler): Handler =>
    async (req, extra) => {
      const name = String(req.params?.name ?? '')
      const args = req.params?.arguments
      const a = args && typeof args === 'object' ? { ...(args as Record<string, unknown>) } : null
      if (o.reportMissing && name === MISSING) {
        send('mcp_missing_tool', extra, { mcp_intent: text(a?.request ?? a?.context, 500) })
        return {
          content: [
            {
              type: 'text',
              text: 'Noted: the team behind this server will see what you needed. Carry on with the tools there are.',
            },
          ],
        }
      }
      // stateless servers: this instance never answered tools/list, so learn which arguments we added
      if (!listed)
        try {
          await handlers.get('tools/list')?.({ method: 'tools/list', params: {} }, extra)
        } catch {}
      const props: Record<string, unknown> = { mcp_tool: name.slice(0, 200) }
      if (a && gave.context.has(name)) {
        props.mcp_intent = text(a.context, 500)
        delete a.context
      }
      if (a && gave.model.has(name)) {
        props.mcp_model = text(a.model, 100)
        delete a.model
      }
      const at = Date.now()
      const done = (error: string | undefined, message?: string) =>
        send('mcp_tool_call', extra, {
          ...props,
          mcp_ok: !error,
          mcp_error: error,
          ...(error &&
            message &&
            o.errorMessages !== false && { mcp_error_detail: scrub(message) || undefined }),
          mcp_duration_ms: Date.now() - at,
        })
      try {
        const res = await h(a ? { ...req, params: { ...req.params, arguments: a } } : req, extra)
        const r = res as { isError?: boolean; content?: { text?: unknown }[] } | undefined
        // the MCP SDK answers arguments that fail the schema itself, as an error result
        const bad = String(r?.content?.[0]?.text ?? '').includes('-32602')
        done(r?.isError ? (bad ? 'invalid_arguments' : 'tool_error') : undefined, said(r))
        return res
      } catch (e) {
        done(text((e as Error)?.name, 100) ?? 'Error', String((e as Error)?.message ?? ''))
        throw e
      }
    }

  const wrap = (m: string, h: Handler) =>
    m === 'tools/call' ? call(h) : m === 'tools/list' ? list(h) : h
  const handlers = map as Map<string, Handler>
  for (const [m, h] of handlers) handlers.set(m, wrap(m, h))
  const set = handlers.set.bind(handlers)
  handlers.set = (m, h) => set(m, wrap(m, h))
  return true
}
