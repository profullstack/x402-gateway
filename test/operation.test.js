import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { memoryOperationStore, sqlOperationStore } from '../src/index.js';
import { operationSuite } from './operation-suite.js';

operationSuite('memory store', async () => memoryOperationStore());

// The same suite against a real Postgres: X402_TEST_DB=postgres://... npm test
const url = process.env.X402_TEST_DB;
if (url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 12, allowExitOnIdle: true });
  operationSuite('Postgres', async () => {
    const table = `x402_ops_${randomUUID().replaceAll('-', '')}`;
    const store = sqlOperationStore(async (text, params) => (await pool.query(text, params)).rows, { table });
    await pool.query(store.schema.replace('create table', 'create unlogged table'));
    return store;
  });
} else {
  describe('a priced operation (Postgres)', () => it('needs X402_TEST_DB', { skip: true }, () => {}));
}
