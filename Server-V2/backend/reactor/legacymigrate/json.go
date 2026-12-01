package legacymigrate

import "encoding/json"

func jsonUnmarshalObject(text string, out *map[string]any) error {
	if text == "" {
		return nil
	}
	return json.Unmarshal([]byte(text), out)
}

func jsonMarshal(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}
