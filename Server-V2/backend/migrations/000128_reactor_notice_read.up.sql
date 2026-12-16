-- 公告已阅记录：按 (公告, 用户) 唯一，并记住已阅时的内容版本。
--
-- 为什么带 notice_version：管理端改了正文后 updated_at 会变，同一条公告需要重新提醒
-- 已阅过的用户；否则“改完再发”对看过旧版的人永远静默。
CREATE TABLE app_notice_read (
    notice_id      BIGINT      NOT NULL REFERENCES app_notice(id) ON DELETE CASCADE,
    user_id        TEXT        NOT NULL,
    notice_version BIGINT      NOT NULL,
    read_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (notice_id, user_id)
);

CREATE INDEX app_notice_read_user_idx ON app_notice_read (user_id);