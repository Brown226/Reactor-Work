package agentconfig

import (
	"context"
	"encoding/json"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func agentDefaultPreset() resource.Object {
	return resource.Object{
		"model_id":       nil,
		"session_type":   nil,
		"policy_mode":    nil,
		"thinking_level": nil,
		"starters":       []string{},
		"official":       false,
		"author":         nil,
		"category":       nil,
		"published_at":   nil,
		"published":      false,
	}
}

func agentPresetObject(modelID, sessionType, policyMode, thinkingLevel *string, starters []string, official bool, author, category *string, publishedAt *time.Time) resource.Object {
	out := agentDefaultPreset()
	if starters != nil {
		out["starters"] = starters
	}
	out["official"] = official
	if modelID != nil && *modelID != "" {
		out["model_id"] = *modelID
	}
	if sessionType != nil && *sessionType != "" {
		out["session_type"] = *sessionType
	}
	if policyMode != nil && *policyMode != "" {
		out["policy_mode"] = *policyMode
	}
	if thinkingLevel != nil && *thinkingLevel != "" {
		out["thinking_level"] = *thinkingLevel
	}
	if author != nil && *author != "" {
		out["author"] = *author
	}
	if category != nil && *category != "" {
		out["category"] = *category
	}
	if publishedAt != nil {
		out["published_at"] = publishedAt.UTC()
		out["published"] = true
	}
	return out
}

func (r *Resources) loadPresets(ctx context.Context, q resource.Queryer, expertIDs []string) (map[string]resource.Object, error) {
	out := make(map[string]resource.Object, len(expertIDs))
	for _, id := range expertIDs {
		if id != "" {
			out[id] = agentDefaultPreset()
		}
	}
	if len(expertIDs) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx, `
		SELECT p.expert_id::text, p.model_id::text, p.session_type, p.policy_mode,
			p.thinking_level, p.starters, p.official, p.author, p.category, p.published_at
		FROM expert_preset p
		WHERE p.expert_id = ANY($1::uuid[])`, expertIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var expertID string
		var modelID, sessionType, policyMode, thinkingLevel, author, category *string
		var starters []byte
		var official bool
		var publishedAt *time.Time
		if err := rows.Scan(
			&expertID, &modelID, &sessionType, &policyMode, &thinkingLevel,
			&starters, &official, &author, &category, &publishedAt,
		); err != nil {
			return nil, err
		}
		var list []string
		if len(starters) > 0 {
			if err := json.Unmarshal(starters, &list); err != nil {
				return nil, err
			}
		}
		out[expertID] = agentPresetObject(modelID, sessionType, policyMode, thinkingLevel, list, official, author, category, publishedAt)
	}
	return out, rows.Err()
}
