package billing

import (
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestSwitchModelRecordsExecutedModelInCallAndLedger(t *testing.T) {
	service, user, primary := fixture(t)
	ctx := t.Context()
	fallback := resource.ID()
	if _, err := service.pool.Exec(ctx, `INSERT INTO models
		(id, ownership_type, display_name, model_id, protocol, kind, base_url, api_key, advanced_config,
		 credit_multiplier, owner_user_id)
		VALUES($1, 'system', '备用模型', 'fallback', 'openai_chat_completions', 'text',
			'https://fallback.example.com', 'test', '{"context_window_tokens":100000,"max_output_tokens":10000}',
			1, $2)`, fallback, user); err != nil {
		t.Fatal(err)
	}
	reservation, err := service.Begin(ctx, Request{
		UserID: user, ResourceID: primary, Category: "model", OutputLimit: 100, RequestHash: "fallback-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Start(ctx, reservation.ID); err != nil {
		t.Fatal(err)
	}
	if err := service.SwitchModel(ctx, reservation.ID, fallback); err != nil {
		t.Fatal(err)
	}
	if err := service.Finish(ctx, reservation.ID, Usage{
		Input: 10, Output: 5, Known: true, Result: "succeeded",
		RequestedModelID: primary, ExecutedModelID: fallback,
	}); err != nil {
		t.Fatal(err)
	}

	var callModel, transactionModel, itemName, executedUsage string
	if err := service.pool.QueryRow(ctx, `SELECT model_id FROM model_calls WHERE id=$1`, reservation.ID).Scan(&callModel); err != nil {
		t.Fatal(err)
	}
	if err := service.pool.QueryRow(ctx, `SELECT resource_id, item_name, coalesce(usage->>'executed_model_id','')
		FROM billing_transactions WHERE id=$1`, reservation.ID).Scan(&transactionModel, &itemName, &executedUsage); err != nil {
		t.Fatal(err)
	}
	if callModel != fallback || transactionModel != fallback || itemName != "备用模型" || executedUsage != fallback {
		t.Fatalf("实际执行模型记录错误: call=%s transaction=%s item=%s usage=%s", callModel, transactionModel, itemName, executedUsage)
	}

	var ledgerExecuted, ledgerItem string
	if err := service.pool.QueryRow(ctx, `SELECT coalesce(metadata->>'executed_model_id',''), item_name
		FROM credit_ledger_entries WHERE transaction_id=$1`, reservation.ID).Scan(&ledgerExecuted, &ledgerItem); err != nil {
		t.Fatal(err)
	}
	if ledgerExecuted != fallback || ledgerItem != "备用模型" {
		t.Fatalf("账本未记录实际执行模型: executed=%s item=%s", ledgerExecuted, ledgerItem)
	}
}
