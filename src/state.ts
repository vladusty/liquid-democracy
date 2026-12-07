import type { DecisionRow, Env, Tally } from './types';
import { PRESETS } from './types';
import { activeUsers } from './db';
import { eligibleUserIds, enactThreshold, getConstitution, outputTally, revokeThreshold } from './governance';

export async function serializeState(env: Env, organizationId: number | null = null) {
  const users = await activeUsers(env);
  const names = new Map<number, string>();
  for (const u of users) names.set(Number(u.id), String(u.name));

  const { results: organizations } = await env.DB.prepare('SELECT * FROM organizations ORDER BY name').all<Record<string, unknown>>();
  const { results: memberships } = await env.DB.prepare(
    'SELECT * FROM organization_members WHERE active=1 ORDER BY organization_id,user_id',
  ).all<Record<string, unknown>>();

  if (organizationId == null) {
    return {
      users, organizations, memberships,
      spaces: [], space_members: [], topics: [], constitutions: [], decisions: [], delegations: [], activity: [],
      presets: PRESETS,
      meta: {
        version: env.APP_VERSION,
        authentication: 'PIN + trusted device',
        test_pin_bypass_enabled: env.TEST_PIN_BYPASS === 'true',
        cloud: 'Cloudflare Workers + D1',
      },
    };
  }

  const { results: spaces } = await env.DB.prepare(
    `SELECT s.*,p.name AS parent_name FROM spaces s
     LEFT JOIN spaces p ON p.id=s.parent_id
     WHERE s.organization_id=? ORDER BY s.name`,
  ).bind(organizationId).all<Record<string, unknown>>();
  const { results: spaceMembers } = await env.DB.prepare(
    `SELECT sm.* FROM space_members sm JOIN spaces s ON s.id=sm.space_id
     WHERE s.organization_id=? ORDER BY sm.space_id,sm.user_id`,
  ).bind(organizationId).all<Record<string, unknown>>();
  const { results: topics } = await env.DB.prepare(
    'SELECT * FROM topics WHERE organization_id=? ORDER BY name',
  ).bind(organizationId).all<Record<string, unknown>>();
  const { results: constitutions } = await env.DB.prepare(
    'SELECT * FROM constitutions WHERE organization_id=?',
  ).bind(organizationId).all<Record<string, unknown>>();

  const { results: decisionsRaw } = await env.DB.prepare(
    `SELECT d.*,o.name AS organization_name,s.name AS space_name,t.name AS topic_name,u.name AS creator_name
     FROM decisions d
     JOIN organizations o ON o.id=d.organization_id
     LEFT JOIN spaces s ON s.id=d.space_id
     LEFT JOIN topics t ON t.id=d.topic_id
     JOIN users u ON u.id=d.creator_id
     WHERE d.organization_id=?
     ORDER BY d.updated_at DESC,d.id DESC`,
  ).bind(organizationId).all<Record<string, unknown>>();

  const decisions: Record<string, unknown>[] = [];
  for (const raw of decisionsRaw) {
    const d = raw as unknown as DecisionRow;
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM endorsements WHERE decision_id=?')
      .bind(d.id).first<{ n: number }>();
    const { results: endorsers } = await env.DB.prepare(
      `SELECT e.user_id,u.name AS user_name,e.created_at FROM endorsements e
       JOIN users u ON u.id=e.user_id WHERE e.decision_id=? ORDER BY e.created_at`,
    ).bind(d.id).all<Record<string, unknown>>();

    let tally: Tally;
    if (d.status === 'ENDORSEMENT') {
      const eligible = await eligibleUserIds(env, d);
      const c = await getConstitution(env, d.organization_id);
      tally = {
        eligible: eligible.length,
        enact_threshold: enactThreshold(c, eligible.length),
        revoke_threshold: revokeThreshold(c, eligible.length),
        support: 0, oppose: 0, none: eligible.length, effective_votes: [],
      };
    } else {
      tally = await outputTally(env, d);
      for (const v of tally.effective_votes) {
        v.origin_user_name = names.get(v.origin_user_id) || `#${v.origin_user_id}`;
        v.endpoint_user_name = v.endpoint_user_id ? (names.get(v.endpoint_user_id) || `#${v.endpoint_user_id}`) : null;
        v.path_names = v.path.map(id => names.get(id) || `#${id}`);
      }
    }
    const { results: directVotes } = await env.DB.prepare(
      `SELECT dv.*,u.name AS user_name FROM direct_votes dv JOIN users u ON u.id=dv.user_id
       WHERE dv.decision_id=? ORDER BY u.name`,
    ).bind(d.id).all<Record<string, unknown>>();
    decisions.push({
      ...raw,
      endorsement_count: Number(count?.n || 0),
      endorsers,
      tally,
      direct_votes: directVotes,
    });
  }

  const { results: genericDelegations } = await env.DB.prepare(
    `SELECT d.*,fu.name AS from_name,tu.name AS to_name,s.name AS space_name,t.name AS topic_name,o.name AS organization_name,
            NULL AS decision_id,NULL AS decision_title
     FROM delegations d
     JOIN users fu ON fu.id=d.from_user_id
     JOIN users tu ON tu.id=d.to_user_id
     JOIN organizations o ON o.id=d.organization_id
     LEFT JOIN spaces s ON s.id=d.space_id
     LEFT JOIN topics t ON t.id=d.topic_id
     WHERE d.organization_id=? AND d.active=1
     ORDER BY fu.name,d.scope_type,d.id`,
  ).bind(organizationId).all<Record<string, unknown>>();

  const { results: decisionDelegationsRaw } = await env.DB.prepare(
    `SELECT dd.id,d.organization_id,dd.from_user_id,dd.to_user_id,'DECISION' AS scope_type,
            NULL AS space_id,NULL AS topic_id,dd.active,dd.created_at,dd.revoked_at,
            fu.name AS from_name,tu.name AS to_name,NULL AS space_name,NULL AS topic_name,
            o.name AS organization_name,dd.decision_id,d.title AS decision_title
     FROM decision_delegations dd
     JOIN decisions d ON d.id=dd.decision_id
     JOIN users fu ON fu.id=dd.from_user_id
     JOIN users tu ON tu.id=dd.to_user_id
     JOIN organizations o ON o.id=d.organization_id
     WHERE d.organization_id=? AND dd.active=1
     ORDER BY fu.name,d.title,dd.id`,
  ).bind(organizationId).all<Record<string, unknown>>();
  const delegations = [...decisionDelegationsRaw, ...genericDelegations];

  const { results: activityRaw } = await env.DB.prepare(
    `SELECT a.*,u.name AS actor_name,d.title AS decision_title,o.name AS organization_name
     FROM activity a
     LEFT JOIN users u ON u.id=a.actor_id
     LEFT JOIN decisions d ON d.id=a.decision_id
     LEFT JOIN organizations o ON o.id=a.organization_id
     WHERE a.organization_id=?
     ORDER BY a.id DESC LIMIT 500`,
  ).bind(organizationId).all<Record<string, unknown>>();
  const activity = activityRaw.map(row => {
    let payload: unknown = {};
    try { payload = JSON.parse(String(row.payload || '{}')); } catch { payload = {}; }
    return { ...row, payload };
  });

  return {
    users, organizations, memberships,
    spaces, space_members: spaceMembers, topics, constitutions,
    decisions, delegations, activity,
    presets: PRESETS,
    meta: {
      version: env.APP_VERSION,
      authentication: 'PIN + trusted device',
      test_pin_bypass_enabled: env.TEST_PIN_BYPASS === 'true',
      cloud: 'Cloudflare Workers + D1',
      delegation_priority: ['direct', 'decision-specific', 'space+topic', 'topic', 'space', 'organization'],
      open_votes: true,
    },
  };
}
