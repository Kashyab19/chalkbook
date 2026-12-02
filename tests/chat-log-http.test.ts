import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  handleChatHttp,
  handleChatNode,
  isChatRoute,
  type ChatHttpDeps,
} from '../lib/chat-log-http';
import type { ChatRepository, ChatTx } from '../lib/chat-log-service';
import type { LogResponse, TodayResponse } from '../lib/chat-log';
import { validSession } from '../lib/operations';
import { defaultProgram, display, type Data, type Session } from '../lib/training';

function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

type ToolList = { result: { tools: { name: string }[] } };
type ToolCall = { result: { isError: boolean; content: { text: string }[] } };

const owner = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-12-01T18:00:00.000Z');

void test('chat routes stay beside cookie sync', () => {
  assert.equal(isChatRoute('POST', '/api/log', undefined), false);
  assert.equal(isChatRoute('POST', '/api/log', 'Bearer secret'), true);
  assert.equal(isChatRoute('GET', '/api/log', 'Bearer secret'), false);
  assert.equal(isChatRoute('GET', '/api/log/today', undefined), true);
  assert.equal(
    isChatRoute('DELETE', '/api/log/00000000-0000-4000-8000-000000000001', undefined),
    true,
  );
  assert.equal(isChatRoute('POST', '/api/mcp', undefined), true);
});

void test('auth rejects a missing token, a wrong token, and an unset token', async () => {
  const repo = memory();
  const missing = await handleChatHttp(post('bench 3x8 at 135'), deps(repo, 'secret', {}));
  assert.equal(missing.status, 401);
  const wrong = await handleChatHttp(
    post('bench 3x8 at 135', { authorization: 'Bearer nope' }),
    deps(repo, 'secret'),
  );
  assert.equal(wrong.status, 401);
  const disabled = await handleChatHttp(
    post('bench 3x8 at 135', { authorization: 'Bearer secret' }),
    deps(repo, undefined),
  );
  assert.equal(disabled.status, 503);
  assert.match(await disabled.text(), /CHALKBOOK_LOG_TOKEN/);
  assert.equal(repo.saves(), 0);
});

void test('dry run parses and does not write', async () => {
  const repo = memory();
  const response = await handleChatHttp(
    post({ text: 'bench 3x8 at 135', dryRun: true }, { authorization: 'Bearer secret' }),
    deps(repo, 'secret'),
  );
  assert.equal(response.status, 200);
  const body = await json<LogResponse>(response);
  assert.equal(body.dryRun, true);
  assert.equal(body.logged[0].exercise, 'Bench Press');
  assert.equal(body.logged[0].sets.length, 3);
  assert.equal(body.needsClarification, null);
  assert.equal(repo.saves(), 0);
});

