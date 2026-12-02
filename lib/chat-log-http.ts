import { bearerMatches, configuredLogToken } from './chat-log-auth';
import { logWorkout, todaysWorkout, undoEntry, type ChatRepository } from './chat-log-service';
import { dispatchMcp, mcpProtocol, type McpToolHost } from './chat-mcp';

export type ChatHttpDeps = {
  token: string | undefined;
  timeZone: string;
  username: string | undefined;
  repository: ChatRepository;
  now: () => Date;
  ids: () => string;
};

const entryPath =
  /^\/api\/log\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isChatRoute(
  method: string,
  pathname: string,
  authorization: string | undefined,
): boolean {
  if (pathname === '/api/mcp') return true;
  if (pathname === '/api/log/today' && method === 'GET') return true;
  if (method === 'DELETE' && entryPath.test(pathname)) return true;
  return (
    pathname === '/api/log' &&
    method === 'POST' &&
    (authorization ?? '').startsWith('Bearer ')
  );
}

export async function handleChatHttp(request: Request, deps: ChatHttpDeps): Promise<Response> {
  const token = configuredLogToken(deps.token);
  if (!token.ok) return json({ error: token.error }, 503);
  const authorization = request.headers.get('authorization') ?? undefined;
  if (!bearerMatches(authorization, token.token)) {
    return json({ error: 'Unauthorized' }, 401);
  }
  const url = new URL(request.url);
  if (url.pathname === '/api/mcp') return handleMcp(request, deps);
  if (url.pathname === '/api/log/today' && request.method === 'GET') {
    const result = await todaysWorkout(deps.repository, {
      username: deps.username,
      now: deps.now(),
      timeZone: deps.timeZone,
    });
    return json(result.body, result.status);
  }
  const entry = url.pathname.match(entryPath);
  if (request.method === 'DELETE' && entry) {
    const result = await undoEntry(deps.repository, {
      username: deps.username,
      entryId: entry[1],
      now: deps.now(),
    });
    return json(result.body, result.status);
  }
  if (url.pathname === '/api/log' && request.method === 'POST') {
    const parsed = await readJson(request);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
    const body = parsed.body;
    if (!body || typeof body.text !== 'string') {
      return json({ error: 'Body must be JSON with a text string.' }, 400);
    }
    if (body.date !== undefined && typeof body.date !== 'string') {
      return json({ error: 'date must be a string.' }, 400);
    }
    if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
      return json({ error: 'dryRun must be a boolean.' }, 400);
    }
    if (body.clientId !== undefined && typeof body.clientId !== 'string') {
      return json({ error: 'clientId must be a string.' }, 400);
    }
    const result = await logWorkout(deps.repository, {
      username: deps.username,
      text: body.text,
      date: body.date,
      dryRun: body.dryRun === true,
      clientId: body.clientId,
      now: deps.now(),
      timeZone: deps.timeZone,
      ids: deps.ids,
    });
    return json(result.body, result.status);
  }
  return json({ error: 'Not found' }, 404);
}

async function handleMcp(request: Request, deps: ChatHttpDeps): Promise<Response> {
  if (request.method === 'GET') {
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  }
  if (request.method === 'DELETE') return new Response(null, { status: 200 });
  if (request.method !== 'POST') {
    return json({ error: 'Not found' }, 404);
  }
  const accept = request.headers.get('accept');
  if (
    accept &&
    !accept.includes('application/json') &&
    !accept.includes('text/event-stream') &&
    !accept.includes('*/*')
  ) {
    return json({ error: 'Accept must include application/json or text/event-stream.' }, 406);
  }
  const parsed = await readJson(request);
  if (!parsed.ok) {
    return jsonRpc(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      400,
      '2025-03-26',
    );
  }
  const host = toolHost(deps);
  const result = await dispatchMcp(parsed.body, host);
  if (result.status === 202 || result.body === null) {
    return new Response(null, { status: 202 });
  }
  return jsonRpc(result.body, result.status, mcpProtocol(parsed.body));
}

function toolHost(deps: ChatHttpDeps): McpToolHost {
  return {
    logWorkout: (args) => {
      if (typeof args.text !== 'string') {
        return Promise.resolve({ status: 400, body: { error: 'text is required.' } });
      }
      if (args.date !== undefined && typeof args.date !== 'string') {
        return Promise.resolve({ status: 400, body: { error: 'date must be a string.' } });
      }
      if (args.clientId !== undefined && typeof args.clientId !== 'string') {
        return Promise.resolve({ status: 400, body: { error: 'clientId must be a string.' } });
      }
      return logWorkout(deps.repository, {
        username: deps.username,
        text: args.text,
        date: args.date,
        dryRun: args.dryRun === true,
        clientId: args.clientId,
        now: deps.now(),
        timeZone: deps.timeZone,
        ids: deps.ids,
      });
    },
    todaysWorkout: () =>
      todaysWorkout(deps.repository, {
        username: deps.username,
        now: deps.now(),
        timeZone: deps.timeZone,
      }),
    undoEntry: (args) =>
      undoEntry(deps.repository, {
        username: deps.username,
        entryId: typeof args.entryId === 'string' ? args.entryId : '',
        now: deps.now(),
      }),
  };
}

type NodeRequest = {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array | string>;
};

type NodeResponse = {
  writeHead(status: number, headers: Record<string, string>): void;
  end(body?: string | Uint8Array): void;
};

export async function handleChatNode(
  req: NodeRequest,
  res: NodeResponse,
  deps: ChatHttpDeps,
): Promise<void> {
  const chunks: Buffer[] = [];
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    let length = 0;
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      length += buf.length;
      if (length > 32_000) {
        res.writeHead(413, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'Change too large' }));
        return;
      }
      chunks.push(buf);
    }
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (key === 'content-length' || key === 'transfer-encoding' || key === 'host') continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  const url = new URL(req.url ?? '/', 'http://local');
  const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined;
  const request = new Request(url, {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
  });
  const response = await handleChatHttp(request, deps);
  const bytes = Buffer.from(await response.arrayBuffer());
  const out: Record<string, string> = {
    'Cache-Control': 'no-store',
  };
  const type = response.headers.get('content-type');
  if (type) out['Content-Type'] = type;
  const protocol = response.headers.get('mcp-protocol-version');
  if (protocol) out['MCP-Protocol-Version'] = protocol;
  const allow = response.headers.get('allow');
  if (allow) out.Allow = allow;
  res.writeHead(response.status, out);
  res.end(bytes);
}

async function readJson(
  request: Request,
): Promise<
  | { ok: true; body: Record<string, unknown> | null }
  | { ok: false; status: number; error: string }
> {
  const raw = await request.text();
  if (!raw.trim()) return { ok: false, status: 400, error: 'Invalid request' };
  try {
    const body = JSON.parse(raw) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, status: 400, error: 'Invalid request' };
    }
    return { ok: true, body: body as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: 'Invalid request' };
  }
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function jsonRpc(body: unknown, status: number, protocol: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'MCP-Protocol-Version': protocol,
    },
  });
}
