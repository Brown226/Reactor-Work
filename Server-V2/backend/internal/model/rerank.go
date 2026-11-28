package model

import (
	"encoding/json"
	"errors"
)

func validateRerankModel(item *Model) error {
	if item.Protocol != ProtocolRerank || item.Provider != ProviderPassthrough {
		return errors.New("重排模型仅支持 passthrough + cohere_rerank")
	}
	if !item.AdvancedConfig.IsZero() || item.ImageConfig != nil || item.ImagePricing != nil ||
		item.VideoConfig != nil || item.VideoPricing != nil || item.EmbeddingConfig != nil {
		return errors.New("重排模型不能设置文本、生图、视频或向量配置")
	}
	if len(item.ProviderOptions) > 0 {
		var options map[string]json.RawMessage
		if json.Unmarshal(item.ProviderOptions, &options) != nil || options == nil {
			return errors.New("provider_options 必须是 JSON 对象")
		}
	}
	if item.CreditMultiplier == 0 {
		item.CreditMultiplier = 1
	}
	if item.CreditMultiplier <= 0 {
		return errors.New("credit_multiplier 必须大于 0")
	}
	return nil
}
