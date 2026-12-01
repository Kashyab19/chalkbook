import { exerciseCatalog, exerciseId } from './exercise-catalog';
import {
  defaultProgram,
  display,
  newSession,
  scheduledWorkout,
  toKg,
  type Data,
  type LoggedExercise,
  type Session,
  type SetLog,
} from './training';

export type KnownExercise = { id: string; name: string };

export type LoggedSet = {
  reps: number;
  weight: number;
  unit: 'lb' | 'kg';
  weightKg: number;
  bodyweight: boolean;
};

export type LoggedItem = {
  entryId: string | null;
  exercise: string;
  exerciseId: string;
  sessionId: string;
  newExercise: boolean;
  sets: LoggedSet[];
};

export type LogResponse = {
  date: string;
  sessionId: string | null;
  logged: LoggedItem[];
  needsClarification: string | null;
  message: string;
  dryRun?: boolean;
  idempotent?: boolean;
  assumedUnit?: 'lb';
};

export type TodayEntry = {
  entryId: string | null;
  exercise: string;
  exerciseId: string;
  sessionId: string;
  newExercise: boolean;
  sets: LoggedSet[];
};

export type TodayResponse = {
  date: string;
  sessionId: string | null;
  entries: TodayEntry[];
  message: string;
};

type ResolvedExercise = {
  id: string;
  name: string;
  created: boolean;
  bodyweight: boolean;
  unit: 'lb' | 'kg';
  assumedUnit: boolean;
  sets: { reps: number; weight: number; weightKg: number }[];
};

export type ParseOutcome =
  | { ok: true; exercises: ResolvedExercise[]; assumedUnit: boolean }
  | { ok: false; needsClarification: string };

type ChatSetChange = {
  index: number;
  reps: number;
  weightKg: number;
  previous: SetLog | null;
};

export type ChatEntryRecord = {
  exerciseId: string;
  exerciseName: string;
  newExercise: boolean;
  createdExercise: boolean;
  unit: 'lb' | 'kg';
  bodyweight: boolean;
  sets: ChatSetChange[];
};

type ChatLogState = {
  entries: Record<string, ChatEntryRecord>;
  receipts: Record<string, LogResponse>;
};

type SessionWithChat = Session & { chatLog?: ChatLogState };

const ALIASES: Record<string, string> = {
  bench: 'Bench Press',
  'flat bench': 'Bench Press',
  'barbell bench': 'Bench Press',
  'bb bench': 'Bench Press',
  'bench press': 'Bench Press',
  pushup: 'Push-Up',
  'push up': 'Push-Up',
  'press up': 'Push-Up',
  pullup: 'Pull-Up',
  'pull up': 'Pull-Up',
  squat: 'Back Squat',
  squats: 'Back Squat',
  ohp: 'Overhead Press',
  'military press': 'Overhead Press',
  'shoulder press': 'Overhead Press',
  'overhead press': 'Overhead Press',
  rdl: 'Romanian Deadlift',
  dip: 'Dip',
  dips: 'Dip',
  'hip thrust': 'Hip Thrust',
  hipthrust: 'Hip Thrust',
  'lat pulldown': 'Lat Pulldown',
  'lat pull down': 'Lat Pulldown',
  'face pull': 'Face Pull',
  facepull: 'Face Pull',
};

const BODYWEIGHT = new Set([
  'push up',
  'pull up',
  'chin up',
  'dip',
  'plank',
  'ab wheel',
  'hanging leg raise',
  'nordic curl',
  'side lying hip abduction',
  'muscle up',
  'burpee',
  'sit up',
  'crunch',
  'inverted row',
  'pistol squat',
  'l sit',
]);

const UNIT =
  'lbs?|kgs?|pounds?|kilos?|kilograms?';

export function normalizeExerciseKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bpush\s*ups?\b/g, 'push up')
    .replace(/\bpull\s*ups?\b/g, 'pull up')
    .replace(/\bchin\s*ups?\b/g, 'chin up')
    .replace(/\bsit\s*ups?\b/g, 'sit up');
}

export function knownExercises(
  data: Pick<Data, 'program' | 'sessions'>,
): KnownExercise[] {
  const byKey = new Map<string, KnownExercise>();
  const add = (id: string, name: string) => {
    const key = normalizeExerciseKey(name);
    if (!key || byKey.has(key)) return;
    byKey.set(key, { id, name });
  };
  for (const day of data.program) {
    for (const exercise of day.exercises) add(exercise.id, exercise.name);
  }
  for (const session of data.sessions) {
    for (const exercise of session.exercises) add(exercise.id, exercise.name);
  }
  for (const exercise of exerciseCatalog) add(exercise.id, exercise.name);
  return [...byKey.values()];
}