void test('a bearer write lands in the session the app reads', async () => {
  const repo = memory();
  const response = await handleChatHttp(
    post(
      { text: 'bench 3x8 at 135 and pull-ups 4x10', clientId: 'retry-1' },
      { authorization: 'Bearer secret' },
    ),
    deps(repo, 'secret'),
  );
  assert.equal(response.status, 200);
  const body = await json<LogResponse>(response);
  assert.equal(body.needsClarification, null);
  assert.deepEqual(
    body.logged.map((item: { exercise: string }) => item.exercise),
    ['Bench Press', 'Pull-Up'],
  );
  assert.equal(body.logged[0].sets[0].weight, 135);
  assert.equal(body.logged[0].sets[0].unit, 'lb');
  assert.equal(body.logged[1].sets[0].bodyweight, true);
  assert.equal(display(body.logged[0].sets[0].weightKg, 'lb'), 135);
  const session = repo.data().sessions[0];
  assert.equal(validSession(session), true);
  assert.equal(
    session.exercises.find((exercise) => exercise.name === 'Bench Press')?.entries.length,
    3,
  );
  const again = await handleChatHttp(
    post(
      { text: 'bench 3x8 at 135 and pull-ups 4x10', clientId: 'retry-1' },
      { authorization: 'Bearer secret' },
    ),
    deps(repo, 'secret'),
  );
  const replay = await json<LogResponse>(again);
  assert.equal(replay.idempotent, true);
  assert.equal(replay.logged.length, 2);
  assert.equal(repo.data().sessions.length, 1);
  assert.equal(
    repo
      .data()
      .sessions[0].exercises.filter((exercise) => exercise.name === 'Bench Press').length,
    1,
  );

  const today = await handleChatHttp(
    new Request('http://local/api/log/today', {
      headers: { authorization: 'Bearer secret' },
    }),
    deps(repo, 'secret'),
  );
  const listed = await json<TodayResponse>(today);
  assert.equal(listed.date, '2026-12-01');
  assert.equal(listed.entries.length >= 2, true);

  const removed = await handleChatHttp(
    new Request(`http://local/api/log/${body.logged[0].entryId}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer secret' },
    }),
    deps(repo, 'secret'),
  );
  assert.equal(removed.status, 200);
  const after = repo.data().sessions[0];
  assert.equal(
    after.exercises.some((exercise) => exercise.name === 'Bench Press'),
    false,
  );
  assert.equal(validSession(after), true);
});

void test('unclear text writes nothing', async () => {
  const repo = memory();
  const response = await handleChatHttp(
    post({ text: 'ran 3 miles' }, { authorization: 'Bearer secret' }),
    deps(repo, 'secret'),
  );
  const body = await json<LogResponse>(response);
  assert.equal(response.status, 200);
  assert.equal(body.logged.length, 0);
  assert.match(body.needsClarification ?? '', /distance or time/i);
  assert.equal(repo.saves(), 0);
});

void test('MCP lists tools and log_workout writes through the same path', async () => {
  const repo = memory();
  const listed = await handleChatHttp(
    new Request('http://local/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer secret',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    deps(repo, 'secret'),
  );
  const tools = await json<ToolList>(listed);
  assert.deepEqual(
    tools.result.tools.map((tool: { name: string }) => tool.name),
    ['log_workout', 'todays_workout', 'undo_entry'],
  );
  const called = await handleChatHttp(
    new Request('http://local/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer secret',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'log_workout', arguments: { text: 'squat 225 x 5, 5, 5' } },
      }),
    }),
    deps(repo, 'secret'),
  );
  const result = await json<ToolCall>(called);
  assert.equal(result.result.isError, false);
  assert.match(result.result.content[0].text, /Back Squat/);
  assert.equal(repo.saves(), 1);
  const today = await handleChatHttp(
    new Request('http://local/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer secret' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'todays_workout', arguments: {} },
      }),
    }),
    deps(repo, 'secret'),
  );
  assert.match((await json<ToolCall>(today)).result.content[0].text, /Back Squat/);
});

void test('the node adapter accepts a bearer post without an origin', async () => {
  const repo = memory();
  const server = createServer((req, res) => {
    void handleChatNode(req, res, deps(repo, 'secret'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/log`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: '50 straight push-ups' }),
    });
    assert.equal(response.status, 200);
    const body = await json<LogResponse>(response);
    assert.equal(body.logged[0].exercise, 'Push-Up');
    assert.equal(body.logged[0].sets[0].reps, 50);
    assert.equal(repo.saves(), 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function post(text: string | Record<string, unknown>, headers: Record<string, string> = {}) {
  return new Request('http://local/api/log', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(typeof text === 'string' ? { text } : text),
  });
}

function deps(
  repository: ChatRepository & { saves(): number },
  token: string | undefined,
  extra: Partial<ChatHttpDeps> = {},
): ChatHttpDeps {
  return {
    token,
    timeZone: 'America/Chicago',
    username: undefined,
    repository,
    now: () => now,
    ids: sequence(),
    ...extra,
  };
}

function sequence(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  };
}

function memory(): ChatRepository & { saves(): number; data(): Data } {
  let data: Data = { program: defaultProgram, sessions: [], body: [] };
  const ops = new Set<string>();
  let saves = 0;
  const tx = (): ChatTx => ({
    async read() {
      return structuredClone(data);
    },
    async hasOperation(id) {
      return ops.has(id);
    },
    async saveSession(session: Session, operationId) {
      if (!validSession(session)) throw Error('Invalid session');
      saves += 1;
      const next = structuredClone(data);
      const index = next.sessions.findIndex((item) => item.id === session.id);
      if (index >= 0) next.sessions[index] = structuredClone(session);
      else next.sessions.push(structuredClone(session));
      data = next;
      if (operationId) ops.add(operationId);
    },
    async deleteSession(id) {
      saves += 1;
      data = { ...data, sessions: data.sessions.filter((session) => session.id !== id) };
    },
  });
  return {
    saves: () => saves,
    data: () => structuredClone(data),
    async resolveOwner() {
      return { ok: true, id: owner };
    },
    transaction(_ownerId, work) {
      return work(tx());
    },
  };
}
