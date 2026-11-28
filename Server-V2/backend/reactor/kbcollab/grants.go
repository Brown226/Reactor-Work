package reactorkbcollab

import (
	"context"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

func ensureReadGrant(ctx context.Context, tx pgx.Tx, kbID, userID, actorID string) error {
	grants, err := resource.Grants(ctx, tx, "kb", kbID)
	if err != nil {
		return err
	}
	if _, ok := directUserGrant(grants, userID); ok {
		return nil
	}
	grants = append(grants, resource.Object{"user_id": userID, "access_level": "read_only"})
	return resource.SaveKbGrants(ctx, tx, kbID, actorID, grants, true)
}

func setDirectMemberGrant(ctx context.Context, tx pgx.Tx, kbID, userID, level, actorID string) error {
	grants, err := resource.Grants(ctx, tx, "kb", kbID)
	if err != nil {
		return err
	}
	entry, exists := directUserGrant(grants, userID)
	if exists {
		if entry.String("access_level") == level {
			return nil
		}
		entry["access_level"] = level
	} else {
		grants = append(grants, resource.Object{"user_id": userID, "access_level": level})
	}
	return resource.SaveKbGrants(ctx, tx, kbID, actorID, grants, true)
}

func removeDirectMemberGrant(ctx context.Context, tx pgx.Tx, kbID, userID, actorID string) (bool, error) {
	grants, err := resource.Grants(ctx, tx, "kb", kbID)
	if err != nil {
		return false, err
	}
	filtered := make([]resource.Object, 0, len(grants))
	removed := false
	for _, grant := range grants {
		if grant.String("user_id") == userID {
			removed = true
			continue
		}
		filtered = append(filtered, grant)
	}
	if !removed {
		return false, nil
	}
	if err = resource.SaveKbGrants(ctx, tx, kbID, actorID, filtered, true); err != nil {
		return false, err
	}
	return true, nil
}

func canReadKnowledgeBase(ctx context.Context, q resource.Queryer, kb kbRecord, userID string) (bool, error) {
	if kb.OwnershipType == "user" && kb.OwnerUserID == userID {
		return true, nil
	}
	return resource.Allowed(ctx, q, "kb", kb.ID, userID)
}
