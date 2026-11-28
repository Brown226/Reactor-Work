package kb

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const (
	maxConversationTitle    = 120
	maxConversationQuestion = 8000
	ragTopK                 = 6
)

// ChatCompleter 以调用者身份完成一次非流式对话，供知识库 RAG 使用。
// 实现方负责模型可见性、计费与审计，KB 只负责检索与提示词。
type ChatCompleter interface {
	Chat(ctx context.Context, actor, modelID, system string, messages []ChatMessage) (ChatReply, error)
}

type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type ChatReply struct {
	Content      string `json:"content"`
	ModelID      string `json:"model_id,omitempty"`
	InputTokens  int    `json:"input_tokens,omitempty"`
	OutputTokens int    `json:"output_tokens,omitempty"`
}

func (s *Service) WithChatCompleter(c ChatCompleter) *Service { s.chat = c; return s }

type Conversation struct {
	ID        string    `json:"id"`
	KbID      string    `json:"kb_id"`
	Title     string    `json:"title"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type ConversationMessage struct {
	ID           string    `json:"id"`
	Role         string    `json:"role"`
	Content      string    `json:"content"`
	ModelID      *string   `json:"model_id,omitempty"`
	InputTokens  *int      `json:"input_tokens,omitempty"`
	OutputTokens *int      `json:"output_tokens,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

// ListConversations 返回当前用户在指定知识库下的会话，最新在前。
func (s *Service) ListConversations(ctx context.Context, actor, kbID string) ([]Conversation, error) {
	if _, err := s.accessibleKB(ctx, actor, kbID); err != nil {
		return nil, err
	}
	rows, err := s.store.Pool.Query(ctx, `
		SELECT id::text, kb_id::text, title, created_at, updated_at
		FROM knowledge_base_conversations
		WHERE kb_id = $1::uuid AND created_by_user_id = $2::uuid
		ORDER BY updated_at DESC, id DESC`, kbID, actor)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Conversation, 0, 8)
	for rows.Next() {
		var item Conversation
		if err = rows.Scan(&item.ID, &item.KbID, &item.Title, &item.CreatedAt, &item.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// GetConversation 读取会话与全部消息；非本人会话按不存在处理。
func (s *Service) GetConversation(ctx context.Context, actor, kbID, conversationID string) (Conversation, []ConversationMessage, error) {
	if _, err := s.accessibleKB(ctx, actor, kbID); err != nil {
		return Conversation{}, nil, err
	}
	var conversation Conversation
	err := s.store.Pool.QueryRow(ctx, `
		SELECT id::text, kb_id::text, title, created_at, updated_at
		FROM knowledge_base_conversations
		WHERE id = $1::uuid AND kb_id = $2::uuid AND created_by_user_id = $3::uuid`,
		conversationID, kbID, actor).
		Scan(&conversation.ID, &conversation.KbID, &conversation.Title, &conversation.CreatedAt, &conversation.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Conversation{}, nil, resource.NotFound
	}
	if err != nil {
		return Conversation{}, nil, err
	}
	rows, err := s.store.Pool.Query(ctx, `
		SELECT id::text, role, content, model_id::text, input_tokens, output_tokens, created_at
		FROM knowledge_base_messages
		WHERE conversation_id = $1::uuid
		ORDER BY created_at, id`, conversationID)
	if err != nil {
		return Conversation{}, nil, err
	}
	defer rows.Close()
	messages := make([]ConversationMessage, 0, 8)
	for rows.Next() {
		var item ConversationMessage
		if err = rows.Scan(&item.ID, &item.Role, &item.Content, &item.ModelID, &item.InputTokens, &item.OutputTokens, &item.CreatedAt); err != nil {
			return Conversation{}, nil, err
		}
		messages = append(messages, item)
	}
	return conversation, messages, rows.Err()
}

func (s *Service) DeleteConversation(ctx context.Context, actor, kbID, conversationID string) error {
	if _, err := s.accessibleKB(ctx, actor, kbID); err != nil {
		return err
	}
	tag, err := s.store.Pool.Exec(ctx, `
		DELETE FROM knowledge_base_conversations
		WHERE id = $1::uuid AND kb_id = $2::uuid AND created_by_user_id = $3::uuid`,
		conversationID, kbID, actor)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return resource.NotFound
	}
	return nil
}

type AskInput struct {
	ConversationID string `json:"conversation_id,omitempty"`
	Question       string `json:"question"`
	ModelID        string `json:"model_id,omitempty"`
}

type AskResult struct {
	Conversation Conversation          `json:"conversation"`
	Messages     []ConversationMessage `json:"messages"`
	Answer       ConversationMessage   `json:"answer"`
	Sources      []resource.Object     `json:"sources"`
	Degraded     bool                  `json:"degraded"`
	Warnings     []string              `json:"warnings,omitempty"`
}

// Ask 执行一次知识库 RAG 问答：检索命中片段 → 拼系统提示 → 调模型 → 落库会话与消息。
func (s *Service) Ask(ctx context.Context, actor, kbID string, input AskInput) (AskResult, error) {
	if s.chat == nil {
		return AskResult{}, resource.InvalidCode("kb_chat_unavailable", "知识库对话暂不可用，请检查模型网关配置")
	}
	question := strings.TrimSpace(input.Question)
	if question == "" {
		return AskResult{}, resource.Invalid("问题不能为空")
	}
	if utf8.RuneCountInString(question) > maxConversationQuestion {
		return AskResult{}, resource.Invalid("问题不能超过 8000 个字符")
	}
	kb, err := s.accessibleKB(ctx, actor, kbID)
	if err != nil {
		return AskResult{}, err
	}
	search, err := s.SearchLearnedWithResponse(ctx, actor, SearchInput{
		KbIDs: []string{kbID}, Query: question, TopK: ragTopK,
	})
	if err != nil {
		return AskResult{}, err
	}
	system := ragSystemPrompt(kb.String("name"), search)
	history, conversation, err := s.prepareConversation(ctx, actor, kbID, input.ConversationID, question)
	if err != nil {
		return AskResult{}, err
	}
	history = append(history, ChatMessage{Role: "user", Content: question})
	reply, err := s.chat.Chat(ctx, actor, strings.TrimSpace(input.ModelID), system, history)
	if err != nil {
		return AskResult{}, err
	}
	answer := strings.TrimSpace(reply.Content)
	if answer == "" {
		return AskResult{}, resource.Invalid("模型返回了空答案，请重试")
	}
	tx, err := s.store.Pool.Begin(ctx)
	if err != nil {
		return AskResult{}, err
	}
	defer rollback(ctx, tx, conversation.ID)
	if _, err = tx.Exec(ctx, `
		INSERT INTO knowledge_base_messages (conversation_id, role, content, created_at)
		VALUES ($1::uuid, 'user', $2, clock_timestamp())`, conversation.ID, question); err != nil {
		return AskResult{}, err
	}
	var answerID string
	var modelID *string
	if strings.TrimSpace(reply.ModelID) != "" {
		value := strings.TrimSpace(reply.ModelID)
		modelID = &value
	}
	var inputTokens, outputTokens *int
	if reply.InputTokens > 0 {
		value := reply.InputTokens
		inputTokens = &value
	}
	if reply.OutputTokens > 0 {
		value := reply.OutputTokens
		outputTokens = &value
	}
	if err = tx.QueryRow(ctx, `
		INSERT INTO knowledge_base_messages (conversation_id, role, content, model_id, input_tokens, output_tokens, created_at)
		VALUES ($1::uuid, 'assistant', $2, $3::uuid, $4, $5, clock_timestamp())
		RETURNING id::text`, conversation.ID, answer, modelID, inputTokens, outputTokens).Scan(&answerID); err != nil {
		return AskResult{}, err
	}
	if _, err = tx.Exec(ctx, `UPDATE knowledge_base_conversations SET updated_at = now() WHERE id = $1::uuid`, conversation.ID); err != nil {
		return AskResult{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return AskResult{}, err
	}
	_, messages, err := s.GetConversation(ctx, actor, kbID, conversation.ID)
	if err != nil {
		return AskResult{}, err
	}
	result := AskResult{
		Conversation: conversation, Messages: messages, Sources: search.Items,
		Degraded: search.Degraded, Warnings: search.Warnings,
	}
	for _, message := range messages {
		if message.ID == answerID {
			result.Answer = message
		}
	}
	return result, nil
}

// prepareConversation 复用已有会话或新建，并返回不含本次提问的历史消息。
func (s *Service) prepareConversation(ctx context.Context, actor, kbID, conversationID, question string) ([]ChatMessage, Conversation, error) {
	if strings.TrimSpace(conversationID) != "" {
		conversation, messages, err := s.GetConversation(ctx, actor, kbID, conversationID)
		if err != nil {
			return nil, Conversation{}, err
		}
		history := make([]ChatMessage, 0, len(messages))
		for _, message := range messages {
			history = append(history, ChatMessage{Role: message.Role, Content: message.Content})
		}
		return history, conversation, nil
	}
	title := question
	if runes := []rune(title); len(runes) > maxConversationTitle {
		title = string(runes[:maxConversationTitle])
	}
	var conversation Conversation
	err := s.store.Pool.QueryRow(ctx, `
		INSERT INTO knowledge_base_conversations (kb_id, created_by_user_id, title)
		VALUES ($1::uuid, $2::uuid, $3)
		RETURNING id::text, kb_id::text, title, created_at, updated_at`, kbID, actor, title).
		Scan(&conversation.ID, &conversation.KbID, &conversation.Title, &conversation.CreatedAt, &conversation.UpdatedAt)
	if err != nil {
		return nil, Conversation{}, err
	}
	return []ChatMessage{}, conversation, nil
}

func ragSystemPrompt(kbName string, search SearchResponse) string {
	var builder strings.Builder
	builder.WriteString("你是企业知识库助手。只依据下面给出的资料片段回答；资料没有的内容明说「资料中未提及」，不要编造。")
	builder.WriteString("\n回答末尾用一行「出处：」列出用到的片段编号对应的文档名。")
	builder.WriteString("\n\n当前知识库：")
	builder.WriteString(kbName)
	if len(search.Items) == 0 {
		builder.WriteString("\n\n（本次检索没有命中任何片段 —— 请直接说明资料中未提及。）")
		return builder.String()
	}
	builder.WriteString("\n\n—— 资料片段 ——")
	for index, item := range search.Items {
		title := item.String("title")
		if title == "" {
			title = item.String("document_title")
		}
		content := item.String("content")
		if content == "" {
			content = item.String("chunk")
		}
		builder.WriteString("\n\n[")
		builder.WriteString(itoa(index + 1))
		builder.WriteString("] 《")
		builder.WriteString(title)
		builder.WriteString("》\n")
		builder.WriteString(content)
	}
	return builder.String()
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	var digits [20]byte
	pos := len(digits)
	for value > 0 {
		pos--
		digits[pos] = byte('0' + value%10)
		value /= 10
	}
	return string(digits[pos:])
}

func (s *Service) registerConversations(r chi.Router) {
	r.Get("/kb/{id}/conversations", func(w http.ResponseWriter, req *http.Request) {
		user, _ := identity.UserFromContext(req.Context())
		items, err := s.ListConversations(req.Context(), user.ID, strings.TrimSpace(chi.URLParam(req, "id")))
		if err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
		resource.JSON(req.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
	})
	r.Get("/kb/{id}/conversations/{conversationId}", func(w http.ResponseWriter, req *http.Request) {
		user, _ := identity.UserFromContext(req.Context())
		conversation, messages, err := s.GetConversation(req.Context(), user.ID,
			strings.TrimSpace(chi.URLParam(req, "id")), strings.TrimSpace(chi.URLParam(req, "conversationId")))
		if err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
		resource.JSON(req.Context(), w, http.StatusOK, map[string]any{
			"conversation": conversation, "messages": messages, "total": len(messages),
		})
	})
	r.Delete("/kb/{id}/conversations/{conversationId}", func(w http.ResponseWriter, req *http.Request) {
		user, _ := identity.UserFromContext(req.Context())
		if err := s.DeleteConversation(req.Context(), user.ID,
			strings.TrimSpace(chi.URLParam(req, "id")), strings.TrimSpace(chi.URLParam(req, "conversationId"))); err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	r.Post("/kb/{id}/conversations/ask", func(w http.ResponseWriter, req *http.Request) {
		user, _ := identity.UserFromContext(req.Context())
		var input AskInput
		if err := resource.Decode(w, req, &input); err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
		result, err := s.Ask(req.Context(), user.ID, strings.TrimSpace(chi.URLParam(req, "id")), input)
		if err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
		resource.JSON(req.Context(), w, http.StatusOK, result)
	})
}