export function catalogKnown(): KnownExercise[] {
  return knownExercises({ program: defaultProgram, sessions: [] });
}

export function calendarDate(now: Date, timeZone: string): string {
  const zone = timeZone.trim() || 'America/Chicago';
  try {
    return formatZone(now, zone);
  } catch {
    return formatZone(now, 'America/Chicago');
  }
}

function formatZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) throw Error('Invalid time zone');
  return `${year}-${month}-${day}`;
}

export function resolveLogDate(
  input: string | undefined,
  now: Date,
  timeZone: string,
): { ok: true; date: string } | { ok: false; error: string } {
  if (input === undefined || input.trim() === '') {
    return { ok: true, date: calendarDate(now, timeZone) };
  }
  const value = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const utc = new Date(Date.UTC(year, month - 1, day));
    const real =
      utc.getUTCFullYear() === year &&
      utc.getUTCMonth() === month - 1 &&
      utc.getUTCDate() === day;
    return real
      ? { ok: true, date: value }
      : { ok: false, error: 'Date must be a real YYYY-MM-DD day.' };
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return { ok: false, error: 'Date must be YYYY-MM-DD or an ISO timestamp.' };
  }
  return { ok: true, date: calendarDate(new Date(parsed), timeZone) };
}

export function validClientId(value: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value) &&
    value !== 'constructor' &&
    value !== 'prototype'
  );
}

export function parseWorkoutText(
  text: string,
  known: KnownExercise[],
): ParseOutcome {
  const clauses = splitClauses(text);
  if (!clauses.length) {
    return {
      ok: false,
      needsClarification:
        'Tell me the exercise, sets, and reps. For example: bench 3x8 at 135.',
    };
  }
  if (clauses.length > 20) {
    return {
      ok: false,
      needsClarification:
        'That message has too many exercises. Log up to 20 at a time.',
    };
  }
  const questions: string[] = [];
  const exercises: ResolvedExercise[] = [];
  for (const clause of clauses) {
    const cardio = cardioQuestion(clause);
    if (cardio) {
      questions.push(cardio);
      continue;
    }
    const draft = parseClause(clause);
    if ('needsClarification' in draft) {
      questions.push(draft.needsClarification);
      continue;
    }
    const resolved = resolveDraft(draft, known);
    if ('needsClarification' in resolved) questions.push(resolved.needsClarification);
    else exercises.push(resolved);
  }
  if (questions.length) {
    return { ok: false, needsClarification: questions.join(' ') };
  }
  return {
    ok: true,
    exercises,
    assumedUnit: exercises.some((exercise) => exercise.assumedUnit),
  };
}

export function applyChatLog(
  data: Data,
  text: string,
  options: {
    date: string;
    nowIso: string;
    ids: () => string;
    dryRun?: boolean;
  },
):
  | {
      ok: true;
      session: Session;
      logged: LoggedItem[];
      assumedUnit: boolean;
      createdSession: boolean;
    }
  | { ok: false; needsClarification: string } {
  const parsed = parseWorkoutText(text, knownExercises(data));
  if (!parsed.ok) return parsed;
  const existing = data.sessions.some((session) => session.date === options.date);
  const session = sessionForDate(data, options.date, options.nowIso);
  const applied = applyResolved(session, parsed.exercises, options);
  if (!applied.ok) return applied;
  return {
    ok: true,
    session: withCompletion(applied.session, options.nowIso),
    logged: applied.logged,
    assumedUnit: parsed.assumedUnit,
    createdSession: !existing,
  };
}

export function confirmationMessage(
  logged: LoggedItem[],
  options: { assumedUnit: boolean; dryRun: boolean },
): string {
  const body = describeLogged(logged);
  const created = logged
    .filter((item) => item.newExercise)
    .map((item) => item.exercise);
  const createdNote =
    created.length === 0
      ? ''
      : ` ${created.join(' and ')} ${
          created.length === 1
            ? 'is a new exercise, so I added it.'
            : 'are new exercises, so I added them.'
        }`;
  const unitNote = options.assumedUnit
    ? ' Weights without a unit are in pounds.'
    : '';
  if (options.dryRun) return `Dry run. Would log ${body}.${createdNote}${unitNote}`;
  return `Logged ${body}.${createdNote}${unitNote}`;
}

