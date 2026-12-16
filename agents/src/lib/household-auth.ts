/**
 * Household auth for LingLang Home (SPEC §5). Also used by hosted.
 *
 * - Roles: users.role is 'owner' | 'member'. isAdmin() replaces every
 *   hardcoded `=== 'will'` check; hosted keeps Will as admin via
 *   drizzle/0032_users_role.sql, which sets his row to 'owner'.
 * - Signup policy: LINGLANG_SIGNUP=open|invite|closed. Unset = 'open', the
 *   hosted behaviour. Home's compose file sets 'invite'.
 * - First run: with no password-bearing users, /api/setup creates the owner.
 *   A transaction-scoped advisory lock serialises concurrent setup calls.
 * - Invites: one-time tokens; only the SHA-256 digest is stored.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';

type Execute = (query: SQL) => PromiseLike<readonly Record<string, unknown>[]>;
export type SignupPolicy = 'open' | 'invite' | 'closed';
export type Role = 'owner' | 'member';

export function signupPolicy(env: NodeJS.ProcessEnv = process.env): SignupPolicy {
  const v = env.LINGLANG_SIGNUP ?? 'open';
  if (v !== 'open' && v !== 'invite' && v !== 'closed')
    throw Error('LINGLANG_SIGNUP must be open, invite or closed');
  return v;
}

/** Minimum password length. Hosted historically allowed 4; Home sets 8. */
export function minPasswordLength(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.LINGLANG_MIN_PASSWORD_LENGTH ?? 4);
  return Number.isInteger(n) && n >= 4 && n <= 128 ? n : 4;
}

export function passwordProblem(password: unknown, env: NodeJS.ProcessEnv = process.env): string | null {
  const min = minPasswordLength(env);
  if (typeof password !== 'string' || password.length < min)
    return `password must be at least ${min} characters`;
  if (password.length > 1024) return 'password is too long';
  return null;
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const ROLE_TTL_MS = 10_000;

export class HouseholdAuth {
  private roles = new Map<string, { role: Role; at: number }>();
  constructor(private execute: Execute, private now = () => Date.now()) {}

  async roleOf(userId: string): Promise<Role> {
    const hit = this.roles.get(userId);
    if (hit && this.now() - hit.at < ROLE_TTL_MS) return hit.role;
    const rows = await this.execute(sql`SELECT role FROM users WHERE id=${userId}`);
    const role: Role = rows[0]?.role === 'owner' ? 'owner' : 'member';
    this.roles.set(userId, { role, at: this.now() });
    return role;
  }
  invalidate(userId?: string) {
    if (userId) this.roles.delete(userId);
    else this.roles.clear();
  }
  async isAdmin(userId: string | undefined | null): Promise<boolean> {
    if (!userId) return false;
    return (await this.roleOf(userId)) === 'owner';
  }

  /** True until an account that can log in exists. */
  async needsSetup(): Promise<boolean> {
    const rows = await this.execute(
      sql`SELECT EXISTS(SELECT 1 FROM users WHERE password_hash IS NOT NULL) AS any`,
    );
    return rows[0]?.any !== true;
  }

  /**
   * Run `create` only when no login-capable user exists, under an advisory
   * lock so two concurrent first-run requests cannot both create an owner.
   * `create` receives the transaction-bound executor and must insert the
   * owner row with role='owner'.
   */
  async setupOwner(
    transaction: <T>(fn: (tx: Execute) => Promise<T>) => Promise<T>,
    create: (tx: Execute) => Promise<void>,
  ): Promise<boolean> {
    const created = await transaction(async (tx) => {
      await tx(sql`SELECT pg_advisory_xact_lock(hashtext('linglang-home-setup'))`);
      const rows = await tx(sql`SELECT EXISTS(SELECT 1 FROM users WHERE password_hash IS NOT NULL) AS any`);
      if (rows[0]?.any === true) return false;
      await create(tx);
      return true;
    });
    this.invalidate();
    return created;
  }

  async createInvite(createdBy: string, ttlHours = 72): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(24).toString('base64url');
    const hours = Math.min(Math.max(1, Math.floor(ttlHours)), 24 * 30);
    const rows = await this.execute(sql`INSERT INTO household_invites(token_hash, created_by, expires_at)
      VALUES (${digest(token)}, ${createdBy}, NOW() + make_interval(hours => ${hours}))
      RETURNING expires_at`);
    return { token, expiresAt: new Date(String(rows[0]!.expires_at)).toISOString() };
  }

  async inviteValid(token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) return false;
    const rows = await this.execute(sql`SELECT 1 FROM household_invites
      WHERE token_hash=${digest(token)} AND used_at IS NULL AND expires_at > NOW()`);
    return rows.length > 0;
  }

  /**
   * Consume an invite atomically, inside the transaction that creates the
   * user. Returns false when the token is unknown, used or expired.
   */
  async consumeInvite(tx: Execute, token: unknown, userId: string): Promise<boolean> {
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) return false;
    const rows = await tx(sql`UPDATE household_invites SET used_by=${userId}, used_at=NOW()
      WHERE token_hash=${digest(token)} AND used_at IS NULL AND expires_at > NOW()
      RETURNING token_hash`);
    return rows.length > 0;
  }

  async listInvites(): Promise<Record<string, unknown>[]> {
    return [
      ...(await this.execute(sql`SELECT created_by, created_at, expires_at, used_by, used_at
        FROM household_invites ORDER BY created_at DESC LIMIT 50`)),
    ];
  }
}
