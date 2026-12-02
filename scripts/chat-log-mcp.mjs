// Stdio MCP proxy. Assistants that cannot call a URL spawn this process.
// It forwards JSON-RPC to the Railway endpoint, which is the real MCP server.
// Never print CHALKBOOK_LOG_TOKEN.

const token = process.env.CHALKBOOK_LOG_TOKEN ?? '';
const base = (process.env.CHALKBOOK_LOG_URL ?? 'https://os.kashyab.xyz').replace(
  /\/$/,
  '',
);

let buffer = Buffer.alloc(0);
let pending = 0;
let ended = false;

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  pump();
});
process.stdin.on('end', () => {
  ended = true;
  maybeExit();
});

function maybeExit() {
  if (ended && pending === 0) process.exit(0);
}

function pump() {
  while (buffer.length) {
    const next = takeMessage();
    if (!next) return;
    if (next.json) {
      pending += 1;
      void handle(next.json).finally(() => {
        pending -= 1;
        maybeExit();
      });
    }
  }
}

function takeMessage() {
  const trimmed = buffer.toString('utf8').trimStart();
  if (!trimmed) {
    buffer = Buffer.alloc(0);
    return null;
  }
  if (trimmed.startsWith('{')) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) return null;
    const line = buffer.subarray(0, newline).toString('utf8').trim();
    buffer = buffer.subarray(newline + 1);
    if (!line) return { json: null };
    try {
      return { json: JSON.parse(line) };
    } catch {
      return { json: null };
    }
  }
  const separator = buffer.indexOf('\r\n\r\n');
  if (separator < 0) return null;
  const header = buffer.subarray(0, separator).toString('utf8');
  const match = /Content-Length:\s*(\d+)/i.exec(header);
  if (!match) {
    buffer = Buffer.alloc(0);
    return { json: null };
  }
  const length = Number(match[1]);
  const start = separator + 4;
  if (buffer.length < start + length) return null;
  const raw = buffer.subarray(start, start + length).toString('utf8');
  buffer = buffer.subarray(start + length);
  try {
    return { json: JSON.parse(raw) };
  } catch {
    return { json: null };
  }
}

function send(message) {
  const json = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
}

async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return;
  if (!token) {
    if (message.id === undefined) return;
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: {
        code: -32603,
        message: 'Chat logging is disabled because CHALKBOOK_LOG_TOKEN is not set.',
      },
    });
    return;
  }
  try {
    const response = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 202) return;
    const text = await response.text();
    if (!text) return;
    const payload = JSON.parse(text);
    if (payload && payload.jsonrpc === '2.0') {
      send(payload);
      return;
    }
    if (message.id === undefined) return;
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: {
        code: -32603,
        message:
          typeof payload?.error === 'string'
            ? payload.error
            : `Chat logging returned HTTP ${response.status}.`,
      },
    });
  } catch {
    if (message.id === undefined) return;
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32603, message: 'Chat logging request failed.' },
    });
  }
}