export function describeLogged(logged: { exercise: string; sets: LoggedSet[] }[]): string {
  return logged.map(describeExercise).join(' and ');
}

export function sessionForDate(data: Data, date: string, nowIso: string): Session {
  const existing = data.sessions.filter((session) => session.date === date);
  const scheduled = scheduledWorkout(data.program, date);
  if (existing.length) {
    const match = scheduled
      ? existing.find((session) => session.templateId === scheduled.id)
      : undefined;
    return structuredClone(match ?? existing[existing.length - 1]);
  }
  if (scheduled && scheduled.exercises.length > 0) {
    return newSession(date, scheduled, data.sessions);
  }
  return {
    id: `${date}_logged`,
    date,
    templateId: 'logged',
    name: 'Workout',
    startedAt: nowIso,
    completedAt: null,
    interactions: { clicks: 0, touches: 0, keyboardEnters: 0 },
    exercises: [],
  };
}

export function chatState(session: Session): ChatLogState {
  const state = (session as SessionWithChat).chatLog;
  return {
    entries: { ...state?.entries },
    receipts: { ...state?.receipts },
  };
}

export function withChatState(session: Session, chatLog: ChatLogState): Session {
  return { ...session, chatLog } as Session;
}

export function findReceipt(data: Data, clientId: string): LogResponse | null {
  for (const session of data.sessions) {
    const receipt = chatState(session).receipts[clientId];
    if (receipt) return receipt;
  }
  return null;
}

export function rememberReceipt(
  session: Session,
  clientId: string,
  body: LogResponse,
): Session {
  const state = chatState(session);
  const receipts = { ...state.receipts, [clientId]: body };
  const keys = Object.keys(receipts);
  // The operation id is what makes a retry idempotent. The snapshot is only so
  // the retry can repeat the original response, so it does not grow forever.
  if (keys.length > 40) {
    for (const key of keys.slice(0, keys.length - 40)) delete receipts[key];
  }
  return withChatState(session, { entries: state.entries, receipts });
}

export function todayEntries(data: Data, date: string): TodayEntry[] {
  const sessions = data.sessions.filter((session) => session.date === date);
  const scheduled = scheduledWorkout(data.program, date);
  const ordered = scheduled
    ? [
        ...sessions.filter((session) => session.templateId === scheduled.id),
        ...sessions.filter((session) => session.templateId !== scheduled.id),
      ]
    : sessions;
  return ordered.flatMap((session) => entriesForSession(session));
}

export function undoChatEntry(
  session: Session,
  entryId: string,
  nowIso: string,
):
  | { ok: true; session: Session; removed: LoggedItem; deleteSession: boolean }
  | { ok: false } {
  const state = chatState(session);
  const record = state.entries[entryId];
  if (!record) return { ok: false };
  const exercises = session.exercises.map((exercise) => ({
    ...exercise,
    entries: exercise.entries.map((entry) => ({ ...entry })),
  }));
  const exerciseIndex = exercises.findIndex(
    (exercise) => exercise.id === record.exerciseId,
  );
  if (exerciseIndex >= 0) {
    const exercise = exercises[exerciseIndex];
    const tagged = exercise.entries.some((entry) => entry.chatEntryId === entryId);
    if (tagged) {
      let cursor = 0;
      const next: SetLog[] = [];
      for (const entry of exercise.entries) {
        if (entry.chatEntryId !== entryId) {
          next.push(entry);
          continue;
        }
        const change = record.sets[cursor];
        cursor += 1;
        if (change?.previous) next.push({ ...change.previous });
      }
      exercise.entries = next;
    } else {
      const indexes = [...record.sets].sort((a, b) => b.index - a.index);
      for (const change of indexes) {
        const current = exercise.entries[change.index];
        if (!current) continue;
        if (Math.abs((current.weightKg ?? -1) - change.weightKg) > 0.05) continue;
        if (current.reps !== change.reps) continue;
        if (change.previous) exercise.entries[change.index] = { ...change.previous };
        else exercise.entries.splice(change.index, 1);
      }
    }
    if (exercise.entries.length === 0) exercises.splice(exerciseIndex, 1);
    else if (exercise.sets > exercise.entries.length) {
      exercise.sets = exercise.entries.length;
    }
  }
  const entries = { ...state.entries };
  delete entries[entryId];
  const receipts: Record<string, LogResponse> = {};
  for (const [id, receipt] of Object.entries(state.receipts)) {
    if (!receipt.logged.some((item) => item.entryId === entryId)) receipts[id] = receipt;
  }
  const next = withCompletion(
    withChatState({ ...session, exercises }, { entries, receipts }),
    nowIso,
  );
  return {
    ok: true,
    session: next,
    deleteSession: next.templateId === 'logged' && next.exercises.length === 0,
    removed: removedItem(session.id, record),
  };
}

