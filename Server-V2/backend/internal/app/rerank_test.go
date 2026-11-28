package app

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestRerankBillingWithoutOutputLimits(t *testing.T) {
	pool := designAppDatabase(t)
	ctx := t.Context()
	user, modelID := resource.ID(), resource.ID()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email) VALUES($1,'rerank','rerank@example.com')`, user); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO settings(key,value,updated_by_user_id) VALUES('billing','{"root_credits":"10000"}',$1)`, user); err != nil {
		t.Fatal(err)
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/rerank" {
			t.Errorf("upstream path = %q", r.URL.Path)
		}
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if string(body["model"]) != `"BAAI/bge-reranker-v2-m3"` {
			t.Errorf("upstream model = %s", body["model"])
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"rerank-1","results":[{"index":1,"relevance_score":0.9}],"usage":{"prompt_tokens":12,"total_tokens":12}}`)
	}))
	t.Cleanup(upstream.Close)

	if _, err := pool.Exec(ctx, `INSERT INTO models(id,ownership_type,owner_user_id,model_id,display_name,protocol,kind,provider,base_url,api_key,advanced_config)
		VALUES($1,'system',$2,'BAAI/bge-reranker-v2-m3','Reranker','cohere_rerank','rerank','passthrough',$3,'test','{}'::jsonb)`,
		modelID, user, upstream.URL); err != nil {
		t.Fatal(err)
	}
	charges := billing.NewService(pool)
	p := proxy.NewProxy(proxy.ResolverFunc(func(context.Context, string, string) (proxy.Target, error) {
		return proxy.Target{
			ModelID: modelID, Kind: "rerank", UserID: user,
			UpstreamModel: "BAAI/bge-reranker-v2-m3", Protocol: "cohere_rerank",
			BaseURL: upstream.URL + "/v1",
		}, nil
	}), slog.New(slog.NewTextHandler(io.Discard, nil))).WithBilling(modelBilling{service: charges})
	router := chi.NewRouter()
	p.Register(router)

	// max_tokens is not a rerank field; it must not trigger the chat output-limit
	// reservation check for this outputless model.
	req := httptest.NewRequest(http.MethodPost, "/v1/rerank",
		strings.NewReader(`{"model":"client-alias","query":"如何申请年假","documents":["文档 A","文档 B"],"top_n":1,"max_tokens":999999}`))
	req.Header.Set("User-Agent", "ohmyagent/test")
	req.Header.Set("Authorization", "Bearer client-key")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	transactionID := rec.Header().Get("X-Billing-Transaction-ID")
	if transactionID == "" {
		t.Fatal("缺少计费交易编号")
	}
	waitCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := p.Wait(waitCtx); err != nil {
		t.Fatal(err)
	}

	var status, amount string
	var input, output int64
	if err := pool.QueryRow(ctx, `SELECT t.status,t.amount::text,c.input_tokens,c.output_tokens
		FROM billing_transactions t JOIN model_calls c ON c.id=t.id WHERE t.id=$1`, transactionID).Scan(&status, &amount, &input, &output); err != nil {
		t.Fatal(err)
	}
	if status != "settled" || input != 12 || output != 0 || amount != "0.001200" {
		t.Fatalf("billing = status:%s amount:%s input:%d output:%d", status, amount, input, output)
	}
}
