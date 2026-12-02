import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { bearerMatches, configuredLogToken } from '../lib/chat-log-auth';
import {
  deleteSessionSql,
  insertOperationSql,
  upsertSessionSql,
} from '../lib/chat-log-sql';
import {
  applyChatLog,
  calendarDate,
  catalogKnown,
  confirmationMessage,
  parseWorkoutText,
  resolveLogDate,
  undoChatEntry,
  type ParseOutcome,
} from '../lib/chat-log';
import { clientOperationId } from '../lib/chat-log-service';
import { validSession, validSet, validateData } from '../lib/operations';
import {
  defaultProgram,
  display,
  newSession,
  scheduledWorkout,
  toKg,
  type Data,
} from '../lib/training';

const known = catalogKnown();

function ok(text: string): Extract<ParseOutcome, { ok: true }> {
  const result = parseWorkoutText(text, known);
  assert.equal(
    result.ok,
    true,
    result.ok ? '' : result.needsClarification,
  );
  if (!result.ok) throw Error('unreachable');
  return result;
}

function question(text: string): string {
  const result = parseWorkoutText(text, known);
  assert.equal(result.ok, false);
  if (result.ok) throw Error('unreachable');
  return result.needsClarification;
}

void test('example phrases parse into exercises, sets, reps, and units', () => {
  const bench = ok('bench 3x8 at 135');
  assert.equal(bench.exercises.length, 1);
  assert.equal(bench.exercises[0].name, 'Bench Press');
  assert.equal(bench.exercises[0].created, false);
  assert.equal(bench.exercises[0].id, 'bench-press');
  assert.deepEqual(
    bench.exercises[0].sets.map((set) => set.reps),
    [8, 8, 8],
  );
  assert.equal(bench.exercises[0].sets[0].weight, 135);
  assert.equal(bench.exercises[0].unit, 'lb');
  assert.equal(bench.assumedUnit, true);
  assert.ok(
    Math.abs(bench.exercises[0].sets[0].weightKg - toKg(135, 'lb')) < 0.001,
  );
  assert.equal(display(bench.exercises[0].sets[0].weightKg, 'lb'), 135);

  const spelled = ok('bench press 3 sets of 8 @ 135 lb');
  assert.equal(spelled.exercises[0].name, 'Bench Press');
  assert.equal(spelled.exercises[0].sets.length, 3);
  assert.equal(spelled.exercises[0].unit, 'lb');
  assert.equal(spelled.assumedUnit, false);

  const kilos = ok('bench press 3 sets of 8 @ 60 kg');
  assert.equal(kilos.exercises[0].unit, 'kg');
  assert.equal(kilos.exercises[0].sets[0].weight, 60);
  assert.equal(kilos.exercises[0].sets[0].weightKg, 60);
  assert.equal(kilos.assumedUnit, false);

  const push = ok('50 straight push-ups');
  assert.equal(push.exercises[0].name, 'Push-Up');
  assert.equal(push.exercises[0].bodyweight, true);
  assert.deepEqual(
    push.exercises[0].sets.map((set) => set.reps),
    [50],
  );
  assert.equal(push.exercises[0].sets[0].weightKg, 0);

  const pull = ok('pull-ups 4x10');
  assert.equal(pull.exercises[0].name, 'Pull-Up');
  assert.equal(pull.exercises[0].bodyweight, true);
  assert.equal(pull.exercises[0].sets.length, 4);
  assert.equal(pull.exercises[0].sets[0].reps, 10);

  const squat = ok('squat 225 x 5, 5, 5');
  assert.equal(squat.exercises[0].name, 'Back Squat');
  assert.deepEqual(
    squat.exercises[0].sets.map((set) => set.reps),
    [5, 5, 5],
  );
  assert.equal(squat.exercises[0].sets[0].weight, 225);
  assert.equal(squat.exercises[0].unit, 'lb');
});