function entriesForSession(session: Session): TodayEntry[] {
  const state = chatState(session);
  const covered = new Set<string>();
  const fromChat: TodayEntry[] = [];
  for (const [entryId, record] of Object.entries(state.entries)) {
    const exercise = session.exercises.find((item) => item.id === record.exerciseId);
    if (!exercise) continue;
    const sets = exercise.entries
      .filter((entry) => entry.chatEntryId === entryId && entry.completed)
      .map((entry) => presentStoredSet(entry, record));
    if (!sets.length) continue;
    covered.add(entryId);
    fromChat.push({
      entryId,
      exercise: record.exerciseName,
      exerciseId: record.exerciseId,
      sessionId: session.id,
      newExercise: record.newExercise,
      sets,
    });
  }
  const plain: TodayEntry[] = [];
  for (const exercise of session.exercises) {
    const sets = exercise.entries
      .filter(
        (entry) =>
          entry.completed &&
          entry.reps !== null &&
          entry.weightKg !== null &&
          (!entry.chatEntryId || !covered.has(entry.chatEntryId)),
      )
      .map((entry) => presentStoredSet(entry, null));
    if (!sets.length) continue;
    plain.push({
      entryId: null,
      exercise: exercise.name,
      exerciseId: exercise.id,
      sessionId: session.id,
      newExercise: false,
      sets,
    });
  }
  return [...fromChat, ...plain];
}

function presentStoredSet(
  entry: SetLog,
  record: ChatEntryRecord | null,
): LoggedSet {
  const weightKg = entry.weightKg ?? 0;
  const bodyweight = record?.bodyweight ?? weightKg === 0;
  const unit = record?.unit ?? 'lb';
  const weight = bodyweight ? 0 : display(weightKg, unit);
  return {
    reps: entry.reps ?? 0,
    weight,
    unit,
    weightKg,
    bodyweight,
  };
}

function removedItem(sessionId: string, record: ChatEntryRecord): LoggedItem {
  return {
    entryId: null,
    exercise: record.exerciseName,
    exerciseId: record.exerciseId,
    sessionId,
    newExercise: record.newExercise,
    sets: record.sets.map((set) => ({
      reps: set.reps,
      weight: record.bodyweight ? 0 : display(set.weightKg, record.unit),
      unit: record.unit,
      weightKg: set.weightKg,
      bodyweight: record.bodyweight,
    })),
  };
}

function applyResolved(
  session: Session,
  exercises: ResolvedExercise[],
  options: { ids: () => string; dryRun?: boolean; nowIso: string },
):
  | { ok: true; session: Session; logged: LoggedItem[] }
  | { ok: false; needsClarification: string } {
  const next = structuredClone(session) as SessionWithChat;
  const logged: LoggedItem[] = [];
  const state = chatState(next);
  for (const exercise of exercises) {
    if (exercise.sets.length > 30) {
      return {
        ok: false,
        needsClarification: `${exercise.name} has more than 30 sets. I didn't log any of that message.`,
      };
    }
    const entryId = options.dryRun ? null : options.ids();
    const existingIndex = next.exercises.findIndex((item) => item.id === exercise.id);
    if (existingIndex < 0 && next.exercises.length >= 30) {
      return {
        ok: false,
        needsClarification:
          "Today's session already has 30 exercises, so I didn't log that message.",
      };
    }
    const createdExercise = existingIndex < 0;
    const target = createdExercise
      ? newLoggedExercise(exercise)
      : {
          ...next.exercises[existingIndex],
          entries: next.exercises[existingIndex].entries.map((entry) => ({
            ...entry,
          })),
        };
    const changes: ChatSetChange[] = [];
    let cursor = 0;
    for (const set of exercise.sets) {
      while (cursor < target.entries.length && target.entries[cursor].completed) {
        cursor += 1;
      }
      const value: SetLog = {
        weightKg: set.weightKg,
        reps: set.reps,
        completed: true,
        ...(entryId ? { chatEntryId: entryId } : {}),
      };
      if (cursor < target.entries.length) {
        changes.push({
          index: cursor,
          reps: set.reps,
          weightKg: set.weightKg,
          previous: { ...target.entries[cursor] },
        });
        target.entries[cursor] = value;
        cursor += 1;
      } else if (target.entries.length < 30) {
        changes.push({
          index: target.entries.length,
          reps: set.reps,
          weightKg: set.weightKg,
          previous: null,
        });
        target.entries.push(value);
        cursor = target.entries.length;
      } else {
        return {
          ok: false,
          needsClarification: `${exercise.name} already has 30 sets. I didn't log any of that message.`,
        };
      }
    }
    if (target.sets > 10) target.sets = 10;
    if (target.sets < 1) target.sets = 1;
    if (createdExercise) next.exercises.push(target);
    else next.exercises[existingIndex] = target;
    const item: LoggedItem = {
      entryId,
      exercise: target.name,
      exerciseId: target.id,
      sessionId: next.id,
      newExercise: exercise.created,
      sets: exercise.sets.map((set) => ({
        reps: set.reps,
        weight: exercise.bodyweight ? 0 : set.weight,
        unit: exercise.unit,
        weightKg: set.weightKg,
        bodyweight: exercise.bodyweight,
      })),
    };
    logged.push(item);
    if (entryId) {
      state.entries[entryId] = {
        exerciseId: target.id,
        exerciseName: target.name,
        newExercise: exercise.created,
        createdExercise,
        unit: exercise.unit,
        bodyweight: exercise.bodyweight,
        sets: changes,
      };
    }
  }
  return { ok: true, session: withChatState(next, state), logged };
}

