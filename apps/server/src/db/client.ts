import { KERNEL_SCHEMA } from '@autologger/kernel';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../env.ts';
import { setupKernel } from '../kernel.ts';
import * as schema from './schema.ts';

export const sqlClient = postgres(env.databaseUrl, {
  max: 10,
  onnotice: () => {},
  // Kernel tables live in their own schema; raw SQL names them unqualified.
  connection: { search_path: `public, ${KERNEL_SCHEMA}` },
});

export const db = drizzle(sqlClient, { schema, casing: 'snake_case' });

export type Db = typeof db;
/** A transaction handle; ops always run inside one. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

setupKernel(db, sqlClient);

export { schema };
