package billing

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// 额度申请：用户提交，管理员审批。申请行是审批事实的唯一 owner；余额仍由
// credit_accounts + credit_ledger_entries 的现有写入路径负责（见 spec
// docs/未完成/未完成-额度申请与审批-spec-v1.md）。
type creditRequest struct {
	ID               string     `json:"id"`
	UserID           string     `json:"user_id"`
	UserName         string     `json:"user_name"`
	UserEmail        string     `json:"user_email"`
	Amount           Amount     `json:"amount"`
	Reason           string     `json:"reason"`
	Status           string     `json:"status"`
	RequestedAt      time.Time  `json:"requested_at"`
	ReviewedByUserID *string    `json:"reviewed_by_user_id"`
	ReviewedByName   *string    `json:"reviewed_by_name"`
	ReviewedAt       *time.Time `json:"reviewed_at"`
	ReviewNote       *string    `json:"review_note"`
}

const creditRequestSelect = `
SELECT cr.id, cr.user_id, u.name, u.email, cr.amount::text, cr.reason, cr.status,
       cr.requested_at, cr.reviewed_by_user_id, ru.name, cr.reviewed_at, cr.review_note
FROM credit_requests cr
JOIN users u ON u.id = cr.user_id
LEFT JOIN users ru ON ru.id = cr.reviewed_by_user_id`

func scanCreditRequest(row pgx.Row) (creditRequest, error) {
	var out creditRequest
	var amount string
	err := row.Scan(
		&out.ID, &out.UserID, &out.UserName, &out.UserEmail, &amount, &out.Reason,
		&out.Status, &out.RequestedAt, &out.ReviewedByUserID, &out.ReviewedByName,
		&out.ReviewedAt, &out.ReviewNote,
	)
	if err != nil {
		return out, err
	}
	out.Amount, err = ParseAmount(amount)
	return out, err
}

func (s *Service) creditRequest(ctx context.Context, q resource.Queryer, id string) (creditRequest, error) {
	return scanCreditRequest(q.QueryRow(ctx, creditRequestSelect+" WHERE cr.id = $1", id))
}

func validCreditStatus(status string) bool {
	return status == "pending" || status == "approved" || status == "rejected"
}

func (s *Service) listCreditRequests(w http.ResponseWriter, r *http.Request) {
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	if status != "" && !validCreditStatus(status) {
		resource.Fail(r.Context(), w, resource.Invalid("状态仅支持 pending、approved、rejected"))
		return
	}
	page, size := pageParams(r, 100)
	ctx := r.Context()
	var total int
	dbErr := s.pool.QueryRow(ctx, `SELECT count(*) FROM credit_requests WHERE ($1 = '' OR status = $1)`, status).Scan(&total)
	if dbErr != nil {
		resource.Fail(ctx, w, dbErr)
		return
	}
	rows, err := s.pool.Query(ctx,
		creditRequestSelect+` WHERE ($1 = '' OR cr.status = $1) ORDER BY cr.requested_at DESC LIMIT $2 OFFSET $3`,
		status, size, (page-1)*size)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer rows.Close()
	items := make([]creditRequest, 0, size)
	for rows.Next() {
		item, scanErr := scanCreditRequest(rows)
		if scanErr != nil {
			resource.Fail(ctx, w, scanErr)
			return
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, http.StatusOK, map[string]any{"items": items, "total": total})
}

func (s *Service) submitCreditRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Amount Amount `json:"amount"`
		Reason string `json:"reason"`
	}
	if err := resource.Decode(w, r, &in); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if in.Amount <= 0 {
		resource.Fail(r.Context(), w, resource.Invalid("申请积分必须大于 0"))
		return
	}
	if in.Reason == "" || len([]rune(in.Reason)) > 500 {
		resource.Fail(r.Context(), w, resource.Invalid("申请原因必填，且不超过 500 字"))
		return
	}
	u, _ := identity.UserFromContext(r.Context())
	var id string
	err := s.pool.QueryRow(r.Context(),
		`INSERT INTO credit_requests (user_id, amount, reason) VALUES ($1, $2, $3) RETURNING id`,
		u.ID, in.Amount.String(), in.Reason).Scan(&id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	request, err := s.creditRequest(r.Context(), s.pool, id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, request)
}