void test('aliases, spacing, and several exercises in one message', () => {
  assert.equal(ok('pushups 3x20').exercises[0].name, 'Push-Up');
  assert.equal(ok('push-ups 4x10').exercises[0].name, 'Push-Up');
  assert.equal(ok('OHP 5x5 at 95').exercises[0].name, 'Overhead Press');
  assert.equal(ok('rdl 3x8 at 185 lb').exercises[0].name, 'Romanian Deadlift');
  assert.equal(ok('front squat 3x5 at 185').exercises[0].name, 'Front Squat');
  assert.equal(ok('3x8 bench at 135').exercises[0].name, 'Bench Press');
  assert.equal(ok('bench 3x8@135').exercises[0].sets.length, 3);
  assert.equal(ok('bench 3×8 at 135').exercises[0].name, 'Bench Press');
  assert.equal(ok('squat 100 kg x 5').exercises[0].unit, 'kg');
  assert.equal(ok('pull-ups 4x6 at 25 lb').exercises[0].bodyweight, false);
  assert.equal(ok('pull-ups 4x6 at 25 lb').exercises[0].sets[0].weight, 25);

  const together = ok('bench 3x8 at 135 and squat 225 x 5, 5, 5');
  assert.deepEqual(
    together.exercises.map((exercise) => exercise.name),
    ['Bench Press', 'Back Squat'],
  );
  const commas = ok('bench 3x8 at 135, pull-ups 4x10');
  assert.deepEqual(
    commas.exercises.map((exercise) => exercise.name),
    ['Bench Press', 'Pull-Up'],
  );
  const lines = ok('bench 3x8 at 135\npull-ups 4x10');
  assert.equal(lines.exercises.length, 2);
  const then = ok('bench 3x8 at 135 then 50 push-ups');
  assert.deepEqual(
    then.exercises.map((exercise) => exercise.name),
    ['Bench Press', 'Push-Up'],
  );
  const varied = ok('bench 8, 8, 6 at 135');
  assert.deepEqual(
    varied.exercises[0].sets.map((set) => set.reps),
    [8, 8, 6],
  );
});

