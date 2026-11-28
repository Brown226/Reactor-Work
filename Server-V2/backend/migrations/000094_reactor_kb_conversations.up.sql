-- 知识库对话：旧版支持“与库对话”（RAG），V2 只有检索没有会话。
-- 会话按知识库 + 创建人隔离，消息只存文本与用量，不存检索上下文。
CREATE TABLE knowledge_base_conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kb_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL DEFAULT '新对话',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX knowledge_base_conversations_owner_idx
    ON knowledge_base_conversations (kb_id, created_by_user_id, updated_at DESC);

CREATE TABLE knowledge_base_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL REFERENCES knowledge_base_conversations(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('user', 'assistant')),
    content text NOT NULL,
    model_id uuid,
    input_tokens integer,
    output_tokens integer,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX knowledge_base_messages_conversation_idx
    ON knowledge_base_messages (conversation_id, created_at);
