import type { ConstitutionRow, DecisionDelegationRow, DecisionRow, DelegationRow, EffectiveVote, Env, Tally } from './types';
import { addActivity } from './db';
import { nowIso } from './utils';

export async function getConstitution(env: Env, organizationId: number): Promise<ConstitutionRow> {
  const row = await env.DB.prepare('SELECT * FROM constitutions WHERE organization_id=?')
    .bind(organizationId).first<ConstitutionRow>();
  if (!row) throw new Error('Constitution not found');
  return row;
}

export function enactThreshold(c: ConstitutionRow, n: number): number {
  if (n <= 0) return 1;
  if (c.enact_mode === 'MAJORITY') return Math.floor(n / 2) + 1;
  if (c.enact_mode === 'TWO_THIRDS') return Math.max(1, Math.ceil((2 * n) / 3));
  return Math.max(1, Math.ceil(Number(c.enact_fraction) * n));
}

export function revokeThreshold(c: ConstitutionRow, n: number): number {
  return n <= 0 ? 1 : Math.max(1, Math.ceil(Number(c.revoke_fraction) * n));
}

export function endorsementThreshold(c: ConstitutionRow, n: number): number {
  if (!c.endorsements_enabled) return 0;
  if (n < Number(c.endorsement_bypass_under)) return 0;
  return Math.max(Number(c.endorsement_min), Math.ceil(Number(c.endorsement_fraction) * n));
}

