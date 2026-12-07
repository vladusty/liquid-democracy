import type { Env } from './types';
import { nowIso } from './utils';

export async function isOrgMember(env: Env, organizationId: number, userId: number): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 AS ok FROM organization_members WHERE organization_id=? AND user_id=? AND active=1',
  ).bind(organizationId, userId).first<{ ok: number }>();
  return Boolean(row);
}

export async function requireMembership(env: Env, organizationId: number, userId: number): Promise<void> {
  if (!await isOrgMember(env, organizationId, userId)) throw new Error('You are not a member of this organization');
}

export async function addActivity(
  env: Env,
  kind: string,
  opts: { organizationId?: number | null; actorId?: number | null; decisionId?: number | null; payload?: unknown } = {},
): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO activity(organization_id,created_at,actor_id,decision_id,kind,payload) VALUES(?,?,?,?,?,?)',
  ).bind(
    opts.organizationId ?? null,
    nowIso(),
    opts.actorId ?? null,
    opts.decisionId ?? null,
    kind,
    JSON.stringify(opts.payload ?? {}),
  ).run();
}

export async function activeUsers(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT id,name,CASE WHEN pin_hash IS NOT NULL AND pin_hash!='' THEN 1 ELSE 0 END AS has_pin
     FROM users WHERE active=1 ORDER BY name`,
  ).all<Record<string, unknown>>();
  return results;
}
