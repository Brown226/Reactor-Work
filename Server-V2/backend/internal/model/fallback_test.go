package model

import (
	"context"
	"testing"
)

func TestResolveIncludesVisibleCompatibleFallback(t *testing.T) {
	primary := Model{
		ID: "primary-id", ModelID: "primary", OwnershipType: "system", Enabled: true,
		Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 1,
		AdvancedConfig:  AdvancedConfig{SupportsVision: true},
		FallbackModelID: "fallback-id",
	}
	fallback := Model{
		ID: "fallback-id", ModelID: "fallback", OwnershipType: "system", Enabled: true,
		Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 1,
		AdvancedConfig: AdvancedConfig{SupportsVision: true},
	}
	repo := &repositoryStub{models: []Model{primary, fallback}}
	service := NewService(repo).WithKeyAuthenticator(keyAuthenticatorStub{userID: "user-1"})
	target, err := service.Resolve(t.Context(), "mk_test", "primary-id")
	if err != nil {
		t.Fatal(err)
	}
	if target.Fallback == nil || target.Fallback.ID != fallback.ID || target.Fallback.UpstreamModelID != "fallback" {
		t.Fatalf("fallback target = %+v", target.Fallback)
	}
}

func TestResolveDropsUnavailableOrIncompatibleFallback(t *testing.T) {
	for _, tc := range []struct {
		name     string
		fallback Model
	}{
		{name: "not visible", fallback: Model{ID: "missing"}},
		{name: "protocol mismatch", fallback: Model{
			ID: "fallback-id", ModelID: "fallback", OwnershipType: "system", Enabled: true,
			Protocol: ProtocolAnthropic, Kind: KindText, CreditMultiplier: 1,
			AdvancedConfig: AdvancedConfig{SupportsVision: true},
		}},
		{name: "multiplier mismatch", fallback: Model{
			ID: "fallback-id", ModelID: "fallback", OwnershipType: "system", Enabled: true,
			Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 2,
			AdvancedConfig: AdvancedConfig{SupportsVision: true},
		}},
		{name: "vision mismatch", fallback: Model{
			ID: "fallback-id", ModelID: "fallback", OwnershipType: "system", Enabled: true,
			Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 1,
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			primary := Model{
				ID: "primary-id", ModelID: "primary", OwnershipType: "system", Enabled: true,
				Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 1,
				AdvancedConfig:  AdvancedConfig{SupportsVision: true},
				FallbackModelID: "fallback-id",
			}
			repo := &repositoryStub{models: []Model{primary, tc.fallback}}
			service := NewService(repo).WithKeyAuthenticator(keyAuthenticatorStub{userID: "user-1"})
			target, err := service.Resolve(t.Context(), "mk_test", "primary-id")
			if err != nil {
				t.Fatal(err)
			}
			if target.Fallback != nil {
				t.Fatalf("不兼容备用模型不应返回: %+v", target.Fallback)
			}
		})
	}
}

func TestCreateRejectsIncompatibleFallback(t *testing.T) {
	input := validInput()
	input.FallbackModelID = "fallback-id"
	input.Authorization = Authorization{UserIDs: []string{"user-1"}}
	repo := &repositoryStub{models: []Model{{
		ID: "fallback-id", ModelID: "fallback", OwnershipType: "system", Enabled: true,
		Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 2,
		AdvancedConfig: AdvancedConfig{SupportsVision: true},
	}}}
	service := NewService(repo)
	if _, err := service.Create(context.Background(), "admin-1", input); err == nil {
		t.Fatal("不同计费倍率的备用模型应被拒绝")
	}
}

func TestFallbackIncompatibilityRejectsImageModels(t *testing.T) {
	primary := Model{ID: "primary-id", Kind: KindImage, Protocol: ProtocolImage}
	fallback := Model{ID: "fallback-id", OwnershipType: "system", Enabled: true, Kind: KindImage, Protocol: ProtocolImage, CreditMultiplier: 1}
	service := NewService(&repositoryStub{models: []Model{fallback}})
	if err := service.validateFallbackConfig(t.Context(), Model{ID: "primary-id", Kind: KindImage, Protocol: ProtocolImage, FallbackModelID: "fallback-id"}); err == nil {
		t.Fatal("生图模型不应支持备用模型")
	}
	_ = primary
}

func TestFallbackCandidatesFiltersByMultiplierAndKind(t *testing.T) {
	repo := &repositoryStub{models: []Model{
		{ID: "a", ModelID: "a", DisplayName: "A", OwnershipType: "system", Enabled: true, Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 1},
		{ID: "b", ModelID: "b", DisplayName: "B", OwnershipType: "system", Enabled: true, Protocol: ProtocolOpenAIResponses, Kind: KindText, CreditMultiplier: 2},
		{ID: "c", ModelID: "c", DisplayName: "C", OwnershipType: "system", Enabled: true, Protocol: ProtocolAnthropic, Kind: KindText, CreditMultiplier: 1},
	}}
	service := NewService(repo)
	candidates, err := service.FallbackCandidates(t.Context(), ProtocolOpenAIResponses, KindText, "a", "1")
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 0 {
		t.Fatalf("候选应排除自身且过滤不同倍率: %+v", candidates)
	}
	candidates, err = service.FallbackCandidates(t.Context(), ProtocolOpenAIResponses, KindText, "", "2")
	if err != nil || len(candidates) != 1 || candidates[0].ID != "b" {
		t.Fatalf("候选过滤错误: %+v, %v", candidates, err)
	}
}
