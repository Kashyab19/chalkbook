import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

void test('stdio proxy frames MCP and does not echo the token', async () => {
  let authorization = '';
  const server = createServer(async (req, res) => {
    authorization = req.headers.authorization ?? '';
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      result: { protocolVersion: '2025-03-26', serverInfo: { name: 'chalkbook' } },
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  const child = spawn(process.execPath, ['scripts/chat-log-mcp.mjs'], {
    env: {
      ...process.env,
      CHALKBOOK_LOG_TOKEN: 'stdio-secret',
      CHALKBOOK_LOG_URL: `http://127.0.0.1:${port}`,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = Buffer.alloc(0);
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout = Buffer.concat([stdout, chunk]);
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  const request = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  child.stdin.write(`Content-Length: ${Buffer.byteLength(request)}\r\n\r\n${request}`);
  child.stdin.end();
  const exit = await new Promise((resolve) => child.on('exit', resolve));
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.equal(exit, 0);
  assert.equal(authorization, 'Bearer stdio-secret');
  assert.equal(stderr.includes('stdio-secret'), false);
  assert.equal(stdout.toString('utf8').includes('stdio-secret'), false);
  const separator = stdout.indexOf('\r\n\r\n');
  const length = Number(/Content-Length:\s*(\d+)/i.exec(stdout.subarray(0, separator).toString())[1]);
  const payload = JSON.parse(
    stdout.subarray(separator + 4, separator + 4 + length).toString('utf8'),
  );
  assert.equal(payload.result.serverInfo.name, 'chalkbook');
});
