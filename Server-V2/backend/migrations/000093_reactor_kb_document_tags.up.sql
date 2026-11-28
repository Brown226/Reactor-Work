-- 文档级标签：旧版知识库支持按文档打标签并按标签筛选，V2 只有知识库级标签。
-- 用 text[] 存储保持与旧版语义一致，空数组表示无标签。
ALTER TABLE knowledge_base_documents
    ADD COLUMN tags text[] NOT NULL DEFAULT '{}';

CREATE INDEX knowledge_base_documents_tags_idx
    ON knowledge_base_documents USING gin (tags);
