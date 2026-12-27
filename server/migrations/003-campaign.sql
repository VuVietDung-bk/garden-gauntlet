-- Applied once by the sequential migration runner, under the migration lock.
-- Awards deliberately have no reference to the bounded normal match history.
CREATE TABLE gg_private.campaign_attempts (
  id uuid PRIMARY KEY,
  stage_id text NOT NULL,
  stage_version integer NOT NULL CHECK (stage_version > 0),
  run_type text NOT NULL CHECK (run_type IN ('solo','coop')),
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
  created_at bigint NOT NULL,
  status text NOT NULL DEFAULT 'playing' CHECK (status IN ('playing','result_pending','completed')),
  result jsonb CHECK (jsonb_typeof(result) = 'object'),
  receipt jsonb CHECK (jsonb_typeof(receipt) = 'object'),
  completed_at bigint,
  UNIQUE(id,run_type),
  CHECK ((status = 'playing' AND result IS NULL AND receipt IS NULL AND completed_at IS NULL)
    OR (status = 'result_pending' AND result IS NOT NULL AND receipt IS NULL AND completed_at IS NULL)
    OR (status = 'completed' AND result IS NOT NULL AND receipt IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX campaign_pending_idx ON gg_private.campaign_attempts(created_at,id) WHERE status = 'result_pending';

CREATE TABLE gg_private.campaign_attempt_players (
  attempt_id uuid NOT NULL REFERENCES gg_private.campaign_attempts(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES gg_private.users(id) ON DELETE RESTRICT,
  player_id integer NOT NULL CHECK (player_id IN (0,2,3)),
  eligible boolean NOT NULL DEFAULT true CHECK (eligible),
  earned integer CHECK (earned BETWEEN 0 AND 5),
  color text CHECK (color IN ('blue','gold')),
  PRIMARY KEY(attempt_id,user_id),
  UNIQUE(attempt_id,player_id),
  UNIQUE(attempt_id,user_id,earned),
  CHECK ((earned IS NULL AND color IS NULL) OR (earned IS NOT NULL AND earned = 0 AND color IS NULL)
    OR (earned IS NOT NULL AND earned > 0 AND color IS NOT NULL))
);
CREATE INDEX campaign_players_user_idx ON gg_private.campaign_attempt_players(user_id,attempt_id);

CREATE TABLE gg_private.campaign_progress (
  user_id uuid NOT NULL REFERENCES gg_private.users(id) ON DELETE RESTRICT,
  stage_id text NOT NULL,
  solo_best integer NOT NULL DEFAULT 0 CHECK (solo_best BETWEEN 0 AND 5),
  coop_best integer NOT NULL DEFAULT 0 CHECK (coop_best BETWEEN 0 AND 5),
  solo_record jsonb CHECK (jsonb_typeof(solo_record) = 'object'),
  coop_record jsonb CHECK (jsonb_typeof(coop_record) = 'object'),
  unlocked_at bigint,
  updated_at bigint,
  PRIMARY KEY(user_id,stage_id),
  CHECK ((solo_best = 0 AND solo_record IS NULL) OR (solo_best > 0 AND solo_record IS NOT NULL AND solo_record ? 'earned' AND (solo_record->>'earned')::integer = solo_best)),
  CHECK ((coop_best = 0 AND coop_record IS NULL) OR (coop_best > 0 AND coop_record IS NOT NULL AND coop_record ? 'earned' AND (coop_record->>'earned')::integer = coop_best))
);

CREATE TABLE gg_private.bot_unlocks (
  user_id uuid NOT NULL REFERENCES gg_private.users(id) ON DELETE RESTRICT,
  bot_id text NOT NULL,
  stage_id text NOT NULL,
  attempt_id uuid NOT NULL,
  source_run_type text NOT NULL CHECK (source_run_type = 'solo'),
  source_earned integer NOT NULL CHECK (source_earned = 5),
  unlocked_at bigint NOT NULL,
  PRIMARY KEY(user_id,bot_id),
  FOREIGN KEY(attempt_id,user_id,source_earned) REFERENCES gg_private.campaign_attempt_players(attempt_id,user_id,earned) ON DELETE RESTRICT,
  FOREIGN KEY(attempt_id,source_run_type) REFERENCES gg_private.campaign_attempts(id,run_type) ON DELETE RESTRICT
);

DO $$
DECLARE table_name name; api_role name;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['campaign_attempts','campaign_attempt_players','campaign_progress','bot_unlocks']
  LOOP
    EXECUTE format('ALTER TABLE gg_private.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('REVOKE ALL ON TABLE gg_private.%I FROM PUBLIC',table_name);
    FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
    LOOP
      EXECUTE format('REVOKE ALL ON TABLE gg_private.%I FROM %I',table_name,api_role);
    END LOOP;
  END LOOP;
END $$;
