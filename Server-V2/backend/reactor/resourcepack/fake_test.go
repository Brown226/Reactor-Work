package reactorresourcepack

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
	items  map[int64]*resourcePack
}

func newMemoryStore() *memoryStore {
	return &memoryStore{items: make(map[int64]*resourcePack)}
}

func (s *memoryStore) Create(_ context.Context, fields createPackFields, actor *string) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.items {
		if item.Platform == fields.Platform && item.Version == fields.Version {
			return nil, errPackConflict
		}
	}
	now := time.Now().UTC()
	s.nextID++
	item := &resourcePack{
		ID:        s.nextID,
		Version:   fields.Version,
		Platform:  fields.Platform,
		Notes:     cloneString(fields.Notes),
		CreatedBy: cloneString(actor),
		CreatedAt: now,
		UpdatedAt: now,
	}
	s.items[item.ID] = item
	return clonePack(item), nil
}

func (s *memoryStore) List(_ context.Context, filter packListFilter) ([]*resourcePack, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	matches := make([]*resourcePack, 0)
	for _, item := range s.items {
		if filter.Platform != "" && item.Platform != filter.Platform {
			continue
		}
		if filter.Published != nil && item.Published != *filter.Published {
			continue
		}
		matches = append(matches, clonePack(item))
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
		return []*resourcePack{}, total, nil
	}
	end := start + filter.PageSize
	if end > len(matches) {
		end = len(matches)
	}
	return matches[start:end], total, nil
}

func (s *memoryStore) Get(_ context.Context, id int64) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clonePack(s.items[id]), nil
}

func (s *memoryStore) AttachArtifact(_ context.Context, id int64, artifact packArtifact) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil || item.Published {
		return nil, nil
	}
	item.FileName = stringPointer(artifact.FileName)
	item.StoredName = stringPointer(artifact.StoredName)
	item.SizeBytes = int64Pointer(artifact.SizeBytes)
	item.SHA256Hex = stringPointer(artifact.SHA256Hex)
	item.UpdatedAt = time.Now().UTC()
	return clonePack(item), nil
}

func (s *memoryStore) SetManifestMeta(_ context.Context, id int64, component string, displayName *string, description *string) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil {
		return nil, nil
	}
	if component != "" {
		item.Component = component
	}
	if displayName != nil {
		item.DisplayName = cloneString(displayName)
	}
	if description != nil {
		item.Description = cloneString(description)
	}
	item.UpdatedAt = time.Now().UTC()
	return clonePack(item), nil
}

func (s *memoryStore) Update(_ context.Context, id int64, patch packPatch) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil {
		return nil, nil
	}
	if patch.SetPublished && patch.Published && !item.hasArtifact() {
		return nil, errPackNotReady
	}
	if patch.SetNotes {
		item.Notes = cloneString(patch.Notes)
	}
	if patch.SetPublished {
		item.Published = patch.Published
		if patch.Published && item.PublishedAt == nil {
			now := time.Now().UTC()
			item.PublishedAt = &now
		}
	}
	item.UpdatedAt = time.Now().UTC()
	return clonePack(item), nil
}

func (s *memoryStore) Delete(_ context.Context, id int64) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.items[id]
	if item == nil {
		return nil, nil
	}
	delete(s.items, id)
	return clonePack(item), nil
}

func (s *memoryStore) ListPublishedByPlatform(_ context.Context, platform string) ([]*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := make([]*resourcePack, 0)
	for _, item := range s.items {
		if item.Platform != platform || !item.Published || !item.hasArtifact() {
			continue
		}
		result = append(result, clonePack(item))
	}
	sort.Slice(result, func(i, j int) bool { return publishedLater(result[i], result[j]) })
	return result, nil
}

func (s *memoryStore) FindByStoredName(_ context.Context, storedName string) (*resourcePack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.items {
		if item.StoredName != nil && *item.StoredName == storedName {
			return clonePack(item), nil
		}
	}
	return nil, nil
}

func (s *memoryStore) row(id int64) *resourcePack {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clonePack(s.items[id])
}

func publishedLater(left, right *resourcePack) bool {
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

func clonePack(value *resourcePack) *resourcePack {
	if value == nil {
		return nil
	}
	cloned := *value
	cloned.Notes = cloneString(value.Notes)
	cloned.FileName = cloneString(value.FileName)
	cloned.StoredName = cloneString(value.StoredName)
	cloned.SHA256Hex = cloneString(value.SHA256Hex)
	cloned.CreatedBy = cloneString(value.CreatedBy)
	cloned.DisplayName = cloneString(value.DisplayName)
	cloned.Description = cloneString(value.Description)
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
