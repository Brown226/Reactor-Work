package reactorkbcollab

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"

	v2kb "github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type collabFixture struct {
	service *Service
	pool    *pgxpool.Pool
}

type collabAccounts struct {
	admin   Actor
	owner   Actor
	alice   Actor
	bob     Actor
	adminID string
	ownerID string
	aliceID string
	bobID   string
}

func newCollabFixture(t *testing.T) collabFixture {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行知识库协作数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	database := "test_kb_collab_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{database}.Sanitize()
	if _, err = root.Exec(ctx, "CREATE DATABASE "+quoted+" TEMPLATE template0"); err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	cfg.ConnConfig.Database = database
	cfg.MaxConns = 12
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, dropErr := root.Exec(context.Background(), "DROP DATABASE IF EXISTS "+quoted+" WITH (FORCE)"); dropErr != nil {
			t.Errorf("清理知识库协作测试数据库: %v", dropErr)
		}
		_ = root.Close(context.Background())
	})
	files, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(files)
	for _, name := range files {
		body, readErr := os.ReadFile(name)
		if readErr != nil {
			t.Fatal(readErr)
		}
		if _, execErr := pool.Exec(ctx, string(body)); execErr != nil {
			t.Fatalf("执行迁移 %s: %v", filepath.Base(name), execErr)
		}
	}
	return collabFixture{service: NewWithPool(pool), pool: pool}
}

func seedCollabAccounts(t *testing.T, pool *pgxpool.Pool) collabAccounts {
	t.Helper()
	ids := make([]string, 4)
	roles := []string{"admin", "user", "user", "user"}
	names := []string{"管理员", "知识库所有者", "申请用户 A", "申请用户 B"}
	for i := range ids {
		ids[i] = uuid.NewString()
		if _, err := pool.Exec(t.Context(), `
			INSERT INTO users(id, name, email, role)
			VALUES ($1, $2, $3, $4)`,
			ids[i], names[i], fmt.Sprintf("collab-%d-%s@example.test", i, ids[i]), roles[i]); err != nil {
			t.Fatal(err)
		}
	}
	return collabAccounts{
		admin:   Actor{UserID: ids[0], Admin: true},
		owner:   Actor{UserID: ids[1]},
		alice:   Actor{UserID: ids[2]},
		bob:     Actor{UserID: ids[3]},
		adminID: ids[0],
		ownerID: ids[1],
		aliceID: ids[2],
		bobID:   ids[3],
	}
}

func createUserKB(t *testing.T, pool *pgxpool.Pool, owner, name string) string {
	t.Helper()
	id := uuid.NewString()
	if _, err := pool.Exec(t.Context(), `
		INSERT INTO knowledge_bases(
			id, name, description, ownership_type, owner_user_id, created_by_user_id, enabled
		) VALUES ($1, $2, '协作流程测试', 'user', $3, $3, true)`,
		id, name, owner); err != nil {
		t.Fatal(err)
	}
	return id
}

func publishKB(t *testing.T, service *Service, admin Actor, kbID string) {
	t.Helper()
	if _, err := service.RequestPublication(t.Context(), admin, kbID, true); err != nil {
		t.Fatalf("发布知识库: %v", err)
	}
}

func errorCode(err error) string {
	if err == nil {
		return ""
	}
	return resource.AsError(err).Code
}

func assertReadable(t *testing.T, pool *pgxpool.Pool, kbID, userID string, want bool) {
	t.Helper()
	service := v2kb.NewService(resource.NewStore(pool), nil)
	_, err := service.GetAccessible(t.Context(), kbID, userID)
	if want && err != nil {
		t.Fatalf("批准后知识库应可读: %v", err)
	}
	if !want {
		if err == nil {
			t.Fatal("权限撤销后知识库仍可读")
		}
		if resource.AsError(err).Status != 404 {
			t.Fatalf("权限撤销后应返回 404，实际: %v", err)
		}
	}
}

