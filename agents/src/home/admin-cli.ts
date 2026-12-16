/**
 * LingLang Home account administration (invoked by `linglang-admin`, which
 * supplies DATABASE_URL and the password on stdin — never argv).
 *
 *   create-owner   <username>   first owner; refuses once any login exists
 *   create-user    <username> [--owner]
 *   reset-password <username>   also revokes that user's sessions
 *   list-users
 */
import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { HouseholdAuth, passwordProblem } from '../lib/household-auth.js';
import { createUser, hashPassword, setPassword } from '../lib/user-auth.js';

const exec = (q: any) => db.execute(q) as any;

async function readPassword(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}
const idFor = (username: string) =>
  username.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

async function main(): Promise<number> {
  const [command, username, ...flags] = process.argv.slice(2);
  if (command === 'list-users') {
    const rows = await db.execute(sql`SELECT id, username, role, password_hash IS NOT NULL AS can_login, created_at FROM users ORDER BY created_at`);
    for (const r of rows as any[]) console.log(`${r.id}\t${r.username ?? ''}\t${r.role}\t${r.can_login ? 'login' : 'no-login'}`);
    return 0;
  }
  if (!['create-owner', 'create-user', 'reset-password'].includes(command ?? '') || !username) {
    console.error('usage: linglang-admin create-owner|create-user|reset-password <username> | list-users');
    return 2;
  }
  const id = idFor(username);
  if (!id) {
    console.error('username must contain letters or digits');
    return 2;
  }
  const password = await readPassword();
  const problem = passwordProblem(password);
  if (problem) {
    console.error(problem);
    return 2;
  }
  if (command === 'reset-password') {
    const target = (await db.execute(sql`SELECT id FROM users WHERE id = ${id} OR LOWER(username) = LOWER(${username}) LIMIT 1`)) as any[];
    if (!target[0] || !(await setPassword(String(target[0].id), password))) {
      console.error(`no such user: ${username}`);
      return 1;
    }
    await db.execute(sql`DELETE FROM dashboard_sessions WHERE user_id = ${String(target[0].id)}`);
    console.log(`password reset for ${target[0].id}; existing sessions revoked`);
    return 0;
  }
  if (command === 'create-owner') {
    const household = new HouseholdAuth(exec);
    const created = await household.setupOwner(
      (fn) => db.transaction((tx) => fn((q) => tx.execute(q) as any)) as any,
      async (tx) => {
        const hash = await hashPassword(password);
        await tx(sql`INSERT INTO users (id, username, password_hash, native_language, role)
          VALUES (${id}, ${username}, ${hash}, 'en', 'owner')`);
      },
    );
    if (!created) {
      console.error('an account already exists; use create-user --owner instead');
      return 1;
    }
    console.log(`owner ${id} created`);
    return 0;
  }
  const exists = (await db.execute(sql`SELECT 1 FROM users WHERE id = ${id} OR LOWER(username) = LOWER(${username})`)) as any[];
  if (exists.length) {
    console.error(`user ${username} already exists`);
    return 1;
  }
  await createUser({ id, username, password, role: flags.includes('--owner') ? 'owner' : 'member' });
  console.log(`user ${id} created (${flags.includes('--owner') ? 'owner' : 'member'})`);
  return 0;
}

main()
  .then(async (code) => {
    await (db as any).$client.end({ timeout: 2 });
    process.exit(code);
  })
  .catch(async (error) => {
    console.error(String(error));
    await (db as any).$client.end({ timeout: 2 }).catch(() => {});
    process.exit(1);
  });
