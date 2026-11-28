package reactorfeedbackthread

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newFeedbackThreadTest(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行反馈消息线程数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_feedback_thread_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		root.Close(ctx)
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		root.Close(ctx)
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		root.Close(ctx)
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		CREATE TABLE users (
			id uuid PRIMARY KEY,
			name text NOT NULL DEFAULT '',
			email text NOT NULL DEFAULT ''
		);
		CREATE TABLE feedbacks (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id uuid NOT NULL REFERENCES users (id),
			state text NOT NULL,
			created_at timestamptz NOT NULL DEFAULT now(),
			updated_at timestamptz NOT NULL DEFAULT now()
		)`); err != nil {
		pool.Close()
		root.Close(ctx)
		t.Fatal(err)
	}
	up, err := os.ReadFile("../../migrations/000072_reactor_feedback_messages.up.sql")
	if err != nil {
		pool.Close()
		root.Close(ctx)
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		pool.Close()
		root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if down, readErr := os.ReadFile("../../migrations/000072_reactor_feedback_messages.down.sql"); readErr == nil {
			if _, execErr := pool.Exec(context.Background(), string(down)); execErr != nil {
				t.Errorf("执行反馈消息线程 down 迁移: %v", execErr)
			}
		}
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		root.Close(context.Background())
	})
	return NewWithPool(pool), pool
}

func assertErrorCode(t *testing.T, err error, code string) {
	t.Helper()
	resourceErr := resource.AsError(err)
	if resourceErr.Code != code {
		t.Fatalf("错误码=%s, want=%s, err=%v", resourceErr.Code, code, err)
	}
}

func TestFeedbackMessagesPostgres(t *testing.T) {
	service, pool := newFeedbackThreadTest(t)
	ctx := t.Context()
	owner, other, admin := uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, user := range []string{owner, other, admin} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, name, email) VALUES ($1::uuid, $1::text, $1::text || '@example.test')`,
			user,
		); err != nil {
			t.Fatal(err)
		}
	}
	createFeedback := func(userID, state string) string {
		t.Helper()
		id := uuid.NewString()
		if _, err := pool.Exec(ctx,
			`INSERT INTO feedbacks (id, user_id, state) VALUES ($1, $2, $3)`,
			id, userID, state,
		); err != nil {
			t.Fatal(err)
		}
		return id
	}
	newFeedback := createFeedback(owner, "new")
	otherFeedback := createFeedback(other, "new")
	resolvedFeedback := createFeedback(owner, "resolved")
	ignoredFeedback := createFeedback(owner, "ignored")
	failedFeedback := createFeedback(owner, "failed")
	uploadingFeedback := createFeedback(owner, "uploading")

	if _, err := service.appendUserMessage(ctx, newFeedback, owner, "复现步骤见附件"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.appendUserMessage(ctx, uploadingFeedback, owner, "补充说明"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.appendUserMessage(ctx, newFeedback, other, "越权消息"); !errors.Is(resource.AsError(err), resource.NotFound) {
		t.Fatalf("非所有者应返回 404: %v", err)
	}
	for _, feedbackID := range []string{resolvedFeedback, ignoredFeedback} {
		_, err := service.appendUserMessage(ctx, feedbackID, owner, "终态消息")
		assertErrorCode(t, err, "feedback_closed")
	}
	_, err := service.appendUserMessage(ctx, failedFeedback, owner, "失败工单消息")
	assertErrorCode(t, err, "not_found")

	if _, err := service.appendAdminMessage(ctx, newFeedback, admin, "已收到，正在排查"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.appendAdminMessage(ctx, failedFeedback, admin, "失败原因说明"); err != nil {
		t.Fatalf("管理员应可回复 failed 工单: %v", err)
	}
	if _, err := service.appendAdminMessage(ctx, resolvedFeedback, admin, "补充处理结果"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.appendAdminMessage(ctx, otherFeedback, admin, "其他工单回复"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.appendAdminMessage(ctx, ignoredFeedback, admin, "不应写入"); err == nil {
		t.Fatal("ignored 工单不应允许管理员回复")
	} else {
		assertErrorCode(t, err, "feedback_ignored")
	}

	ownerMessages, err := service.listMessagesForUser(ctx, newFeedback, owner)
	if err != nil || len(ownerMessages) != 2 {
		t.Fatalf("所有者消息=%d err=%v", len(ownerMessages), err)
	}
	if ownerMessages[0].AuthorRole != "user" || ownerMessages[1].AuthorRole != "admin" {
		t.Fatalf("消息顺序或角色错误: %+v", ownerMessages)
	}
	_, err = service.listMessagesForUser(ctx, newFeedback, other)
	assertErrorCode(t, err, "not_found")
	_, err = service.listMessagesForUser(ctx, failedFeedback, owner)
	assertErrorCode(t, err, "not_found")
	adminMessages, err := service.listMessagesForAdmin(ctx, failedFeedback)
	if err != nil || len(adminMessages) != 1 {
		t.Fatalf("管理员读取 failed 工单=%d err=%v", len(adminMessages), err)
	}
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(
		http.MethodGet,
		"/feedback/"+newFeedback+"/messages",
		nil,
	))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"authorRole":"admin"`) {
		t.Fatalf("管理员消息路由 status=%d body=%s", response.Code, response.Body.String())
	}

	if _, err := pool.Exec(ctx, `DELETE FROM feedbacks WHERE id = $1`, otherFeedback); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM feedback_messages WHERE feedback_id = $1`,
		otherFeedback,
	).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 0 {
		t.Fatalf("删除反馈后消息未级联清理: %d", remaining)
	}
}
