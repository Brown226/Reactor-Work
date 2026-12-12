ALTER TABLE session_turns DROP COLUMN IF EXISTS model_name;

ALTER TABLE sessions DROP COLUMN IF EXISTS model_name;