function newLoggedExercise(exercise: ResolvedExercise): LoggedExercise {
  const reps = exercise.sets.map((set) => set.reps);
  const low = Math.min(...reps);
  const high = Math.max(...reps);
  const min = Math.min(100, Math.max(1, low));
  const max = Math.min(100, Math.max(min, high));
  return {
    id: exercise.id,
    name: exercise.name,
    sets: Math.min(10, Math.max(1, exercise.sets.length)),
    min,
    max,
    entries: [],
  };
}

function withCompletion(session: Session, nowIso: string): Session {
  const done =
    session.exercises.length > 0 &&
    session.exercises.every((exercise) =>
      exercise.entries.every((entry) => entry.completed),
    );
  return { ...session, completedAt: done ? (session.completedAt ?? nowIso) : null };
}

function resolveDraft(
  draft: Draft,
  known: KnownExercise[],
): ResolvedExercise | { needsClarification: string } {
  const matched = matchExercise(draft.name, known);
  if (!matched.ok) return { needsClarification: matched.needsClarification };
  const bodyweightName = BODYWEIGHT.has(normalizeExerciseKey(matched.exercise.name));
  const bodyweight = draft.forcedBodyweight || (draft.load.kind !== 'weight' && bodyweightName);
  if (draft.load.kind === 'error') {
    return { needsClarification: draft.load.message };
  }
  if (!bodyweight && draft.load.kind !== 'weight') {
    return {
      needsClarification: `What weight did you use for ${matched.exercise.name} (${draft.reps.length}x${draft.reps[0]})? Include lb or kg.`,
    };
  }
  const unit: 'lb' | 'kg' =
    draft.load.kind === 'weight' && draft.load.unit ? draft.load.unit : 'lb';
  const assumedUnit = draft.load.kind === 'weight' && draft.load.unit === null;
  const weight = draft.load.kind === 'weight' ? draft.load.weight : 0;
  if (weight < 0 || weight > (unit === 'lb' ? 4409 : 2000)) {
    return {
      needsClarification: `That weight for ${matched.exercise.name} is outside what Chalkbook can store. I didn't log it.`,
    };
  }
  const weightKg = bodyweight ? 0 : roundKg(unit === 'lb' ? toKg(weight, 'lb') : weight);
  if (weightKg > 2000) {
    return {
      needsClarification: `That weight for ${matched.exercise.name} is outside what Chalkbook can store. I didn't log it.`,
    };
  }
  const id = (matched.exercise.id || exerciseId(matched.exercise.name)).slice(0, 100);
  return {
    id,
    name: matched.exercise.name,
    created: matched.created,
    bodyweight,
    unit,
    assumedUnit: assumedUnit && !bodyweight,
    sets: draft.reps.map((reps) => ({
      reps,
      weight: bodyweight ? 0 : weight,
      weightKg,
    })),
  };
}

