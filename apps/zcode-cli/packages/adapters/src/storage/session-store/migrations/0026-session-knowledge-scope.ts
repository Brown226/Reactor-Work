export const SESSION_KNOWLEDGE_SCOPE_MIGRATION_SQL = `
  alter table session add column knowledge_kb_ids_json text;
`;
