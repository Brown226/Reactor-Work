-- Reactor：旧服务端（server/，TS）数据迁移的映射与历史归档。
--
-- 背景：旧库主键是 SERIAL/text，新库是 UUID，且口令摘要（bcrypt → PBKDF2）、
-- 密钥信封（iv:tag:ct → nonce:ct）格式不同，不能整库复制。迁移工具
-- backend/reactor/legacymigrate 用 uuidv5 生成稳定 UUID，并把旧主键记在
-- 这里，用于幂等重跑、回查和按旧 uid/部门查询。
--
-- 边界：这些表只服务迁移，不参与业务读写；映射表跟随业务行删除，
-- 归档表保留旧库原结构，供对账与追溯。设计见
-- docs/specs/2026-11-30-legacy-reactor-data-migration.md。

CREATE TABLE reactor_legacy_users (
    legacy_uid  text PRIMARY KEY,
    legacy_email text,
    user_id     uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    migrated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reactor_legacy_groups (
    legacy_dept_id integer PRIMARY KEY,
    legacy_path    text NOT NULL,
    group_id       uuid NOT NULL UNIQUE REFERENCES groups(id) ON DELETE CASCADE,
    migrated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reactor_legacy_providers (
    legacy_provider_id integer PRIMARY KEY,
    provider_id        uuid NOT NULL UNIQUE REFERENCES model_providers(id) ON DELETE CASCADE,
    migrated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reactor_legacy_models (
    legacy_model_id integer PRIMARY KEY,
    model_id        uuid NOT NULL UNIQUE REFERENCES models(id) ON DELETE CASCADE,
    migrated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reactor_legacy_skills (
    legacy_skill_id integer PRIMARY KEY,
    legacy_name     text NOT NULL,
    skill_id        uuid NOT NULL UNIQUE REFERENCES skills(id) ON DELETE CASCADE,
    migrated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reactor_legacy_experts (
    legacy_agent_id integer PRIMARY KEY,
    expert_id       uuid NOT NULL UNIQUE REFERENCES experts(id) ON DELETE CASCADE,
    migrated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reactor_legacy_feedbacks (
    legacy_ticket_id text PRIMARY KEY,
    feedback_id      uuid NOT NULL UNIQUE REFERENCES feedbacks(id) ON DELETE CASCADE,
    migrated_at      timestamptz NOT NULL DEFAULT now()
);

-- 旧用量流水：新库没有等价事实表（model_calls 绑定新模型/会话，历史行无法映射
-- 而不失真），按原结构归档，不进入新计费与看板。
CREATE TABLE reactor_legacy_usage_ledger (
    legacy_id          bigint PRIMARY KEY,
    request_id         text NOT NULL,
    ts                 timestamptz NOT NULL,
    subject_kind       text,
    uid                text,
    dept_id            integer,
    dept_path          text,
    model              text,
    provider           text,
    api_shape          text,
    input_tokens       integer,
    output_tokens      integer,
    cache_read_tokens  integer,
    cache_write_tokens integer,
    total_tokens       integer,
    cost               numeric(16, 6),
    cost_source        text,
    currency           text,
    pricing_snapshot   jsonb,
    outcome            text,
    http_status        integer,
    migrated_at        timestamptz NOT NULL DEFAULT now()
);

-- 旧客户端登录记录：新看板的登录数来自 browser_sessions / oauth_grants，
-- 旧记录无法等价还原为会话，只归档。
CREATE TABLE reactor_legacy_client_login (
    legacy_id      bigint PRIMARY KEY,
    uid            text,
    dept_id        integer,
    dept_path      text,
    platform       text,
    client_version text,
    user_agent     text,
    ip             text,
    logged_in_at   timestamptz,
    last_seen_at   timestamptz,
    migrated_at    timestamptz NOT NULL DEFAULT now()
);