function matchExercise(
  rawName: string,
  known: KnownExercise[],
):
  | { ok: true; exercise: KnownExercise; created: boolean }
  | { ok: false; needsClarification: string } {
  const key = normalizeExerciseKey(rawName);
  const displayName = presentName(rawName);
  if (!key || displayName.length > 80) {
    return {
      ok: false,
      needsClarification: `I couldn't read the exercise name in "${clip(rawName)}".`,
    };
  }
  const alias = ALIASES[key];
  if (alias) {
    return {
      ok: true,
      exercise: findByName(known, alias) ?? {
        id: exerciseId(alias),
        name: alias,
      },
      created: false,
    };
  }
  const exact = known.find((item) => normalizeExerciseKey(item.name) === key);
  if (exact) return { ok: true, exercise: exact, created: false };
  if (key.length >= 3) {
    const contained = known.filter((item) =>
      hasWord(normalizeExerciseKey(item.name), key),
    );
    if (contained.length === 1) return { ok: true, exercise: contained[0], created: false };
    if (contained.length > 1) {
      return { ok: false, needsClarification: clarify(displayName, contained) };
    }
  }
  if (key.length >= 5) {
    const ranked = known
      .map((item) => ({
        item,
        distance: levenshtein(key, normalizeExerciseKey(item.name)),
      }))
      .filter((item) => item.distance <= (key.length >= 8 ? 2 : 1))
      .sort((a, b) => a.distance - b.distance || a.item.name.localeCompare(b.item.name));
    if (ranked.length === 1 || (ranked.length > 1 && ranked[0].distance < ranked[1].distance)) {
      return { ok: true, exercise: ranked[0].item, created: false };
    }
    if (ranked.length > 1 && ranked[0].distance === ranked[1].distance) {
      return {
        ok: false,
        needsClarification: clarify(
          displayName,
          ranked.filter((item) => item.distance === ranked[0].distance).map((item) => item.item),
        ),
      };
    }
  }
  if (key.length < 3) {
    return {
      ok: false,
      needsClarification: `I don't recognize "${displayName}". Which exercise was that?`,
    };
  }
  return {
    ok: true,
    exercise: { id: exerciseId(displayName), name: displayName },
    created: true,
  };
}

function findByName(known: KnownExercise[], name: string): KnownExercise | undefined {
  const key = normalizeExerciseKey(name);
  return known.find((item) => normalizeExerciseKey(item.name) === key);
}

function clarify(name: string, options: KnownExercise[]): string {
  const names = [...new Set(options.map((item) => item.name))].slice(0, 5);
  return `Which exercise did you mean by "${name}": ${names.join(', ')}?`;
}

function hasWord(haystack: string, needle: string): boolean {
  return ` ${haystack} `.includes(` ${needle} `);
}

function presentName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (/[A-Z]/.test(trimmed)) return trimmed;
  return trimmed.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + cost);
      previous = current;
    }
  }
  return row[b.length];
}

type Load =
  | { kind: 'unspecified' }
  | { kind: 'bodyweight' }
  | { kind: 'weight'; weight: number; unit: 'lb' | 'kg' | null }
  | { kind: 'error'; message: string };

type Draft = {
  name: string;
  reps: number[];
  load: Load;
  forcedBodyweight: boolean;
};

function parseClause(raw: string): Draft | { needsClarification: string } {
  const text = prepareClause(raw);
  if (!text) {
    return {
      needsClarification:
        'Tell me the exercise, sets, and reps. For example: bench 3x8 at 135.',
    };
  }
  const setsOf = text.match(
    new RegExp(
      `^(?<name>.*\\D)\\s+(?<sets>\\d+)\\s+sets?\\s+of\\s+(?<reps>\\d+)\\s*(?<tail>.*)$`,
      'i',
    ),
  );
  if (setsOf?.groups?.name.trim()) {
    return draftFrom(
      setsOf.groups.name,
      repeat(Number(setsOf.groups.sets), Number(setsOf.groups.reps)),
      parseLoad(setsOf.groups.tail),
    );
  }
  const product = text.match(
    new RegExp(
      `^(?<name>.+?)\\s+(?<a>\\d+(?:\\.\\d+)?)(?<unit>\\s*(?:${UNIT}))?\\s*[x×]\\s*(?<b>\\d+)(?<rest>(?:\\s*,\\s*\\d+)*)\\s*(?<tail>.*)$`,
      'i',
    ),
  );
  if (product?.groups && normalizeExerciseKey(product.groups.name)) {
    const built = fromProduct(product.groups);
    if (built) return built;
  }
  const leadingProduct = text.match(
    new RegExp(
      `^(?<a>\\d+)\\s*[x×]\\s*(?<b>\\d+)\\s+(?<name>.+?)(?:\\s+(?:at|@)\\s+(?<load>.+))?$`,
      'i',
    ),
  );
  if (
    leadingProduct?.groups &&
    Number(leadingProduct.groups.a) >= 1 &&
    Number(leadingProduct.groups.a) <= 30
  ) {
    return draftFrom(
      leadingProduct.groups.name,
      repeat(Number(leadingProduct.groups.a), Number(leadingProduct.groups.b)),
      parseLoad(leadingProduct.groups.load ?? ''),
    );
  }
  const repList = text.match(/^(.+?)\s+(\d+(?:\s*,\s*\d+)+)\s+(?:at|@)\s+(.+)$/i);
  if (repList) {
    return draftFrom(repList[1], repList[2].split(/\s*,\s*/).map(Number), parseLoad(repList[3]));
  }
  const leading = text.match(
    /^(\d+)\s+(?:(?:straight|unbroken|strict|perfect)\s+)?([a-z].+)$/i,
  );
  if (leading) {
    return draftFrom(leading[2], [Number(leading[1])], { kind: 'unspecified' });
  }
  const trailing = text.match(/^(.+?)\s+(\d+)\s*reps?$/i);
  if (trailing) return draftFrom(trailing[1], [Number(trailing[2])], { kind: 'unspecified' });
  const trailingBare = text.match(/^(.+?)\s+(\d+)$/i);
  if (trailingBare) {
    return draftFrom(trailingBare[1], [Number(trailingBare[2])], { kind: 'unspecified' });
  }
  return {
    needsClarification: `I couldn't read "${clip(text)}". Try "bench 3x8 at 135" or "50 push-ups".`,
  };
}

