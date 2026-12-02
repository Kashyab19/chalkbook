import { createHash } from 'node:crypto';
import {
  applyChatLog,
  calendarDate,
  chatState,
  confirmationMessage,
  describeLogged,
  findReceipt,
  rememberReceipt,
  resolveLogDate,
  todayEntries,
  undoChatEntry,
  validClientId,
  type LogResponse,
  type TodayResponse,
} from './chat-log';
import { validSession } from './operations';
import type { Data, Session } from './training';

export type ErrorBody = { error: string };
export type ServiceResult<T> = { status: number; body: T };

export type ChatTx = {
  read(): Promise<Data>;
  hasOperation(id: string): Promise<boolean>;
  saveSession(session: Session, operationId: string | null): Promise<void>;
  deleteSession(id: string): Promise<void>;
};

export type ChatRepository = {
  resolveOwner(
    username: string | undefined,
  ): Promise<{ ok: true; id: string } | { ok: false; status: number; error: string }>;
  transaction<T>(ownerId: string, work: (tx: ChatTx) => Promise<T>): Promise<T>;
};

type LogInput = {
  username: string | undefined;
  text: string;
  date: string | undefined;
  dryRun: boolean;
  clientId: string | undefined;
  now: Date;
  timeZone: string;
  ids: () => string;
};

const alreadyUsed = (date: string): LogResponse => ({
  date,
  sessionId: null,
  logged: [],
  needsClarification: null,
  message: 'This clientId was already used. Nothing new was logged.',
  idempotent: true,
});

export function clientOperationId(ownerId: string, clientId: string): string {
  const hash = createHash('sha1')
    .update(`chalkbook-chat-log:${ownerId}:${clientId}`)
    .digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export async function logWorkout(
  repo: ChatRepository,
  input: LogInput,
): Promise<ServiceResult<LogResponse | ErrorBody>> {
  const owner = await repo.resolveOwner(input.username);
  if (!owner.ok) return { status: owner.status, body: { error: owner.error } };
  const date = resolveLogDate(input.date, input.now, input.timeZone);
  if (!date.ok) return { status: 400, body: { error: date.error } };
  if (input.clientId !== undefined && !validClientId(input.clientId)) {
    return {
      status: 400,
      body: {
        error:
          'clientId must be 1-80 letters, numbers, dots, underscores, colons, or hyphens.',
      },
    };
  }
  const text = input.text.trim();
  if (!text) {
    return {
      status: 200,
      body: clarify(
        date.date,
        'Tell me the exercise, sets, and reps. For example: bench 3x8 at 135.',
      ),
    };
  }
  if (text.length > 4000) {
    return { status: 400, body: { error: 'Workout text is limited to 4000 characters.' } };
  }
  return repo.transaction(owner.id, async (tx) => {
    const operationId =
      input.clientId && !input.dryRun
        ? clientOperationId(owner.id, input.clientId)
        : null;
    if (operationId && input.clientId && (await tx.hasOperation(operationId))) {
      const data = await tx.read();
      const receipt = findReceipt(data, input.clientId);
      if (receipt) {
        return { status: 200, body: { ...receipt, idempotent: true } };
      }
      return { status: 200, body: alreadyUsed(date.date) };
    }
    const data = await tx.read();
    const applied = applyChatLog(data, text, {
      date: date.date,
      nowIso: input.now.toISOString(),
      ids: input.ids,
      dryRun: input.dryRun,
    });
    if (!applied.ok) {
      return { status: 200, body: clarify(date.date, applied.needsClarification) };
    }
    const body: LogResponse = {
      date: date.date,
      sessionId: applied.session.id,
      logged: applied.logged,
      needsClarification: null,
      message: confirmationMessage(applied.logged, {
        assumedUnit: applied.assumedUnit,
        dryRun: input.dryRun,
      }),
      ...(input.dryRun ? { dryRun: true } : {}),
      ...(applied.assumedUnit ? { assumedUnit: 'lb' as const } : {}),
    };
    if (input.dryRun) return { status: 200, body };
    const session = input.clientId
      ? rememberReceipt(applied.session, input.clientId, body)
      : applied.session;
    if (!validSession(session)) {
      return {
        status: 400,
        body: { error: 'Could not save that workout. Check the weights and reps.' },
      };
    }
    await tx.saveSession(session, operationId);
    return { status: 200, body };
  });
}

export async function todaysWorkout(
  repo: ChatRepository,
  input: { username: string | undefined; now: Date; timeZone: string },
): Promise<ServiceResult<TodayResponse | ErrorBody>> {
  const owner = await repo.resolveOwner(input.username);
  if (!owner.ok) return { status: owner.status, body: { error: owner.error } };
  const date = calendarDate(input.now, input.timeZone);
  return repo.transaction(owner.id, async (tx) => {
    const data = await tx.read();
    const entries = todayEntries(data, date);
    const sessionId = entries[0]?.sessionId ?? null;
    const message = entries.length
      ? `Today: ${describeLogged(entries)}.`
      : 'Nothing logged today.';
    return { status: 200, body: { date, sessionId, entries, message } };
  });
}

export async function undoEntry(
  repo: ChatRepository,
  input: {
    username: string | undefined;
    entryId: string;
    now: Date;
  },
): Promise<
  ServiceResult<
    | ErrorBody
    | {
        ok: true;
        entryId: string;
        sessionId: string;
        exercise: string;
        sets: LogResponse['logged'][number]['sets'];
        message: string;
      }
  >
> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      input.entryId,
    )
  ) {
    return { status: 400, body: { error: 'entryId must be a UUID.' } };
  }
  const owner = await repo.resolveOwner(input.username);
  if (!owner.ok) return { status: owner.status, body: { error: owner.error } };
  return repo.transaction(owner.id, async (tx) => {
    const data = await tx.read();
    const found = data.sessions.find(
      (session) => chatState(session).entries[input.entryId],
    );
    if (!found) return { status: 404, body: { error: 'No logged entry with that id.' } };
    const undone = undoChatEntry(found, input.entryId, input.now.toISOString());
    if (!undone.ok) {
      return { status: 404, body: { error: 'No logged entry with that id.' } };
    }
    if (undone.deleteSession) await tx.deleteSession(found.id);
    else if (!validSession(undone.session)) {
      return {
        status: 400,
        body: { error: 'Could not undo that entry. Check the workout and retry.' },
      };
    } else await tx.saveSession(undone.session, null);
    return {
      status: 200,
      body: {
        ok: true,
        entryId: input.entryId,
        sessionId: found.id,
        exercise: undone.removed.exercise,
        sets: undone.removed.sets,
        message: `Removed ${describeLogged([undone.removed])}.`,
      },
    };
  });
}

function clarify(date: string, needsClarification: string): LogResponse {
  return {
    date,
    sessionId: null,
    logged: [],
    needsClarification,
    message: needsClarification,
  };
}