export async function eligibleUserIds(env: Env, decision: Pick<DecisionRow, 'organization_id' | 'space_id'>): Promise<number[]> {
  if (decision.space_id == null) {
    const { results } = await env.DB.prepare(
      'SELECT user_id FROM organization_members WHERE organization_id=? AND active=1 ORDER BY user_id',
    ).bind(decision.organization_id).all<{ user_id: number }>();
    return results.map(r => Number(r.user_id));
  }
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE descendants(id) AS (
       SELECT id FROM spaces WHERE id=? AND organization_id=?
       UNION ALL
       SELECT s.id FROM spaces s JOIN descendants d ON s.parent_id=d.id
       WHERE s.organization_id=?
     )
     SELECT DISTINCT sm.user_id
     FROM space_members sm
     JOIN descendants d ON d.id=sm.space_id
     JOIN organization_members om ON om.user_id=sm.user_id AND om.organization_id=? AND om.active=1
     ORDER BY sm.user_id`,
  ).bind(decision.space_id, decision.organization_id, decision.organization_id, decision.organization_id)
    .all<{ user_id: number }>();
  return results.map(r => Number(r.user_id));
}

function delegationKey(scope: string, spaceId: number | null, topicId: number | null): string {
  return `${scope}:${spaceId ?? '-'}:${topicId ?? '-'}`;
}

function matchingDelegation(
  decisionDelegationsByFrom: Map<number, DecisionDelegationRow>,
  delegationsByFrom: Map<number, Map<string, DelegationRow>>,
  currentUserId: number,
  decision: DecisionRow,
): { to_user_id: number } | null {
  const specific = decisionDelegationsByFrom.get(currentUserId);
  if (specific) return specific;
  const mine = delegationsByFrom.get(currentUserId);
  if (!mine) return null;
  const candidates: string[] = [];
  if (decision.space_id != null && decision.topic_id != null) candidates.push(delegationKey('SPACE_TOPIC', decision.space_id, decision.topic_id));
  if (decision.topic_id != null) candidates.push(delegationKey('TOPIC', null, decision.topic_id));
  if (decision.space_id != null) candidates.push(delegationKey('SPACE', decision.space_id, null));
  candidates.push(delegationKey('ORG', null, null));
  for (const key of candidates) {
    const found = mine.get(key);
    if (found) return found;
  }
  return null;
}

export async function computeDecision(env: Env, decision: DecisionRow): Promise<Tally> {
  const eligible = await eligibleUserIds(env, decision);
  const eligibleSet = new Set(eligible);
  const constitution = await getConstitution(env, decision.organization_id);

  const { results: voteRows } = await env.DB.prepare(
    'SELECT user_id,position,reason FROM direct_votes WHERE decision_id=?',
  ).bind(decision.id).all<{ user_id: number; position: 'SUPPORT' | 'OPPOSE'; reason: string }>();
  const direct = new Map<number, { position: 'SUPPORT' | 'OPPOSE'; reason: string }>();
  for (const row of voteRows) direct.set(Number(row.user_id), { position: row.position, reason: row.reason || '' });

  const { results: decisionDelegationRows } = await env.DB.prepare(
    'SELECT * FROM decision_delegations WHERE decision_id=? AND active=1 ORDER BY id DESC',
  ).bind(decision.id).all<DecisionDelegationRow>();
  const decisionByFrom = new Map<number, DecisionDelegationRow>();
  for (const row of decisionDelegationRows) {
    const from = Number(row.from_user_id);
    if (!decisionByFrom.has(from)) decisionByFrom.set(from, { ...row, id: Number(row.id), decision_id: Number(row.decision_id), from_user_id: from, to_user_id: Number(row.to_user_id) });
  }

  const { results: delegationRows } = await env.DB.prepare(
    'SELECT * FROM delegations WHERE organization_id=? AND active=1 ORDER BY id DESC',
  ).bind(decision.organization_id).all<DelegationRow>();
  const byFrom = new Map<number, Map<string, DelegationRow>>();
  for (const row of delegationRows) {
    const from = Number(row.from_user_id);
    if (!byFrom.has(from)) byFrom.set(from, new Map());
    const map = byFrom.get(from)!;
    const key = delegationKey(row.scope_type, row.space_id == null ? null : Number(row.space_id), row.topic_id == null ? null : Number(row.topic_id));
    if (!map.has(key)) map.set(key, { ...row, id: Number(row.id), from_user_id: from, to_user_id: Number(row.to_user_id) });
  }

  const effective: EffectiveVote[] = [];
  for (const origin of eligible) {
    let current = origin;
    const path = [origin];
    const visited = new Set<number>();
    while (true) {
      const vote = direct.get(current);
      if (vote) {
        effective.push({
          origin_user_id: origin,
          position: vote.position,
          endpoint_user_id: current,
          path: [...path],
          kind: current === origin ? 'DIRECT' : 'DELEGATED',
          reason: vote.reason,
        });
        break;
      }
      if (visited.has(current)) {
        effective.push({ origin_user_id: origin, position: 'NONE', endpoint_user_id: null, path: [...path], kind: 'CYCLE', reason: '' });
        break;
      }
      visited.add(current);
      const delegation = matchingDelegation(decisionByFrom, byFrom, current, decision);
      if (!delegation) {
        effective.push({ origin_user_id: origin, position: 'NONE', endpoint_user_id: null, path: [...path], kind: 'NONE', reason: '' });
        break;
      }
      current = Number(delegation.to_user_id);
      path.push(current);
      if (!eligibleSet.has(current)) {
        effective.push({ origin_user_id: origin, position: 'NONE', endpoint_user_id: null, path: [...path], kind: 'INELIGIBLE_DELEGATE', reason: '' });
        break;
      }
      if (visited.has(current)) {
        effective.push({ origin_user_id: origin, position: 'NONE', endpoint_user_id: null, path: [...path], kind: 'CYCLE', reason: '' });
        break;
      }
    }
  }

  const support = effective.filter(v => v.position === 'SUPPORT').length;
  const oppose = effective.filter(v => v.position === 'OPPOSE').length;
  return {
    eligible: eligible.length,
    enact_threshold: enactThreshold(constitution, eligible.length),
    revoke_threshold: revokeThreshold(constitution, eligible.length),
    support,
    oppose,
    none: eligible.length - support - oppose,
    effective_votes: effective,
  };
}

function due(decision: DecisionRow): boolean {
  return decision.decision_type === 'ONE_TIME' && Boolean(decision.effective_at) && new Date(decision.effective_at!).getTime() <= Date.now();
}

function desiredStatus(decision: DecisionRow, tally: Tally): DecisionRow['status'] {
  const current = decision.status;
  if (current === 'ENDORSEMENT' || ['COMPLETED', 'EXPIRED', 'CANCELLED'].includes(current)) return current;
  if (due(decision)) {
    if (current === 'ACTIVE' || current === 'AT_RISK') return 'COMPLETED';
    if (current === 'PROPOSED') return 'EXPIRED';
    if (current === 'REVOKED') return 'CANCELLED';
  }
  if (current === 'ACTIVE' || current === 'AT_RISK') {
    if (tally.oppose >= tally.revoke_threshold) return 'REVOKED';
    if (tally.support >= tally.enact_threshold) return 'ACTIVE';
    return 'AT_RISK';
  }
  if (current === 'REVOKED') return tally.support >= tally.enact_threshold ? 'ACTIVE' : 'REVOKED';
  if (tally.support >= tally.enact_threshold) return 'ACTIVE';
  if (decision.ever_activated && tally.oppose >= tally.revoke_threshold) return 'REVOKED';
  return 'PROPOSED';
}

export async function outputTally(env: Env, decision: DecisionRow): Promise<Tally> {
  if (['COMPLETED', 'EXPIRED', 'CANCELLED'].includes(decision.status)) {
    const snap = await env.DB.prepare('SELECT tally_json FROM decision_snapshots WHERE decision_id=?')
      .bind(decision.id).first<{ tally_json: string }>();
    if (snap) return JSON.parse(snap.tally_json) as Tally;
  }
  return await computeDecision(env, decision);
}

export async function recalcDecision(env: Env, decisionId: number, actorId: number | null = null, cause = 'recalculation') {
  let d = await env.DB.prepare('SELECT * FROM decisions WHERE id=?').bind(decisionId).first<DecisionRow>();
  if (!d) return;

  if (d.status === 'ENDORSEMENT') {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM endorsements WHERE decision_id=?').bind(decisionId).first<{ n: number }>();
    const count = Number(row?.n || 0);
    if (count < Number(d.endorsement_threshold)) return;
    const ts = nowIso();
    await env.DB.prepare("UPDATE decisions SET status='PROPOSED',voting_started_at=?,updated_at=? WHERE id=?")
      .bind(ts, ts, decisionId).run();
    await addActivity(env, 'ENDORSEMENT_THRESHOLD_REACHED', {
      organizationId: d.organization_id, actorId, decisionId,
      payload: { endorsements: count, threshold: d.endorsement_threshold },
    });
    d = await env.DB.prepare('SELECT * FROM decisions WHERE id=?').bind(decisionId).first<DecisionRow>();
    if (!d) return;
  }

  const tally = await computeDecision(env, d);
  const next = desiredStatus(d, tally);
  if (next === d.status) return;
  const ts = nowIso();
  const ever = d.ever_activated || next === 'ACTIVE' ? 1 : 0;
  const finalized = ['COMPLETED', 'EXPIRED', 'CANCELLED'].includes(next) ? ts : d.finalized_at;
  if (['COMPLETED', 'EXPIRED', 'CANCELLED'].includes(next)) {
    await env.DB.prepare(
      `INSERT INTO decision_snapshots(decision_id,captured_at,tally_json) VALUES(?,?,?)
       ON CONFLICT(decision_id) DO UPDATE SET captured_at=excluded.captured_at,tally_json=excluded.tally_json`,
    ).bind(decisionId, ts, JSON.stringify(tally)).run();
  }
  await env.DB.prepare('UPDATE decisions SET status=?,ever_activated=?,finalized_at=?,updated_at=? WHERE id=?')
    .bind(next, ever, finalized, ts, decisionId).run();
  await addActivity(env, 'STATUS_CHANGED', {
    organizationId: d.organization_id, actorId, decisionId,
    payload: {
      from: d.status, to: next, support: tally.support, oppose: tally.oppose, none: tally.none,
      enact_threshold: tally.enact_threshold, revoke_threshold: tally.revoke_threshold, cause,
    },
  });
}

export async function recalcOrganization(env: Env, organizationId?: number, cause = 'periodic recalculation') {
  const statement = organizationId == null
    ? env.DB.prepare('SELECT id FROM decisions')
    : env.DB.prepare('SELECT id FROM decisions WHERE organization_id=?').bind(organizationId);
  const { results } = await statement.all<{ id: number }>();
  for (const row of results) await recalcDecision(env, Number(row.id), null, cause);
}