function fromProduct(groups: Record<string, string>): Draft | { needsClarification: string } | null {
  const magnitude = Number(groups.a);
  const reps = [Number(groups.b), ...splitReps(groups.rest)];
  const tail = groups.tail.trim();
  const unit = canonicalUnit(groups.unit);
  const hasAt = /^(?:at|@)\b/i.test(tail);
  // A comma list or an explicit unit is weight x reps. "at" after NxM is sets.
  // A bare first number above 12 ("225 x 5") is a weight; 12 and under ("4 x 10") is sets.
  const spacedList = groups.rest.trim().length > 0;
  if (hasAt) {
    if (!Number.isInteger(magnitude) || magnitude < 1 || magnitude > 30 || reps.length !== 1) {
      return null;
    }
    return draftFrom(groups.name, repeat(magnitude, reps[0]), parseLoad(tail));
  }
  if (spacedList && Number.isInteger(magnitude) && magnitude === reps.length && magnitude <= 30 && !unit) {
    return draftFrom(groups.name, reps, { kind: 'unspecified' });
  }
  if (spacedList || unit || !Number.isInteger(magnitude) || magnitude > 30) {
    if (!reps.every((rep) => Number.isInteger(rep))) return null;
    return draftFrom(groups.name, reps, {
      kind: 'weight',
      weight: magnitude,
      unit,
    });
  }
  const sets = magnitude;
  if (sets >= 1 && sets <= 12 && reps.length === 1) {
    return draftFrom(groups.name, repeat(sets, reps[0]), { kind: 'unspecified' });
  }
  return draftFrom(groups.name, reps, { kind: 'weight', weight: magnitude, unit });
}

function draftFrom(
  name: string,
  reps: number[],
  load: Load,
): Draft | { needsClarification: string } {
  const stripped = stripBodyweight(name);
  if (!normalizeExerciseKey(stripped.name)) {
    return {
      needsClarification: `I couldn't read "${clip(name)}". Try "bench 3x8 at 135" or "50 push-ups".`,
    };
  }
  if (
    reps.length < 1 ||
    reps.length > 30 ||
    reps.some((rep) => !Number.isInteger(rep) || rep < 1 || rep > 500)
  ) {
    return {
      needsClarification: `Reps for ${presentName(stripped.name)} need to be whole numbers from 1 to 500. I didn't log that.`,
    };
  }
  return {
    name: stripped.name,
    reps,
    load: stripped.forced ? { kind: 'bodyweight' } : load,
    forcedBodyweight: stripped.forced,
  };
}

function stripBodyweight(name: string): { name: string; forced: boolean } {
  const match = name.trim().match(/^(.*?)(?:\s+(?:body\s*weight|bodyweight|bw))$/i);
  if (match?.[1].trim()) return { name: match[1].trim(), forced: true };
  return { name: name.trim(), forced: false };
}