void test('ambiguous, cardio, and unknown text log nothing', () => {
  assert.match(question('ran 3 miles'), /distance or time/i);
  assert.match(question('bench 3x8'), /What weight did you use for Bench Press/);
  assert.match(question('press 3x8 at 135'), /Which exercise did you mean/);
  assert.match(question('row 3x8 at 135'), /Which exercise did you mean/);
  assert.match(question('had a great workout'), /couldn't read/);
  assert.match(question('   '), /Tell me the exercise/);
  assert.match(question('bench 3x8 at 135 and ran 3 miles'), /didn't log/);
  assert.match(question('bench 3x0 at 135'), /Reps/);
  const created = ok('zercher carry 3x5 at 100');
  assert.equal(created.exercises[0].created, true);
  assert.equal(created.exercises[0].name, 'Zercher Carry');
  assert.equal(created.exercises[0].id, 'zercher-carry');
});

void test('dates use America/Chicago unless a calendar day is explicit', () => {
  const evening = new Date('2026-12-02T04:30:00Z');
  assert.equal(calendarDate(evening, 'America/Chicago'), '2026-12-01');
  assert.equal(calendarDate(evening, 'UTC'), '2026-12-02');
  assert.deepEqual(resolveLogDate('2026-12-03', evening, 'America/Chicago'), {
    ok: true,
    date: '2026-12-03',
  });
  assert.equal(resolveLogDate('2026-02-31', evening, 'UTC').ok, false);
  assert.deepEqual(
    resolveLogDate('2026-12-02T04:30:00Z', evening, 'America/Chicago'),
    { ok: true, date: '2026-12-01' },
  );
  assert.equal(calendarDate(evening, 'Not/AZone'), '2026-12-01');
});

void test('logging fills today and stays valid for the app', () => {
  const date = '2026-12-01';
  const day = scheduledWorkout(defaultProgram, date);
  assert.ok(day);
  assert.equal(day.exercises[0].name, 'Chest Press');
  const data: Data = { program: defaultProgram, sessions: [], body: [] };
  const applied = applyChatLog(data, 'bench 3x8 at 135 and chest press 3x10 at 100', {
    date,
    nowIso: '2026-12-01T18:00:00.000Z',
    ids: sequence(),
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.session.id, `${date}_${day.id}`);
  assert.equal(applied.session.completedAt, null);
  const chest = applied.session.exercises.find((exercise) => exercise.name === 'Chest Press');
  const bench = applied.session.exercises.find((exercise) => exercise.name === 'Bench Press');
  assert.ok(chest);
  assert.ok(bench);
  assert.equal(chest.entries.filter((entry) => entry.completed).length, 3);
  assert.equal(bench.entries.filter((entry) => entry.completed).length, 3);
  assert.equal(applied.logged[0].exercise, 'Bench Press');
  assert.equal(applied.logged[0].newExercise, false);
  assert.equal(validSession(applied.session), true);
  validateData({ ...data, sessions: [applied.session] });
  assert.equal(
    confirmationMessage(applied.logged, { assumedUnit: true, dryRun: false }).startsWith(
      'Logged ',
    ),
    true,
  );
});

void test('a new exercise is marked and an empty day gets its own session', () => {
  const data: Data = { program: defaultProgram, sessions: [], body: [] };
  const applied = applyChatLog(data, 'zercher carry 3x5 at 100 lb', {
    date: '2026-12-06',
    nowIso: '2026-12-06T18:00:00.000Z',
    ids: sequence(),
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.session.id, '2026-12-06_logged');
  assert.equal(applied.session.name, 'Workout');
  assert.equal(applied.logged[0].newExercise, true);
  assert.equal(applied.session.completedAt, '2026-12-06T18:00:00.000Z');
  assert.equal(validSession(applied.session), true);
  assert.match(
    confirmationMessage(applied.logged, { assumedUnit: false, dryRun: false }),
    /new exercise/,
  );
});

void test('undo restores planned sets and drops an added exercise', () => {
  const date = '2026-12-01';
  const day = scheduledWorkout(defaultProgram, date);
  assert.ok(day);
  const started = newSession(date, day, []);
  const data: Data = { program: defaultProgram, sessions: [started], body: [] };
  const applied = applyChatLog(data, 'chest press 3x10 at 100 and bench 3x8 at 135', {
    date,
    nowIso: '2026-12-01T18:00:00.000Z',
    ids: sequence(),
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  const benchId = applied.logged[1].entryId;
  assert.ok(benchId);
  const undone = undoChatEntry(applied.session, benchId, '2026-12-01T19:00:00.000Z');
  assert.equal(undone.ok, true);
  if (!undone.ok) return;
  assert.equal(
    undone.session.exercises.some((exercise) => exercise.name === 'Bench Press'),
    false,
  );
  const chest = undone.session.exercises.find((exercise) => exercise.name === 'Chest Press');
  assert.ok(chest);
  assert.equal(chest.entries.every((entry) => entry.completed), true);
  const chestUndo = undoChatEntry(undone.session, applied.logged[0].entryId!, '2026-12-01T19:00:00.000Z');
  assert.equal(chestUndo.ok, true);
  if (!chestUndo.ok) return;
  const restored = chestUndo.session.exercises.find((exercise) => exercise.name === 'Chest Press');
  assert.ok(restored);
  assert.equal(restored.entries.every((entry) => !entry.completed), true);
  assert.equal(validSession(chestUndo.session), true);
});

void test('chat entry ids are accepted by the set validator', () => {
  assert.equal(
    validSet({
      weightKg: 60,
      reps: 8,
      completed: true,
      chatEntryId: '00000000-0000-4000-8000-000000000001',
    }),
    true,
  );
  assert.equal(
    validSet({
      weightKg: 60,
      reps: 8,
      completed: true,
      chatEntryId: 'not-a-uuid',
    }),
    false,
  );
});

void test('bearer comparison rejects missing and wrong tokens without a length shortcut', () => {
  assert.equal(configuredLogToken(undefined).ok, false);
  assert.equal(configuredLogToken('').ok, false);
  assert.equal(bearerMatches(undefined, 'secret'), false);
  assert.equal(bearerMatches('Bearer ', 'secret'), false);
  assert.equal(bearerMatches('Bearer nope', 'secret'), false);
  assert.equal(bearerMatches('Bearer secret', 'secret'), true);
  assert.equal(bearerMatches('Bearer secret-extra', 'secret'), false);
});

void test('client ids become stable operation uuids', () => {
  const first = clientOperationId('owner', 'retry-1');
  const second = clientOperationId('owner', 'retry-1');
  const other = clientOperationId('owner', 'retry-2');
  assert.equal(first, second);
  assert.notEqual(first, other);
  assert.match(
    first,
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

void test('write SQL targets the session and receipt tables the app already uses', async () => {
  assert.match(upsertSessionSql, /INSERT INTO fitness\.workout_sessions/);
  assert.match(upsertSessionSql, /\$4::jsonb/);
  assert.match(insertOperationSql, /INSERT INTO fitness\.sync_operations/);
  assert.match(deleteSessionSql, /DELETE FROM fitness\.workout_sessions/);
  const repository = await readFile('server/chat-repository.ts', 'utf8');
  assert.match(repository, /readNotebookWith/);
  assert.match(repository, /upsertSessionSql/);
  assert.match(repository, /insertOperationSql/);
  const server = await readFile('server/index.ts', 'utf8');
  assert.ok(server.indexOf('isChatRoute') < server.indexOf('!sameOrigin'));
});

function sequence(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  };
}