func (s *Service) myCreditRequests(w http.ResponseWriter, r *http.Request) {
	u, _ := identity.UserFromContext(r.Context())
	page, size := pageParams(r, 100)
	ctx := r.Context()
	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM credit_requests WHERE user_id = $1`, u.ID).Scan(&total); err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	rows, err := s.pool.Query(ctx,
		creditRequestSelect+` WHERE cr.user_id = $1 ORDER BY cr.requested_at DESC LIMIT $2 OFFSET $3`,
		u.ID, size, (page-1)*size)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer rows.Close()
	items := make([]creditRequest, 0, size)
	for rows.Next() {
		item, scanErr := scanCreditRequest(rows)
		if scanErr != nil {
			resource.Fail(ctx, w, scanErr)
			return
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, http.StatusOK, map[string]any{"items": items, "total": total})
}

func (s *Service) approveCreditRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Note string `json:"note"`
	}
	if err := resource.Decode(w, r, &in); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	in.Note = strings.TrimSpace(in.Note)
	if len([]rune(in.Note)) > 500 {
		resource.Fail(r.Context(), w, resource.Invalid("审批备注不超过 500 字"))
		return
	}
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	admin, _ := identity.UserFromContext(ctx)
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer rollback(ctx, tx, "approve_credit_request", "")

	var userID, amountText string
	err = tx.QueryRow(ctx,
		`UPDATE credit_requests
		 SET status = 'approved', reviewed_by_user_id = $2, reviewed_at = now(), review_note = NULLIF($3, '')
		 WHERE id = $1 AND status = 'pending'
		 RETURNING user_id, amount::text`,
		id, admin.ID, in.Note).Scan(&userID, &amountText)
	if errors.Is(err, pgx.ErrNoRows) {
		resource.Fail(ctx, w, fail(http.StatusConflict, "credit_request_not_pending", "申请不存在或已处理"))
		return
	}
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	amount, err := ParseAmount(amountText)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	p, err := s.policy(ctx, tx, false)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	account, err := s.ensureAccount(ctx, tx, userID, p)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	if account.Balance > maxAmount-amount {
		resource.Fail(ctx, w, resource.Invalid("账户余额超出允许范围"))
		return
	}
	if _, err = sqlc.New(tx).AdjustBalance(ctx, sqlc.AdjustBalanceParams{
		ID: account.ID, Balance: amount.String(),
	}); err == nil {
		err = ledger(ctx, tx, account.ID, "", "credit-request:"+id, "grant", "other",
			"额度申请通过", amount, "local", map[string]any{"request_id": id})
	}
	if err == nil {
		err = audit(ctx, tx, admin.ID, "approve_credit_request", userID,
			map[string]any{"request_id": id, "amount": amount.String()})
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	request, err := s.creditRequest(ctx, s.pool, id)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, http.StatusOK, request)
}

func (s *Service) rejectCreditRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Note string `json:"note"`
	}
	if err := resource.Decode(w, r, &in); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	in.Note = strings.TrimSpace(in.Note)
	if len([]rune(in.Note)) > 500 {
		resource.Fail(r.Context(), w, resource.Invalid("审批备注不超过 500 字"))
		return
	}
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	admin, _ := identity.UserFromContext(ctx)
	var userID string
	err := s.pool.QueryRow(ctx,
		`UPDATE credit_requests
		 SET status = 'rejected', reviewed_by_user_id = $2, reviewed_at = now(), review_note = NULLIF($3, '')
		 WHERE id = $1 AND status = 'pending'
		 RETURNING user_id`,
		id, admin.ID, in.Note).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		resource.Fail(ctx, w, fail(http.StatusConflict, "credit_request_not_pending", "申请不存在或已处理"))
		return
	}
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	request, err := s.creditRequest(ctx, s.pool, id)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, http.StatusOK, request)
}
