package reactorkbcollab

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
)

func (s *Service) ListMembers(ctx context.Context, actor Actor, kbID string) ([]Member, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return nil, err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return nil, err
	}
	kb, err := loadKB(ctx, s.pool, id)
	if err != nil {
		return nil, err
	}
	manage := kb.canManage(actor)
	if !manage {
		canRead, readErr := canReadKnowledgeBase(ctx, s.pool, kb, actor.UserID)
		if readErr != nil {
			return nil, readErr
		}
		if !kb.Enabled || !canRead {
			return nil, notFound()
		}
	}
	grants, err := resource.Grants(ctx, s.pool, "kb", id)
	if err != nil {
		return nil, err
	}
	owner := &User{ID: kb.OwnerUserID}
	if loaded, loadErr := loadUser(ctx, s.pool, kb.OwnerUserID); loadErr == nil {
		owner = loaded
	}
	items := []Member{{
		SubjectType: "user",
		UserID:      owner.ID,
		UID:         owner.ID,
		Name:        owner.Name,
		Email:       owner.Email,
		Role:        "owner",
		AccessLevel: "read_write",
		Source:      "owner",
	}}
	for _, grant := range grants {
		level := grant.String("access_level")
		role := memberRole(level)
		addedAt := parseGrantTime(grant["created_at"])
		if userID := grant.String("user_id"); userID != "" {
			if strings.EqualFold(userID, kb.OwnerUserID) {
				continue
			}
			user := &User{ID: userID}
			if raw, ok := grant["user"]; ok {
				if obj, isObject := raw.(map[string]any); isObject {
					user.ID = stringValue(obj["id"], user.ID)
					user.Name = stringValue(obj["name"], "")
					user.Email = stringValue(obj["email"], "")
				}
			}
			items = append(items, Member{
				SubjectType: "user",
				UserID:      userID,
				UID:         userID,
				Name:        user.Name,
				Email:       user.Email,
				Role:        role,
				AccessLevel: level,
				Source:      "direct",
				GrantID:     grant.String("id"),
				AddedAt:     addedAt,
			})
			continue
		}
		groupID := grant.String("group_id")
		if groupID == rootgroup.ID {
			items = append(items, Member{
				SubjectType: "all_users",
				GroupID:     groupID,
				Role:        role,
				AccessLevel: level,
				Source:      "all_users",
				GrantID:     grant.String("id"),
				AddedAt:     addedAt,
			})
			continue
		}
		if groupID == "" {
			continue
		}
		name := ""
		if raw, ok := grant["group"]; ok {
			if obj, isObject := raw.(map[string]any); isObject {
				name = stringValue(obj["name"], "")
			}
		}
		items = append(items, Member{
			SubjectType: "group",
			GroupID:     groupID,
			Name:        name,
			Role:        role,
			AccessLevel: level,
			Source:      "group",
			GrantID:     grant.String("id"),
			AddedAt:     addedAt,
		})
	}
	sort.SliceStable(items, func(i, j int) bool {
		left, right := memberSortRank(items[i]), memberSortRank(items[j])
		if left != right {
			return left < right
		}
		if items[i].Name != items[j].Name {
			return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
		}
		return items[i].UserID+items[i].GroupID < items[j].UserID+items[j].GroupID
	})
	return items, nil
}

func (s *Service) AddMember(ctx context.Context, actor Actor, kbID, targetUserID, level string) error {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return err
	}
	target, err := normalizeUserID(targetUserID)
	if err != nil {
		return err
	}
	level, err = normalizeMemberLevel(level)
	if err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	kb, err := lockKB(ctx, tx, id)
	if err != nil {
		return err
	}
	if !kb.canManage(actor) {
		return forbidden("仅知识库所有者或管理员可管理成员")
	}
	if !kb.Enabled {
		return conflict("kb_disabled", "知识库已停用")
	}
	if strings.EqualFold(target, kb.OwnerUserID) {
		return conflict("owner_immutable", "知识库所有者不能被添加为普通成员")
	}
	if _, err = loadUser(ctx, tx, target); err != nil {
		return err
	}
	if err = setDirectMemberGrant(ctx, tx, id, target, level, actor.UserID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) RemoveMember(ctx context.Context, actor Actor, kbID, targetUserID string) error {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return err
	}
	target, err := normalizeUserID(targetUserID)
	if err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	kb, err := lockKB(ctx, tx, id)
	if err != nil {
		return err
	}
	if !kb.canManage(actor) {
		return forbidden("仅知识库所有者或管理员可管理成员")
	}
	if strings.EqualFold(target, kb.OwnerUserID) {
		return conflict("owner_immutable", "不能移除知识库所有者")
	}
	removed, err := removeDirectMemberGrant(ctx, tx, id, target, actor.UserID)
	if err != nil {
		return err
	}
	if !removed {
		return &resource.Error{Status: 404, Code: "member_not_found", Message: "直接成员不存在"}
	}
	return tx.Commit(ctx)
}

func (s *Service) Leave(ctx context.Context, actor Actor, kbID string) error {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	kb, err := lockKB(ctx, tx, id)
	if err != nil {
		return err
	}
	if kb.OwnershipType == "user" && kb.OwnerUserID == actor.UserID {
		return conflict("owner_cannot_leave", "知识库所有者不能退出自己的知识库")
	}
	removed, err := removeDirectMemberGrant(ctx, tx, id, actor.UserID, actor.UserID)
	if err != nil {
		return err
	}
	if !removed {
		canRead, readErr := canReadKnowledgeBase(ctx, tx, kb, actor.UserID)
		if readErr != nil {
			return readErr
		}
		if canRead {
			return conflict("group_access_cannot_leave", "当前访问来自分组或全体授权，无法通过退出知识库移除")
		}
		return &resource.Error{Status: 409, Code: "not_member", Message: "你本来就不是该知识库的直接成员"}
	}
	return tx.Commit(ctx)
}

func parseGrantTime(value any) *time.Time {
	raw, ok := value.(string)
	if !ok || raw == "" {
		return nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return nil
	}
	return &parsed
}

func stringValue(value any, fallback string) string {
	if text, ok := value.(string); ok && text != "" {
		return text
	}
	return fallback
}

func memberSortRank(member Member) int {
	switch member.Source {
	case "owner":
		return 0
	case "direct":
		return 1
	case "group":
		return 2
	case "all_users":
		return 3
	default:
		return 4
	}
}
