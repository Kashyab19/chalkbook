export type McpToolResult = { status: number; body: unknown };

export type McpToolHost = {
  logWorkout(args: Record<string, unknown>): Promise<McpToolResult>;
  todaysWorkout(): Promise<McpToolResult>;
  undoEntry(args: Record<string, unknown>): Promise<McpToolResult>;
};

const protocolVersions = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

const tools = [
  {
    name: 'log_workout',
    description:
      'Log a workout from plain text into the Chalkbook session for that day. Example: "bench 3x8 at 135". Returns needsClarification and writes nothing when the text is ambiguous.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Workout text, such as "bench 3x8 at 135 and 50 push-ups".',
        },
        date: {
          type: 'string',
          description: 'Calendar day YYYY-MM-DD. Defaults to today in America/Chicago.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview the parse without writing.',
        },
        clientId: {
          type: 'string',
          description: 'Optional idempotency key. The same key does not log twice.',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'todays_workout',
    description: 'List sets logged today.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'undo_entry',
    description: 'Remove one chat-logged entry by the entryId returned from log_workout.',
    inputSchema: {
      type: 'object',
      properties: {
        entryId: { type: 'string', description: 'UUID of the logged entry.' },
      },
      required: ['entryId'],
      additionalProperties: false,
    },
  },
];

const methods = new Set(['initialize', 'ping', 'tools/list', 'tools/call']);

export async function dispatchMcp(
  message: unknown,
  host: McpToolHost,
): Promise<{ status: number; body: unknown }> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { status: 400, body: rpcError(null, -32600, 'Invalid Request') };
  }
  const record = message as Record<string, unknown>;
  if (record.jsonrpc !== '2.0' || typeof record.method !== 'string') {
    return { status: 400, body: rpcError(rpcId(record.id), -32600, 'Invalid Request') };
  }
  if (record.id === undefined) return { status: 202, body: null };
  const id = rpcId(record.id);
  if (id === null && record.id !== null) {
    return { status: 400, body: rpcError(null, -32600, 'Invalid Request') };
  }
  if (!methods.has(record.method)) {
    return { status: 200, body: rpcError(id, -32601, 'Method not found') };
  }
  try {
    const result = await callMethod(record.method, record.params, host);
    return { status: 200, body: { jsonrpc: '2.0', id, result } };
  } catch {
    return { status: 200, body: rpcError(id, -32603, 'Internal error') };
  }
}

async function callMethod(
  method: string,
  params: unknown,
  host: McpToolHost,
): Promise<unknown> {
  if (method === 'initialize') {
    const requested =
      params && typeof params === 'object'
        ? (params as { protocolVersion?: unknown }).protocolVersion
        : undefined;
    const protocolVersion =
      typeof requested === 'string' && protocolVersions.has(requested)
        ? requested
        : '2025-03-26';
    return {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'chalkbook', version: '1.0.0' },
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools };
  return callTool(params, host);
}

async function callTool(params: unknown, host: McpToolHost): Promise<unknown> {
  const record = params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
  const name = record.name;
  const args =
    record.arguments && typeof record.arguments === 'object'
      ? (record.arguments as Record<string, unknown>)
      : {};
  const result =
    name === 'log_workout'
      ? await host.logWorkout(args)
      : name === 'todays_workout'
        ? await host.todaysWorkout()
        : name === 'undo_entry'
          ? await host.undoEntry(args)
          : null;
  if (!result) {
    return toolText(`Unknown tool "${typeof name === 'string' ? name : ''}".`, true);
  }
  return toolText(JSON.stringify(result.body, null, 2), result.status >= 400);
}

function toolText(text: string, isError: boolean) {
  return { content: [{ type: 'text', text }], isError };
}

function rpcId(id: unknown): string | number | null {
  if (typeof id === 'string' || typeof id === 'number') return id;
  return null;
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function mcpProtocol(message: unknown): string {
  if (!message || typeof message !== 'object') return '2025-03-26';
  const params = (message as { params?: { protocolVersion?: unknown } }).params;
  const version = params?.protocolVersion;
  return typeof version === 'string' && protocolVersions.has(version)
    ? version
    : '2025-03-26';
}
