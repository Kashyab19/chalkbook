// Chat logging reuses fitness.workout_sessions. These statements stay parameterized.
// Idempotency receipts go in the existing fitness.sync_operations table, so no
// new migration is required.

export const ownerByUsernameSql = `
SELECT id FROM identity.accounts
WHERE username = $1 AND NOT disabled`;

export const soleOwnerSql = `
SELECT id FROM identity.accounts
WHERE NOT disabled
ORDER BY created_at`;

export const lockOwnerSql = `
SELECT id FROM identity.accounts
WHERE id = $1::uuid
FOR UPDATE`;

export const operationExistsSql = `
SELECT id FROM fitness.sync_operations
WHERE owner_id = $1::uuid AND id = $2::uuid`;

export const upsertSessionSql = `
INSERT INTO fitness.workout_sessions(owner_id, id, date, data)
VALUES ($1::uuid, $2, $3::date, $4::jsonb)
ON CONFLICT(owner_id, id) DO UPDATE
SET data = excluded.data, date = excluded.date, updated_at = now()`;

export const insertOperationSql = `
INSERT INTO fitness.sync_operations(owner_id, id)
VALUES ($1::uuid, $2::uuid)
ON CONFLICT DO NOTHING`;

export const deleteSessionSql = `
DELETE FROM fitness.workout_sessions
WHERE owner_id = $1::uuid AND id = $2`;
