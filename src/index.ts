import type { ConstitutionRow, DecisionRow, Env, PresetConfig } from './types';
import { PRESETS } from './types';
import { issueDeviceToken, makePinRecord, requireUserAuth, verifyPin } from './auth';
import { addActivity, requireMembership } from './db';
import {
  eligibleUserIds, endorsementThreshold, getConstitution, recalcDecision, recalcOrganization,
} from './governance';
import { serializeState } from './state';
import { clampFraction, json, nowIso, optionalInt, readJson, safeError, toInt } from './utils';

async function userExists(env: Env, userId: number): Promise<boolean> {
  return Boolean(await env.DB.prepare('SELECT 1 AS ok FROM users WHERE id=? AND active=1').bind(userId).first());
}

async function organizationExists(env: Env, organizationId: number): Promise<boolean> {
  return Boolean(await env.DB.prepare('SELECT 1 AS ok FROM organizations WHERE id=?').bind(organizationId).first());
}

async function scopedState(env: Env, organizationId: number | null) {
  if (organizationId != null) await recalcOrganization(env, organizationId, 'state refresh');
  return await serializeState(env, organizationId);
}

async function createUser(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const name = String(data.name ?? '').trim();
  if (!name) throw new Error('Name is required');
  const pin = await makePinRecord(data.pin);
  const ts = nowIso();
  const result = await env.DB.prepare(
    'INSERT INTO users(name,pin_salt,pin_hash,pin_iterations,created_at) VALUES(?,?,?,?,?)',
  ).bind(name, pin.pinSalt, pin.pinHash, pin.pinIterations, ts).run();
  const id = Number(result.meta.last_row_id);
  const deviceToken = await issueDeviceToken(env, id);
  await addActivity(env, 'USER_CREATED', { actorId: id, payload: { name } });
  return json({ ok: true, id, device_token: deviceToken, state: await scopedState(env, null) }, 201);
}

async function unlockPin(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const userId = toInt(data.user_id, 'user_id');
  const user = await env.DB.prepare(
    'SELECT id,pin_salt,pin_hash,pin_iterations FROM users WHERE id=? AND active=1',
  ).bind(userId).first<{ id: number; pin_salt: string | null; pin_hash: string | null; pin_iterations: number | null }>();
  if (!user) throw new Error('Profile not found');
  if (!await verifyPin(data.pin, user.pin_salt, user.pin_hash, user.pin_iterations)) throw new Error('Incorrect PIN');
  const deviceToken = await issueDeviceToken(env, userId);
  return json({ ok: true, user_id: userId, device_token: deviceToken });
}

function customPreset(base: PresetConfig, data: Record<string, unknown>): PresetConfig {
  const cfg = { ...base };
  cfg.endorsements_enabled = data.endorsements_enabled ? 1 : 0;
  cfg.endorsement_fraction = clampFraction(data.endorsement_fraction, 'endorsement_fraction', cfg.endorsement_fraction);
  const min = data.endorsement_min == null ? cfg.endorsement_min : Number(data.endorsement_min);
  const bypass = data.endorsement_bypass_under == null ? cfg.endorsement_bypass_under : Number(data.endorsement_bypass_under);
  if (!Number.isInteger(min) || min < 1) throw new Error('endorsement_min must be a positive integer');
  if (!Number.isInteger(bypass) || bypass < 1) throw new Error('endorsement_bypass_under must be a positive integer');
  cfg.endorsement_min = min;
  cfg.endorsement_bypass_under = bypass;
  const mode = String(data.enact_mode ?? cfg.enact_mode);
  if (!['MAJORITY', 'TWO_THIRDS', 'FRACTION'].includes(mode)) throw new Error('Invalid enact_mode');
  cfg.enact_mode = mode as PresetConfig['enact_mode'];
  cfg.enact_fraction = clampFraction(data.enact_fraction, 'enact_fraction', cfg.enact_fraction);
  cfg.revoke_fraction = clampFraction(data.revoke_fraction, 'revoke_fraction', cfg.revoke_fraction);
  return cfg;
}

