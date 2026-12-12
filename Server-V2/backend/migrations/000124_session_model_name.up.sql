-- 客户端只上报模型标识串（如 deepseek-v4.1-flash），服务端 model_id 是 models.id 的 UUID。
-- 之前客户端为绕过 UUID 校验直接不上报，导致会话与轮次的模型维度全为空；
-- 现在把原始标识存进 model_name，model_id 由服务端解析后写入。
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS model_name text;

ALTER TABLE session_turns ADD COLUMN IF NOT EXISTS model_name text;
