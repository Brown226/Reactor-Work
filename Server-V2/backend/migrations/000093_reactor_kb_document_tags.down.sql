DROP INDEX IF EXISTS knowledge_base_documents_tags_idx;

ALTER TABLE knowledge_base_documents
    DROP COLUMN IF EXISTS tags;
