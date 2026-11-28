package reactorupdates

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"
)

type memoryStore struct {
	mu     sync.Mutex
	nextID int64
	items  map[int64]*release
}

func newMemoryStore() *memoryStore {
	return &memoryStore{items: make(map[int64]*release)}
}

func (s *memoryStore) Create(_ context.Context, fields createReleaseFields, actor *string) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.items {
		if item.Platform == fields.Platform && item.Channel == fields.Channel && item.Version == fields.Version {
			return nil, errReleaseConflict
		}
	}
	now := time.Now().UTC()
	s.nextID++
	item := &release{
		ID:             s.nextID,
		Platform:       fields.Platform,
		Channel:        fields.Channel,
		Version:        fields.Version,
		ReleaseName:    cloneString(fields.ReleaseName),
		ReleaseNotesZh: cloneString(fields.ReleaseNotesZh),
		ReleaseNotesEn: cloneString(fields.ReleaseNotesEn),
		RolloutPercent: fields.RolloutPercent,
		CreatedBy:      cloneString(actor),
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	s.items[item.ID] = item
	return cloneRelease(item), nil
}

func (s *memoryStore) List(_ context.Context, filter releaseListFilter) ([]*release, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	matches := make([]*release, 0)
	for _, item := range s.items {
		if filter.Platform != "" && item.Platform != filter.Platform {
			continue
		}
		if filter.Channel != "" && item.Channel != filter.Channel {
			continue
		}
		if filter.Published != nil && item.Published != *filter.Published {
			continue
		}
		matches = append(matches, cloneRelease(item))
	}
	sort.Slice(matches, func(i, j int) bool {
		if matches[i].CreatedAt.Equal(matches[j].CreatedAt) {
			return matches[i].ID > matches[j].ID
		}
		return matches[i].CreatedAt.After(matches[j].CreatedAt)
	})
	total := int64(len(matches))
	start := (filter.Page - 1) * filter.PageSize
	if start >= len(matches) {
		return []*release{}, total, nil
	}
	end := start + filter.PageSize
	if end > len(matches) {
		end = len(matches)
	}
	return matches[start:end], total, nil
}

func (s *memoryStore) Get(_ context.Context, id int64) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneRelease(s.items[id]), nil
}

func (s *memoryStore) AttachArtifact(_ context.Context, id int64, artifact releaseArtifact) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil || item.Published {
		return nil, nil
	}
	item.FileName = stringPointer(artifact.FileName)
	item.StoredName = stringPointer(artifact.StoredName)
	item.SizeBytes = int64Pointer(artifact.SizeBytes)
	item.SHA512Base64 = stringPointer(artifact.SHA512Base64)
	item.ContentType = stringPointer(artifact.ContentType)
	item.UpdatedAt = time.Now().UTC()
	return cloneRelease(item), nil
}

func (s *memoryStore) Update(_ context.Context, id int64, patch releasePatch, actor *string) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil {
		return nil, nil
	}
	if patch.SetPublished && patch.Published && !item.hasArtifact() {
		return nil, errReleaseNotReady
	}
	if patch.SetReleaseName {
		item.ReleaseName = cloneString(patch.ReleaseName)
	}
	if patch.SetReleaseNotesZh {
		item.ReleaseNotesZh = cloneString(patch.ReleaseNotesZh)
	}
	if patch.SetReleaseNotesEn {
		item.ReleaseNotesEn = cloneString(patch.ReleaseNotesEn)
	}
	if patch.SetRolloutPercent {
		item.RolloutPercent = patch.RolloutPercent
	}
	if patch.SetPublished {
		item.Published = patch.Published
		if patch.Published {
			if item.PublishedAt == nil {
				now := time.Now().UTC()
				item.PublishedAt = &now
			}
			item.PublishedBy = cloneString(actor)
		}
	}
	item.UpdatedAt = time.Now().UTC()
	return cloneRelease(item), nil
}

func (s *memoryStore) Delete(_ context.Context, id int64) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil {
		return nil, nil
	}
	delete(s.items, id)
	return cloneRelease(item), nil
}

func (s *memoryStore) FindPublished(_ context.Context, platform, channel string) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var selected *release
	for _, item := range s.items {
		if item.Platform != platform || item.Channel != channel || !item.Published || !item.hasArtifact() {
			continue
		}
		if selected == nil || publishedLater(item, selected) {
			selected = cloneRelease(item)
		}
	}
	return selected, nil
}

func (s *memoryStore) ListLatestPublished(context.Context) ([]*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	latest := make(map[string]*release)
	for _, item := range s.items {
		if !item.Published || !item.hasArtifact() {
			continue
		}
		key := item.Platform + "\x00" + item.Channel
		if current := latest[key]; current == nil || publishedLater(item, current) {
			latest[key] = item
		}
	}
	result := make([]*release, 0, len(latest))
	for _, item := range latest {
		result = append(result, cloneRelease(item))
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Platform == result[j].Platform {
			return result[i].Channel < result[j].Channel
		}
		return result[i].Platform < result[j].Platform
	})
	return result, nil
}

func (s *memoryStore) ListPublishedChangelog(_ context.Context, limit int) ([]*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	perVersion := make(map[string]*release)
	for _, item := range s.items {
		if !item.Published || !item.hasArtifact() {
			continue
		}
		if current := perVersion[item.Version]; current == nil || publishedLater(item, current) {
			perVersion[item.Version] = item
		}
	}
	result := make([]*release, 0, len(perVersion))
	for _, item := range perVersion {
		result = append(result, cloneRelease(item))
	}
	sort.Slice(result, func(i, j int) bool { return publishedLater(result[i], result[j]) })
	if len(result) > limit {
		result = result[:limit]
	}
	return result, nil
}

func (s *memoryStore) FindByStoredName(_ context.Context, storedName string) (*release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.items {
		if item.StoredName != nil && *item.StoredName == storedName {
			return cloneRelease(item), nil
		}
	}
	return nil, nil
}

func (s *memoryStore) row(id int64) *release {
	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneRelease(s.items[id])
}

func publishedLater(left, right *release) bool {
	leftTime := time.Time{}
	rightTime := time.Time{}
	if left.PublishedAt != nil {
		leftTime = *left.PublishedAt
	}
	if right.PublishedAt != nil {
		rightTime = *right.PublishedAt
	}
	if leftTime.Equal(rightTime) {
		return left.ID > right.ID
	}
	return leftTime.After(rightTime)
}

func cloneRelease(value *release) *release {
	if value == nil {
		return nil
	}
	cloned := *value
	cloned.ReleaseName = cloneString(value.ReleaseName)
	cloned.ReleaseNotesZh = cloneString(value.ReleaseNotesZh)
	cloned.ReleaseNotesEn = cloneString(value.ReleaseNotesEn)
	cloned.PublishedBy = cloneString(value.PublishedBy)
	cloned.FileName = cloneString(value.FileName)
	cloned.StoredName = cloneString(value.StoredName)
	cloned.SHA512Base64 = cloneString(value.SHA512Base64)
	cloned.ContentType = cloneString(value.ContentType)
	cloned.CreatedBy = cloneString(value.CreatedBy)
	if value.PublishedAt != nil {
		timestamp := *value.PublishedAt
		cloned.PublishedAt = &timestamp
	}
	if value.SizeBytes != nil {
		size := *value.SizeBytes
		cloned.SizeBytes = &size
	}
	return &cloned
}

func cloneString(value *string) *string {
	if value == nil {
		return nil
	}
	cloned := strings.Clone(*value)
	return &cloned
}

func stringPointer(value string) *string {
	return &value
}

func int64Pointer(value int64) *int64 {
	return &value
}