function splitReps(rest: string): number[] {
  const extra = rest.trim();
  if (!extra) return [];
  return extra
    .split(/\s*,\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(Number);
}

function repeat(sets: number, reps: number): number[] {
  return Array.from({ length: sets }, () => reps);
}

function parseLoad(raw: string | undefined): Load {
  let text = (raw ?? '').trim();
  if (!text) return { kind: 'unspecified' };
  text = text.replace(/^(?:at|@)\s*/i, '');
  if (/^(?:body\s*weight|bodyweight|bw)$/i.test(text)) return { kind: 'bodyweight' };
  const match = text.match(new RegExp(`^(\\d+(?:\\.\\d+)?)(?:\\s*(${UNIT}))?$`, 'i'));
  if (!match) {
    return {
      kind: 'error',
      message: `I couldn't read the weight "${clip(raw ?? '')}".`,
    };
  }
  return {
    kind: 'weight',
    weight: Number(match[1]),
    unit: match[2] ? canonicalUnit(match[2]) : null,
  };
}

function canonicalUnit(unit: string | undefined): 'lb' | 'kg' | null {
  if (!unit) return null;
  return /kg|kilo/i.test(unit) ? 'kg' : 'lb';
}

function prepareClause(raw: string): string {
  return raw
    .replace(/[.!?]+$/g, '')
    .replace(/^(?:please\s+)?(?:log|logged|i\s+did|i\s+hit|did|finished|completed)\s+/i, '')
    .replace(/:\s*(?=\d)/g, ' ')
    .replace(/(\d)\s*[*×]\s*(?=\d)/g, '$1x')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitClauses(text: string): string[] {
  const clauses: string[] = [];
  for (const line of text.split(/\n+/)) {
    for (const piece of line.split(/\s+(?:and|then|&|\+)\s+|[;]+/i)) {
      for (const bit of piece.split(/,\s*(?=[A-Za-z])/)) {
        const trimmed = bit.trim().replace(/^[,.\s]+|[,.\s]+$/g, '');
        if (trimmed) clauses.push(trimmed);
      }
    }
  }
  return clauses;
}

function cardioQuestion(text: string): string | null {
  const lifting = /\b(?:sets?|reps?)\b|\d\s*[x×*]\s*\d/i.test(text);
  if (lifting) return null;
  const movement =
    /\b(?:ran|run|running|jog(?:ged|ging)?|walk(?:ed|ing)?|cycl(?:e|ed|ing)|bik(?:e|ed|ing)|rode|swam|swim(?:ming)?|rowed|rowing)\b/i.test(
      text,
    );
  const amount =
    /\b\d+(?:\.\d+)?\s*(?:miles?|mi|km|kilometers?|meters?|minutes?|mins?|min|hours?|hrs?)\b/i.test(
      text,
    ) ||
    (/\b(?:ran|run|running|jog(?:ged)?)\b/i.test(text) && /\b\d+(?:\.\d+)?\s*k\b/i.test(text));
  if (!movement || !amount) return null;
  return `Chalkbook logs weight and reps, not distance or time, so I didn't log "${clip(text)}".`;
}

function describeExercise(exercise: { exercise: string; sets: LoggedSet[] }): string {
  const reps = exercise.sets.map((set) => set.reps);
  const first = exercise.sets[0];
  const sameReps = reps.every((rep) => rep === reps[0]);
  const sameLoad = exercise.sets.every(
    (set) =>
      set.bodyweight === first.bodyweight &&
      set.weight === first.weight &&
      set.unit === first.unit,
  );
  if (first.bodyweight && exercise.sets.length === 1) return `${reps[0]} ${exercise.exercise}`;
  if (first.bodyweight && sameReps) {
    return `${exercise.exercise} ${exercise.sets.length}x${reps[0]}`;
  }
  if (!first.bodyweight && sameLoad && sameReps) {
    return `${exercise.exercise} ${exercise.sets.length}x${reps[0]} at ${formatWeight(first.weight)} ${first.unit}`;
  }
  if (!first.bodyweight && sameLoad) {
    return `${exercise.exercise} ${reps.join(', ')} at ${formatWeight(first.weight)} ${first.unit}`;
  }
  return `${exercise.exercise} ${exercise.sets
    .map((set) =>
      set.bodyweight
        ? String(set.reps)
        : `${set.reps} at ${formatWeight(set.weight)} ${set.unit}`,
    )
    .join(', ')}`;
}

function formatWeight(weight: number): string {
  return Number.isInteger(weight) ? String(weight) : String(Math.round(weight * 10) / 10);
}

function roundKg(weightKg: number): number {
  return Math.round(weightKg * 10000) / 10000;
}

function clip(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}