func directGrantCount(t *testing.T, pool *pgxpool.Pool, kbID, userID string) int {
	t.Helper()
	var count int
	if err := pool.QueryRow(t.Context(), `
		SELECT count(*)
		FROM resource_access_grants
		WHERE resource_type = 'kb' AND resource_id = $1 AND user_id = $2`,
		kbID, userID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

func TestApplicationDuplicateRejectApproveLeaveAndPermissions(t *testing.T) {
	fixture := newCollabFixture(t)
	accounts := seedCollabAccounts(t, fixture.pool)
	kbID := createUserKB(t, fixture.pool, accounts.ownerID, "协作测试知识库")
	publishKB(t, fixture.service, accounts.admin, kbID)

	application, err := fixture.service.Apply(t.Context(), accounts.alice, kbID, "申请加入")
	if err != nil {
		t.Fatalf("提交申请: %v", err)
	}
	if application.Status != "pending" {
		t.Fatalf("申请状态=%s", application.Status)
	}
	if _, err = fixture.service.Apply(t.Context(), accounts.alice, kbID, "重复申请"); errorCode(err) != "application_pending" {
		t.Fatalf("重复申请错误码=%s err=%v", errorCode(err), err)
	}
	var pending int
	if err = fixture.pool.QueryRow(t.Context(), `
		SELECT count(*) FROM reactor_kb_join_applications
		WHERE kb_id = $1 AND user_id = $2 AND status = 'pending'`,
		kbID, accounts.aliceID).Scan(&pending); err != nil || pending != 1 {
		t.Fatalf("pending 数量=%d err=%v", pending, err)
	}

	received, total, err := fixture.service.ListReceivedApplications(t.Context(), accounts.owner, "", kbID, 1, 20)
	if err != nil || total != 1 || len(received) != 1 {
		t.Fatalf("owner 申请列表 total=%d items=%d err=%v", total, len(received), err)
	}
	if _, _, err = fixture.service.ListReceivedApplications(t.Context(), accounts.bob, "", kbID, 1, 20); errorCode(err) != "forbidden" {
		t.Fatalf("普通用户读取他人申请: %v", err)
	}
	if _, err = fixture.service.ReviewApplication(t.Context(), accounts.bob, application.ID, true, ""); errorCode(err) != "forbidden" {
		t.Fatalf("越权审批: %v", err)
	}
	if directGrantCount(t, fixture.pool, kbID, accounts.aliceID) != 0 {
		t.Fatal("越权审批创建了授权")
	}

	approved, err := fixture.service.ReviewApplication(t.Context(), accounts.owner, application.ID, true, "同意")
	if err != nil {
		t.Fatalf("批准申请: %v", err)
	}
	if approved.Status != "approved" || directGrantCount(t, fixture.pool, kbID, accounts.aliceID) != 1 {
		t.Fatalf("批准结果或授权数量错误: %+v", approved)
	}
	assertReadable(t, fixture.pool, kbID, accounts.aliceID, true)

	members, err := fixture.service.ListMembers(t.Context(), accounts.alice, kbID)
	if err != nil {
		t.Fatalf("成员列表: %v", err)
	}
	found := false
	for _, member := range members {
		if member.UserID == accounts.aliceID && member.Role == "reader" && member.AccessLevel == "read_only" {
			found = true
		}
	}
	if !found {
		t.Fatalf("成员列表缺少批准成员: %+v", members)
	}

	if err = fixture.service.Leave(t.Context(), accounts.alice, kbID); err != nil {
		t.Fatalf("离开知识库: %v", err)
	}
	if directGrantCount(t, fixture.pool, kbID, accounts.aliceID) != 0 {
		t.Fatal("离开后直接授权未删除")
	}
	assertReadable(t, fixture.pool, kbID, accounts.aliceID, false)
	if err = fixture.service.Leave(t.Context(), accounts.owner, kbID); errorCode(err) != "owner_cannot_leave" {
		t.Fatalf("owner 应不能离开: %v", err)
	}

	rejected, err := fixture.service.Apply(t.Context(), accounts.bob, kbID, "B 申请")
	if err != nil {
		t.Fatalf("B 提交申请: %v", err)
	}
	if _, err = fixture.service.ReviewApplication(t.Context(), accounts.owner, rejected.ID, false, ""); err != nil {
		t.Fatalf("拒绝申请: %v", err)
	}
	if directGrantCount(t, fixture.pool, kbID, accounts.bobID) != 0 {
		t.Fatal("拒绝申请创建了授权")
	}
	assertReadable(t, fixture.pool, kbID, accounts.bobID, false)
	reapplied, err := fixture.service.Apply(t.Context(), accounts.bob, kbID, "重新申请")
	if err != nil || reapplied.Status != "pending" {
		t.Fatalf("拒绝后重新申请: %+v err=%v", reapplied, err)
	}
}

func TestConcurrentApprovalCreatesSingleGrant(t *testing.T) {
	fixture := newCollabFixture(t)
	accounts := seedCollabAccounts(t, fixture.pool)
	kbID := createUserKB(t, fixture.pool, accounts.ownerID, "并发审批知识库")
	publishKB(t, fixture.service, accounts.admin, kbID)
	application, err := fixture.service.Apply(t.Context(), accounts.alice, kbID, "并发审批")
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	var group sync.WaitGroup
	for range 2 {
		group.Go(func() {
			<-start
			_, reviewErr := fixture.service.ReviewApplication(t.Context(), accounts.owner, application.ID, true, "")
			results <- reviewErr
		})
	}
	close(start)
	group.Wait()
	close(results)
	success, conflicts := 0, 0
	for reviewErr := range results {
		switch {
		case reviewErr == nil:
			success++
		case errorCode(reviewErr) == "application_not_pending":
			conflicts++
		default:
			t.Fatalf("并发审批返回意外错误: %v", reviewErr)
		}
	}
	if success != 1 || conflicts != 1 {
		t.Fatalf("并发审批 success=%d conflicts=%d", success, conflicts)
	}
	if directGrantCount(t, fixture.pool, kbID, accounts.aliceID) != 1 {
		t.Fatal("并发审批创建了重复授权")
	}
	var status string
	if err = fixture.pool.QueryRow(t.Context(), `SELECT status FROM reactor_kb_join_applications WHERE id = $1`, application.ID).Scan(&status); err != nil || status != "approved" {
		t.Fatalf("并发审批后状态=%s err=%v", status, err)
	}
}

func TestPublicationReviewWorkflowAndAdminLists(t *testing.T) {
	fixture := newCollabFixture(t)
	accounts := seedCollabAccounts(t, fixture.pool)
	kbID := createUserKB(t, fixture.pool, accounts.ownerID, "广场审核知识库")

	if _, err := fixture.service.RequestPublication(t.Context(), accounts.bob, kbID, true); errorCode(err) != "forbidden" {
		t.Fatalf("非 owner 发布: %v", err)
	}
	publication, err := fixture.service.RequestPublication(t.Context(), accounts.owner, kbID, true)
	if err != nil {
		t.Fatalf("owner 提交发布: %v", err)
	}
	if publication.ReviewStatus != "pending" || publication.PendingAction != "publish" || publication.IsPublic {
		t.Fatalf("发布请求状态错误: %+v", publication)
	}
	items, total, err := fixture.service.ListSquare(t.Context(), accounts.bob, "", 1, 20)
	if err != nil || total != 0 || len(items) != 0 {
		t.Fatalf("待审核知识库不应出现在广场: total=%d err=%v", total, err)
	}
	reviews, err := fixture.service.ListPublicationReviews(t.Context(), accounts.admin)
	if err != nil || len(reviews) != 1 || reviews[0].KBID != kbID {
		t.Fatalf("管理员审核列表: %+v err=%v", reviews, err)
	}
	approved, err := fixture.service.ReviewPublication(t.Context(), accounts.admin, kbID, true, "")
	if err != nil || !approved.IsPublic || approved.PublishedAt == nil {
		t.Fatalf("审核发布: %+v err=%v", approved, err)
	}
	items, total, err = fixture.service.ListSquare(t.Context(), accounts.bob, "", 1, 20)
	if err != nil || total != 1 || len(items) != 1 {
		t.Fatalf("公开后端广场 total=%d err=%v", total, err)
	}
	if !items[0].CanApply || items[0].CanRead {
		t.Fatalf("广场访问状态错误: %+v", items[0])
	}

	pendingUnpublish, err := fixture.service.RequestPublication(t.Context(), accounts.owner, kbID, false)
	if err != nil || !pendingUnpublish.IsPublic || pendingUnpublish.ReviewStatus != "pending" {
		t.Fatalf("下架审核期间应保持公开: %+v err=%v", pendingUnpublish, err)
	}
	items, total, err = fixture.service.ListSquare(t.Context(), accounts.bob, "", 1, 20)
	if err != nil || total != 1 || len(items) != 1 {
		t.Fatalf("下架待审期间广场不可见: total=%d err=%v", total, err)
	}
	unpublished, err := fixture.service.ReviewPublication(t.Context(), accounts.admin, kbID, true, "")
	if err != nil || unpublished.IsPublic || unpublished.PublishedAt != nil {
		t.Fatalf("审核下架: %+v err=%v", unpublished, err)
	}
	items, total, err = fixture.service.ListSquare(t.Context(), accounts.bob, "", 1, 20)
	if err != nil || total != 0 || len(items) != 0 {
		t.Fatalf("下架后广场仍可见: total=%d err=%v", total, err)
	}
}

func TestAdminAndOwnerApplicationLists(t *testing.T) {
	fixture := newCollabFixture(t)
	accounts := seedCollabAccounts(t, fixture.pool)
	kb1 := createUserKB(t, fixture.pool, accounts.ownerID, "owner 的库")
	kb2 := createUserKB(t, fixture.pool, accounts.bobID, "B 的库")
	publishKB(t, fixture.service, accounts.admin, kb1)
	publishKB(t, fixture.service, accounts.admin, kb2)
	if _, err := fixture.service.Apply(t.Context(), accounts.alice, kb1, "申请 KB1"); err != nil {
		t.Fatal(err)
	}
	if _, err := fixture.service.Apply(t.Context(), accounts.alice, kb2, "申请 KB2"); err != nil {
		t.Fatal(err)
	}
	items, total, err := fixture.service.ListApplications(t.Context(), accounts.admin, "pending", "", "", 1, 20)
	if err != nil || total != 2 || len(items) != 2 {
		t.Fatalf("管理员申请列表 total=%d err=%v", total, err)
	}
	received, total, err := fixture.service.ListReceivedApplications(t.Context(), accounts.owner, "", "", 1, 20)
	if err != nil || total != 1 || len(received) != 1 || received[0].KBID != kb1 {
		t.Fatalf("owner 收到的申请 total=%d items=%+v err=%v", total, received, err)
	}
	if _, _, err = fixture.service.ListReceivedApplications(t.Context(), accounts.owner, "", kb2, 1, 20); errorCode(err) != "forbidden" {
		t.Fatalf("owner 读取他人库申请: %v", err)
	}
	if _, _, err = fixture.service.ListReceivedApplications(t.Context(), accounts.alice, "", "", 1, 20); errorCode(err) != "forbidden" {
		t.Fatalf("普通用户读取收到的申请: %v", err)
	}
	mine, total, err := fixture.service.ListMyApplications(t.Context(), accounts.alice, "", "", 1, 20)
	if err != nil || total != 2 || len(mine) != 2 {
		t.Fatalf("我的申请 total=%d err=%v", total, err)
	}
}

func TestMemberGrantIsSingleSourceAndOwnerProtected(t *testing.T) {
	fixture := newCollabFixture(t)
	accounts := seedCollabAccounts(t, fixture.pool)
	kbID := createUserKB(t, fixture.pool, accounts.ownerID, "成员管理知识库")
	if err := fixture.service.AddMember(t.Context(), accounts.owner, kbID, accounts.bobID, "writer"); err != nil {
		t.Fatalf("新增成员: %v", err)
	}
	if directGrantCount(t, fixture.pool, kbID, accounts.bobID) != 1 {
		t.Fatal("成员新增未落到 grants")
	}
	members, err := fixture.service.ListMembers(t.Context(), accounts.owner, kbID)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, member := range members {
		if member.UserID == accounts.bobID {
			found = member.Role == "writer" && member.AccessLevel == "read_write" && member.Source == "direct"
		}
	}
	if !found {
		t.Fatalf("成员角色/来源未从 grants 读取: %+v", members)
	}
	assertReadable(t, fixture.pool, kbID, accounts.bobID, true)
	if err = fixture.service.RemoveMember(t.Context(), accounts.owner, kbID, accounts.ownerID); errorCode(err) != "owner_immutable" {
		t.Fatalf("owner 应不能被移除: %v", err)
	}
	if err = fixture.service.RemoveMember(t.Context(), accounts.owner, kbID, accounts.bobID); err != nil {
		t.Fatalf("移除成员: %v", err)
	}
	if directGrantCount(t, fixture.pool, kbID, accounts.bobID) != 0 {
		t.Fatal("移除成员后 grants 仍存在")
	}
	assertReadable(t, fixture.pool, kbID, accounts.bobID, false)
}

func TestKbCollabMigrationsRoundTrip(t *testing.T) {
	fixture := newCollabFixture(t)
	for _, name := range []string{
		"000078_reactor_kb_collab_applications.down.sql",
		"000077_reactor_kb_collab_publications.down.sql",
	} {
		body, err := os.ReadFile(filepath.Join("../../migrations", name))
		if err != nil {
			t.Fatal(err)
		}
		if _, err = fixture.pool.Exec(t.Context(), string(body)); err != nil {
			t.Fatalf("执行 %s: %v", name, err)
		}
	}
	for _, name := range []string{
		"000077_reactor_kb_collab_publications.up.sql",
		"000078_reactor_kb_collab_applications.up.sql",
	} {
		body, err := os.ReadFile(filepath.Join("../../migrations", name))
		if err != nil {
			t.Fatal(err)
		}
		if _, err = fixture.pool.Exec(t.Context(), string(body)); err != nil {
			t.Fatalf("执行 %s: %v", name, err)
		}
	}
	for _, table := range []string{"reactor_kb_publications", "reactor_kb_join_applications"} {
		var exists bool
		if err := fixture.pool.QueryRow(t.Context(), `SELECT to_regclass($1) IS NOT NULL`, table).Scan(&exists); err != nil || !exists {
			t.Fatalf("迁移回滚重建后表 %s 不存在: %v", table, err)
		}
	}
}