async function createOrganization(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const actorId = toInt(data.actor_id, 'actor_id');
  await requireUserAuth(request, env, actorId);
  const name = String(data.name ?? '').trim();
  if (!name) throw new Error('Organization name is required');
  const preset = String(data.preset ?? 'CUSTOM').toUpperCase();
  if (!(preset in PRESETS)) throw new Error('Unknown preset');
  const cfg = preset === 'CUSTOM' ? customPreset(PRESETS.CUSTOM, data) : { ...PRESETS[preset] };
  const ts = nowIso();
  const inserted = await env.DB.prepare(
    'INSERT INTO organizations(name,organization_type,preset,created_by,created_at) VALUES(?,?,?,?,?)',
  ).bind(name, cfg.organization_type, preset, actorId, ts).run();
  const organizationId = Number(inserted.meta.last_row_id);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO organization_members(organization_id,user_id,active,joined_at) VALUES(?,?,1,?)')
      .bind(organizationId, actorId, ts),
    env.DB.prepare(
      `INSERT INTO constitutions(
        organization_id,open_votes,transitive_delegation,standing_enabled,one_time_enabled,
        endorsements_enabled,endorsement_fraction,endorsement_min,endorsement_bypass_under,
        enact_mode,enact_fraction,revoke_fraction,created_at,updated_at
      ) VALUES(?,1,1,1,1,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      organizationId, cfg.endorsements_enabled, cfg.endorsement_fraction, cfg.endorsement_min,
      cfg.endorsement_bypass_under, cfg.enact_mode, cfg.enact_fraction, cfg.revoke_fraction, ts, ts,
    ),
  ]);
  await addActivity(env, 'ORGANIZATION_CREATED', {
    organizationId, actorId, payload: { name, preset },
  });
  return json({ ok: true, id: organizationId, state: await scopedState(env, organizationId) }, 201);
}

async function joinOrganization(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const actorId = toInt(data.actor_id, 'actor_id');
  const organizationId = toInt(data.organization_id, 'organization_id');
  await requireUserAuth(request, env, actorId);
  if (!await organizationExists(env, organizationId)) throw new Error('Organization not found');
  await env.DB.prepare(
    `INSERT INTO organization_members(organization_id,user_id,active,joined_at) VALUES(?,?,1,?)
     ON CONFLICT(organization_id,user_id) DO UPDATE SET active=1`,
  ).bind(organizationId, actorId, nowIso()).run();
  await addActivity(env, 'ORGANIZATION_JOINED', { organizationId, actorId });
  await recalcOrganization(env, organizationId, 'membership changed');
  return json({ ok: true, state: await scopedState(env, organizationId) });
}

async function createSpace(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const actorId = toInt(data.actor_id, 'actor_id');
  const organizationId = toInt(data.organization_id, 'organization_id');
  await requireUserAuth(request, env, actorId);
  await requireMembership(env, organizationId, actorId);
  const name = String(data.name ?? '').trim();
  if (!name) throw new Error('Space/group name is required');
  const parentId = optionalInt(data.parent_id);
  if (parentId != null) {
    const parent = await env.DB.prepare('SELECT organization_id FROM spaces WHERE id=?').bind(parentId).first<{ organization_id: number }>();
    if (!parent || Number(parent.organization_id) !== organizationId) throw new Error('Parent space belongs to another organization');
  }
  const ts = nowIso();
  const result = await env.DB.prepare(
    'INSERT INTO spaces(organization_id,name,parent_id,space_type,created_at) VALUES(?,?,?,?,?)',
  ).bind(organizationId, name, parentId, String(data.space_type ?? 'GROUP').toUpperCase(), ts).run();
  const spaceId = Number(result.meta.last_row_id);
  await env.DB.prepare('INSERT INTO space_members(space_id,user_id,joined_at) VALUES(?,?,?)')
    .bind(spaceId, actorId, ts).run();
  await addActivity(env, 'SPACE_CREATED', { organizationId, actorId, payload: { space_id: spaceId, name, parent_id: parentId } });
  return json({ ok: true, id: spaceId, state: await scopedState(env, organizationId) }, 201);
}

async function joinSpace(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const actorId = toInt(data.actor_id, 'actor_id');
  const spaceId = toInt(data.space_id, 'space_id');
  await requireUserAuth(request, env, actorId);
  const space = await env.DB.prepare('SELECT * FROM spaces WHERE id=?').bind(spaceId).first<{ organization_id: number; name: string }>();
  if (!space) throw new Error('Space not found');
  await requireMembership(env, Number(space.organization_id), actorId);
  await env.DB.prepare('INSERT OR IGNORE INTO space_members(space_id,user_id,joined_at) VALUES(?,?,?)')
    .bind(spaceId, actorId, nowIso()).run();
  await addActivity(env, 'SPACE_JOINED', {
    organizationId: Number(space.organization_id), actorId, payload: { space_id: spaceId, name: space.name },
  });
  await recalcOrganization(env, Number(space.organization_id), 'space membership changed');
  return json({ ok: true, state: await scopedState(env, Number(space.organization_id)) });
}

async function createTopic(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const actorId = toInt(data.actor_id, 'actor_id');
  const organizationId = toInt(data.organization_id, 'organization_id');
  await requireUserAuth(request, env, actorId);
  await requireMembership(env, organizationId, actorId);
  const name = String(data.name ?? '').trim();
  if (!name) throw new Error('Topic name is required');
  const result = await env.DB.prepare('INSERT INTO topics(organization_id,name,created_at) VALUES(?,?,?)')
    .bind(organizationId, name, nowIso()).run();
  const id = Number(result.meta.last_row_id);
  await addActivity(env, 'TOPIC_CREATED', { organizationId, actorId, payload: { topic_id: id, name } });
  return json({ ok: true, id, state: await scopedState(env, organizationId) }, 201);
}

async function createDecision(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const creatorId = toInt(data.creator_id, 'creator_id');
  const organizationId = toInt(data.organization_id, 'organization_id');
  await requireUserAuth(request, env, creatorId);
  await requireMembership(env, organizationId, creatorId);
  const title = String(data.title ?? '').trim();
  if (!title) throw new Error('Decision title is required');
  const description = String(data.description ?? '').trim();
  const decisionType = String(data.decision_type ?? 'STANDING').toUpperCase() as DecisionRow['decision_type'];
  if (!['STANDING', 'ONE_TIME'].includes(decisionType)) throw new Error('Unknown decision type');
  const spaceId = optionalInt(data.space_id);
  const topicId = optionalInt(data.topic_id);
  const constitution = await getConstitution(env, organizationId);
  if (decisionType === 'STANDING' && !constitution.standing_enabled) throw new Error('Standing decisions are disabled');
  let effectiveAt: string | null = null;
  if (decisionType === 'ONE_TIME') {
    if (!constitution.one_time_enabled) throw new Error('One-time decisions are disabled');
    const raw = String(data.effective_at ?? '');
    const dt = new Date(raw);
    if (!raw || Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) throw new Error('One-time decision date/time must be in the future');
    effectiveAt = dt.toISOString();
  }
  if (spaceId != null) {
    const s = await env.DB.prepare('SELECT organization_id FROM spaces WHERE id=?').bind(spaceId).first<{ organization_id: number }>();
    if (!s || Number(s.organization_id) !== organizationId) throw new Error('Space belongs to another organization');
  }
  if (topicId != null) {
    const t = await env.DB.prepare('SELECT organization_id FROM topics WHERE id=?').bind(topicId).first<{ organization_id: number }>();
    if (!t || Number(t.organization_id) !== organizationId) throw new Error('Topic belongs to another organization');
  }
  const temp = { organization_id: organizationId, space_id: spaceId };
  const eligible = await eligibleUserIds(env, temp);
  if (!eligible.includes(creatorId)) throw new Error('You are not eligible in this decision scope; join the space first');
  const endThreshold = endorsementThreshold(constitution, eligible.length);
  const status = endThreshold > 0 ? 'ENDORSEMENT' : 'PROPOSED';
  const ts = nowIso();
  const result = await env.DB.prepare(
    `INSERT INTO decisions(
      organization_id,title,description,space_id,topic_id,creator_id,decision_type,effective_at,
      status,endorsement_threshold,voting_started_at,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(
    organizationId, title, description, spaceId, topicId, creatorId, decisionType, effectiveAt,
    status, endThreshold, status === 'ENDORSEMENT' ? null : ts, ts, ts,
  ).run();
  const decisionId = Number(result.meta.last_row_id);
  if (status === 'ENDORSEMENT') {
    await env.DB.prepare('INSERT INTO endorsements(decision_id,user_id,created_at) VALUES(?,?,?)')
      .bind(decisionId, creatorId, ts).run();
  }
  await addActivity(env, 'DECISION_CREATED', {
    organizationId, actorId: creatorId, decisionId,
    payload: { title, decision_type: decisionType, effective_at: effectiveAt, status, endorsement_threshold: endThreshold },
  });
  await recalcDecision(env, decisionId, creatorId, 'decision created');
  return json({ ok: true, id: decisionId, state: await scopedState(env, organizationId) }, 201);
}

async function changeEndorsement(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const decisionId = toInt(data.decision_id, 'decision_id');
  const userId = toInt(data.user_id, 'user_id');
  await requireUserAuth(request, env, userId);
  const d = await env.DB.prepare('SELECT * FROM decisions WHERE id=?').bind(decisionId).first<DecisionRow>();
  if (!d) throw new Error('Decision not found');
  await requireMembership(env, d.organization_id, userId);
  if (d.status !== 'ENDORSEMENT') throw new Error('This proposal is no longer collecting endorsements');
  const eligible = await eligibleUserIds(env, d);
  if (!eligible.includes(userId)) throw new Error('You are not eligible to endorse this proposal');
  const enabled = data.enabled !== false;
  const existing = await env.DB.prepare('SELECT 1 AS ok FROM endorsements WHERE decision_id=? AND user_id=?')
    .bind(decisionId, userId).first();
  if (enabled) {
    await env.DB.prepare('INSERT OR IGNORE INTO endorsements(decision_id,user_id,created_at) VALUES(?,?,?)')
      .bind(decisionId, userId, nowIso()).run();
  } else {
    await env.DB.prepare('DELETE FROM endorsements WHERE decision_id=? AND user_id=?').bind(decisionId, userId).run();
  }
  if (Boolean(existing) !== enabled) {
    await addActivity(env, 'ENDORSEMENT_CHANGED', { organizationId: d.organization_id, actorId: userId, decisionId, payload: { enabled } });
  }
  await recalcDecision(env, decisionId, userId, 'endorsement changed');
  return json({ ok: true, state: await scopedState(env, d.organization_id) });
}

async function changeVote(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const decisionId = toInt(data.decision_id, 'decision_id');
  const userId = toInt(data.user_id, 'user_id');
  const position = String(data.position ?? 'NONE').toUpperCase();
  const reason = String(data.reason ?? '').trim();
  if (!['SUPPORT', 'OPPOSE', 'NONE'].includes(position)) throw new Error('Invalid position');
  await requireUserAuth(request, env, userId);
  await recalcDecision(env, decisionId, null, 'time reached');
  const d = await env.DB.prepare('SELECT * FROM decisions WHERE id=?').bind(decisionId).first<DecisionRow>();
  if (!d) throw new Error('Decision not found');
  await requireMembership(env, d.organization_id, userId);
  if (d.status === 'ENDORSEMENT') throw new Error('This proposal has not reached its endorsement threshold');
  if (['COMPLETED', 'EXPIRED', 'CANCELLED'].includes(d.status)) throw new Error('This one-time decision is finalized');
  if (!(await eligibleUserIds(env, d)).includes(userId)) throw new Error('You are not eligible to vote in this decision scope');
  const old = await env.DB.prepare('SELECT position FROM direct_votes WHERE decision_id=? AND user_id=?')
    .bind(decisionId, userId).first<{ position: string }>();
  const oldPosition = old?.position || 'NONE';
  if (position === 'NONE') {
    await env.DB.prepare('DELETE FROM direct_votes WHERE decision_id=? AND user_id=?').bind(decisionId, userId).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO direct_votes(decision_id,user_id,position,reason,updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(decision_id,user_id) DO UPDATE SET position=excluded.position,reason=excluded.reason,updated_at=excluded.updated_at`,
    ).bind(decisionId, userId, position, reason, nowIso()).run();
  }
  await addActivity(env, 'VOTE_CHANGED', {
    organizationId: d.organization_id, actorId: userId, decisionId,
    payload: { from: oldPosition, to: position, reason },
  });
  await recalcDecision(env, decisionId, userId, 'vote changed');
  return json({ ok: true, state: await scopedState(env, d.organization_id) });
}

async function changeDelegation(request: Request, env: Env) {
  const data = await readJson<Record<string, unknown>>(request);
  const fromUserId = toInt(data.from_user_id, 'from_user_id');
  const organizationId = toInt(data.organization_id, 'organization_id');
  await requireUserAuth(request, env, fromUserId);
  await requireMembership(env, organizationId, fromUserId);
  const scopeType = String(data.scope_type ?? 'ORG').toUpperCase();
  if (!['ORG', 'SPACE', 'TOPIC', 'SPACE_TOPIC', 'DECISION'].includes(scopeType)) throw new Error('Invalid delegation scope');

  if (scopeType === 'DECISION') {
    const decisionId = toInt(data.decision_id, 'decision_id');
    const decision = await env.DB.prepare('SELECT * FROM decisions WHERE id=?').bind(decisionId).first<DecisionRow>();
    if (!decision || Number(decision.organization_id) !== organizationId) throw new Error('Decision belongs to another organization or does not exist');
    if (decision.status === 'ENDORSEMENT') throw new Error('Decision-specific delegation starts only after the endorsement phase');
    if (['COMPLETED', 'EXPIRED', 'CANCELLED'].includes(decision.status)) throw new Error('This decision is finalized');
    const eligible = new Set(await eligibleUserIds(env, decision));
    if (!eligible.has(fromUserId)) throw new Error('You are not eligible in this decision scope');

    const existing = await env.DB.prepare(
      'SELECT id,to_user_id FROM decision_delegations WHERE decision_id=? AND from_user_id=? AND active=1 LIMIT 1',
    ).bind(decisionId, fromUserId).first<{ id: number; to_user_id: number }>();

    const toRaw = data.to_user_id;
    let toUserId: number | null = null;
    if (!(toRaw === null || toRaw === undefined || toRaw === '')) {
      toUserId = toInt(toRaw, 'to_user_id');
      if (toUserId === fromUserId) throw new Error('Cannot delegate to yourself');
      await requireMembership(env, organizationId, toUserId);
      if (!eligible.has(toUserId)) throw new Error('That member is not eligible in this decision scope');
    }

    if (existing) await env.DB.prepare('UPDATE decision_delegations SET active=0,revoked_at=? WHERE id=?')
      .bind(nowIso(), existing.id).run();

    if (toUserId == null) {
      await addActivity(env, 'DELEGATION_REVOKED', {
        organizationId, actorId: fromUserId, decisionId,
        payload: { scope_type: 'DECISION', decision_id: decisionId, old_to_user_id: existing?.to_user_id ?? null },
      });
    } else {
      await env.DB.prepare(
        'INSERT INTO decision_delegations(decision_id,from_user_id,to_user_id,active,created_at) VALUES(?,?,?,1,?)',
      ).bind(decisionId, fromUserId, toUserId, nowIso()).run();
      await addActivity(env, 'DELEGATION_CHANGED', {
        organizationId, actorId: fromUserId, decisionId,
        payload: { scope_type: 'DECISION', decision_id: decisionId, old_to_user_id: existing?.to_user_id ?? null, to_user_id: toUserId },
      });
    }
    await recalcDecision(env, decisionId, fromUserId, 'decision-specific delegation changed');
    return json({ ok: true, state: await scopedState(env, organizationId) });
  }

  let spaceId = optionalInt(data.space_id);
  let topicId = optionalInt(data.topic_id);
  if (scopeType === 'ORG') { spaceId = null; topicId = null; }
  if (scopeType === 'SPACE') { if (spaceId == null) throw new Error('space_id required'); topicId = null; }
  if (scopeType === 'TOPIC') { if (topicId == null) throw new Error('topic_id required'); spaceId = null; }
  if (scopeType === 'SPACE_TOPIC' && (spaceId == null || topicId == null)) throw new Error('space_id and topic_id required');
  if (spaceId != null) {
    const s = await env.DB.prepare('SELECT organization_id FROM spaces WHERE id=?').bind(spaceId).first<{ organization_id: number }>();
    if (!s || Number(s.organization_id) !== organizationId) throw new Error('Space belongs to another organization');
  }
  if (topicId != null) {
    const t = await env.DB.prepare('SELECT organization_id FROM topics WHERE id=?').bind(topicId).first<{ organization_id: number }>();
    if (!t || Number(t.organization_id) !== organizationId) throw new Error('Topic belongs to another organization');
  }
  const existing = await env.DB.prepare(
    `SELECT * FROM delegations WHERE active=1 AND organization_id=? AND from_user_id=? AND scope_type=?
     AND ((space_id IS NULL AND ? IS NULL) OR space_id=?)
     AND ((topic_id IS NULL AND ? IS NULL) OR topic_id=?) LIMIT 1`,
  ).bind(organizationId, fromUserId, scopeType, spaceId, spaceId, topicId, topicId).first<{ id: number; to_user_id: number }>();
  if (existing) await env.DB.prepare('UPDATE delegations SET active=0,revoked_at=? WHERE id=?').bind(nowIso(), existing.id).run();
  const toRaw = data.to_user_id;
  if (toRaw === null || toRaw === undefined || toRaw === '') {
    await addActivity(env, 'DELEGATION_REVOKED', {
      organizationId, actorId: fromUserId,
      payload: { scope_type: scopeType, space_id: spaceId, topic_id: topicId, old_to_user_id: existing?.to_user_id ?? null },
    });
  } else {
    const toUserId = toInt(toRaw, 'to_user_id');
    if (toUserId === fromUserId) throw new Error('Cannot delegate to yourself');
    await requireMembership(env, organizationId, toUserId);
    await env.DB.prepare(
      'INSERT INTO delegations(organization_id,from_user_id,to_user_id,scope_type,space_id,topic_id,active,created_at) VALUES(?,?,?,?,?,?,1,?)',
    ).bind(organizationId, fromUserId, toUserId, scopeType, spaceId, topicId, nowIso()).run();
    await addActivity(env, 'DELEGATION_CHANGED', {
      organizationId, actorId: fromUserId,
      payload: { scope_type: scopeType, space_id: spaceId, topic_id: topicId, old_to_user_id: existing?.to_user_id ?? null, to_user_id: toUserId },
    });
  }
  await recalcOrganization(env, organizationId, 'delegation changed');
  return json({ ok: true, state: await scopedState(env, organizationId) });
}

async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'GET' && path === '/api/health') {
    return json({ ok: true, version: env.APP_VERSION, cloud: 'Cloudflare Workers + D1', time: nowIso() });
  }
  if (request.method === 'GET' && path === '/api/state') {
    const orgRaw = url.searchParams.get('organization_id');
    const orgId = orgRaw ? Number(orgRaw) : null;
    if (orgRaw && !Number.isInteger(orgId)) throw new Error('Invalid organization_id');
    return json(await scopedState(env, orgId));
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  switch (path) {
    case '/api/auth/pin': return await unlockPin(request, env);
    case '/api/users': return await createUser(request, env);
    case '/api/organizations': return await createOrganization(request, env);
    case '/api/organizations/join': return await joinOrganization(request, env);
    case '/api/spaces': return await createSpace(request, env);
    case '/api/spaces/join': return await joinSpace(request, env);
    case '/api/topics': return await createTopic(request, env);
    case '/api/decisions': return await createDecision(request, env);
    case '/api/endorsements': return await changeEndorsement(request, env);
    case '/api/votes': return await changeVote(request, env);
    case '/api/delegations': return await changeDelegation(request, env);
    default: return json({ error: 'Not found' }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (error) {
        console.error('API error', error);
        const message = safeError(error);
        const status = /UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/i.test(message) ? 409 : 400;
        return json({ error: message }, status);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    try {
      await recalcOrganization(env, undefined, 'scheduled finalization');
    } catch (error) {
      console.error('Scheduled recalculation failed', error);
    }
  },
};
