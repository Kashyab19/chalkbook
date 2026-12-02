import type { ChatRepository, ChatTx } from '../lib/chat-log-service';
import {
  deleteSessionSql,
  insertOperationSql,
  lockOwnerSql,
  operationExistsSql,
  ownerByUsernameSql,
  soleOwnerSql,
  upsertSessionSql,
} from '../lib/chat-log-sql';
import { readNotebookWith, type SqlQuery } from '../lib/notebook-round-trips';
import { validSession } from '../lib/operations';
import { database, transaction } from './postgres';

const noAccount = {
  ok: false as const,
  status: 503,
  error: 'No account is available for chat logging.',
};
const unknownOwner = {
  ok: false as const,
  status: 503,
  error: 'CHALKBOOK_LOG_OWNER does not match an account.',
};
const manyAccounts = {
  ok: false as const,
  status: 409,
  error:
    'More than one account exists. Set CHALKBOOK_LOG_OWNER to the account username.',
};

export function createChatRepository(): ChatRepository {
  return {
    async resolveOwner(username) {
      const pool = database();
      if (username) {
        const result = await pool.query(ownerByUsernameSql, [username]);
        const id = result.rows[0]?.id;
        if (result.rowCount !== 1 || id === undefined) return unknownOwner;
        return { ok: true, id: String(id) };
      }
      const result = await pool.query(soleOwnerSql);
      const sole = result.rows[0]?.id;
      if (result.rowCount === 1 && sole !== undefined) return { ok: true, id: String(sole) };
      if (!result.rowCount) return noAccount;
      return manyAccounts;
    },
    transaction(ownerId, work) {
      return transaction(async (client) => {
        const query: SqlQuery = async (text, values) => {
          const result = await client.query(
            text,
            values === undefined ? undefined : [...values],
          );
          return { rows: result.rows, rowCount: result.rowCount };
        };
        await query(lockOwnerSql, [ownerId]);
        const tx: ChatTx = {
          read: () => readNotebookWith(query, ownerId),
          hasOperation: async (id) => {
            const result = await query(operationExistsSql, [ownerId, id]);
            return result.rows.length > 0;
          },
          saveSession: async (session, operationId) => {
            if (!validSession(session)) throw Error('Invalid session');
            await query(upsertSessionSql, [
              ownerId,
              session.id,
              session.date,
              JSON.stringify(session),
            ]);
            if (operationId) await query(insertOperationSql, [ownerId, operationId]);
          },
          deleteSession: async (id) => {
            await query(deleteSessionSql, [ownerId, id]);
          },
        };
        return work(tx);
      });
    },
  };
}
