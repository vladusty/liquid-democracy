export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_VERSION: string;
  TEST_PIN_BYPASS: string;
}

export type DecisionStatus = 'ENDORSEMENT' | 'PROPOSED' | 'ACTIVE' | 'AT_RISK' | 'REVOKED' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';
export type DecisionType = 'STANDING' | 'ONE_TIME';
export type Position = 'SUPPORT' | 'OPPOSE' | 'NONE';
export type ScopeType = 'ORG' | 'SPACE' | 'TOPIC' | 'SPACE_TOPIC' | 'DECISION';

export interface DecisionRow {
  id: number;
  organization_id: number;
  title: string;
  description: string;
  space_id: number | null;
  topic_id: number | null;
  creator_id: number;
  decision_type: DecisionType;
  effective_at: string | null;
  finalized_at: string | null;
  status: DecisionStatus;
  ever_activated: number;
  endorsement_threshold: number;
  voting_started_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConstitutionRow {
  organization_id: number;
  open_votes: number;
  transitive_delegation: number;
  standing_enabled: number;
  one_time_enabled: number;
  endorsements_enabled: number;
  endorsement_fraction: number;
  endorsement_min: number;
  endorsement_bypass_under: number;
  enact_mode: 'MAJORITY' | 'TWO_THIRDS' | 'FRACTION';
  enact_fraction: number;
  revoke_fraction: number;
  created_at: string;
  updated_at: string;
}

export interface DelegationRow {
  id: number;
  organization_id: number;
  from_user_id: number;
  to_user_id: number;
  scope_type: ScopeType;
  space_id: number | null;
  topic_id: number | null;
  active: number;
  created_at: string;
  revoked_at: string | null;
}


export interface DecisionDelegationRow {
  id: number;
  decision_id: number;
  from_user_id: number;
  to_user_id: number;
  active: number;
  created_at: string;
  revoked_at: string | null;
}

export interface EffectiveVote {
  origin_user_id: number;
  position: Position;
  endpoint_user_id: number | null;
  path: number[];
  kind: 'DIRECT' | 'DELEGATED' | 'NONE' | 'CYCLE' | 'INELIGIBLE_DELEGATE';
  reason: string;
  origin_user_name?: string;
  endpoint_user_name?: string | null;
  path_names?: string[];
}

export interface Tally {
  eligible: number;
  enact_threshold: number;
  revoke_threshold: number;
  support: number;
  oppose: number;
  none: number;
  effective_votes: EffectiveVote[];
}

export interface PresetConfig {
  label: string;
  organization_type: string;
  endorsements_enabled: number;
  endorsement_fraction: number;
  endorsement_min: number;
  endorsement_bypass_under: number;
  enact_mode: 'MAJORITY' | 'TWO_THIRDS' | 'FRACTION';
  enact_fraction: number;
  revoke_fraction: number;
}

export const PRESETS: Record<string, PresetConfig> = {
  SMALL_TEAM: {
    label: 'Small team', organization_type: 'TEAM', endorsements_enabled: 0,
    endorsement_fraction: 0, endorsement_min: 0, endorsement_bypass_under: 999999,
    enact_mode: 'TWO_THIRDS', enact_fraction: 2 / 3, revoke_fraction: 2 / 3,
  },
  STUDENT_ORG: {
    label: 'Student organisation / council', organization_type: 'STUDENT_ORG', endorsements_enabled: 1,
    endorsement_fraction: 0.01, endorsement_min: 5, endorsement_bypass_under: 20,
    enact_mode: 'MAJORITY', enact_fraction: 0.5, revoke_fraction: 2 / 3,
  },
  NGO: {
    label: 'Association / NGO', organization_type: 'NGO', endorsements_enabled: 1,
    endorsement_fraction: 0.05, endorsement_min: 2, endorsement_bypass_under: 12,
    enact_mode: 'MAJORITY', enact_fraction: 0.5, revoke_fraction: 2 / 3,
  },
  COMMUNITY: {
    label: 'Community / cooperative', organization_type: 'COMMUNITY', endorsements_enabled: 1,
    endorsement_fraction: 0.02, endorsement_min: 3, endorsement_bypass_under: 15,
    enact_mode: 'MAJORITY', enact_fraction: 0.5, revoke_fraction: 2 / 3,
  },
  CUSTOM: {
    label: 'Custom', organization_type: 'CUSTOM', endorsements_enabled: 0,
    endorsement_fraction: 0.01, endorsement_min: 2, endorsement_bypass_under: 7,
    enact_mode: 'MAJORITY', enact_fraction: 0.5, revoke_fraction: 2 / 3,
  },
};
