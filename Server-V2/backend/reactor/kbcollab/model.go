package reactorkbcollab

import (
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type Actor struct {
	UserID string
	Admin  bool
}

type Publication struct {
	KBID             string     `json:"kb_id"`
	KBName           string     `json:"kb_name,omitempty"`
	Owner            *User      `json:"owner,omitempty"`
	IsPublic         bool       `json:"is_public"`
	Visibility       string     `json:"visibility"`
	ReviewStatus     string     `json:"review_status"`
	PendingAction    string     `json:"pending_action,omitempty"`
	SubmittedAt      *time.Time `json:"submitted_at,omitempty"`
	ReviewedBy       *User      `json:"reviewed_by,omitempty"`
	ReviewedAt       *time.Time `json:"reviewed_at,omitempty"`
	ReviewComment    string     `json:"review_comment,omitempty"`
	PublishedAt      *time.Time `json:"published_at,omitempty"`
	ReviewedByUserID string     `json:"reviewed_by_user_id,omitempty"`
}

type User struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

type SquareItem struct {
	ID                  string            `json:"id"`
	Name                string            `json:"name"`
	Description         string            `json:"description"`
	Owner               *User             `json:"owner,omitempty"`
	Tags                []resource.Object `json:"tags"`
	IsPublic            bool              `json:"is_public"`
	PublishedAt         *time.Time        `json:"published_at,omitempty"`
	CanRead             bool              `json:"can_read"`
	CanApply            bool              `json:"can_apply"`
	MyApplicationStatus string            `json:"my_application_status,omitempty"`
}

type Application struct {
	ID               string     `json:"id"`
	KBID             string     `json:"kb_id"`
	KBName           string     `json:"kb_name"`
	UserID           string     `json:"user_id"`
	UserName         string     `json:"user_name"`
	UserEmail        string     `json:"user_email"`
	Reason           string     `json:"reason"`
	Status           string     `json:"status"`
	ReviewComment    string     `json:"review_comment,omitempty"`
	ReviewedByUserID string     `json:"reviewed_by_user_id,omitempty"`
	ReviewedByName   string     `json:"reviewed_by_name,omitempty"`
	ReviewedAt       *time.Time `json:"reviewed_at,omitempty"`
	CreatedAt        time.Time  `json:"created_at"`
}

type Member struct {
	SubjectType string     `json:"subject_type"`
	UserID      string     `json:"user_id,omitempty"`
	UID         string     `json:"uid,omitempty"`
	GroupID     string     `json:"group_id,omitempty"`
	Name        string     `json:"name,omitempty"`
	Email       string     `json:"email,omitempty"`
	Role        string     `json:"role"`
	AccessLevel string     `json:"access_level"`
	Source      string     `json:"source"`
	GrantID     string     `json:"grant_id,omitempty"`
	AddedAt     *time.Time `json:"added_at,omitempty"`
}

type kbRecord struct {
	ID            string
	Name          string
	Description   string
	OwnershipType string
	OwnerUserID   string
	Enabled       bool
	CreatedAt     time.Time
	Public        bool
	ReviewStatus  string
	PendingAction string
	SubmittedAt   *time.Time
	ReviewedByID  *string
	ReviewedAt    *time.Time
	ReviewComment string
	PublishedAt   *time.Time
}

func (k kbRecord) canManage(actor Actor) bool {
	if actor.Admin {
		return true
	}
	return k.OwnershipType == "user" && k.OwnerUserID == actor.UserID
}

func (k kbRecord) publication() Publication {
	visibility := "private"
	if k.Public {
		visibility = "public"
	}
	result := Publication{
		KBID:          k.ID,
		KBName:        k.Name,
		Owner:         &User{ID: k.OwnerUserID},
		IsPublic:      k.Public,
		Visibility:    visibility,
		ReviewStatus:  k.ReviewStatus,
		PendingAction: k.PendingAction,
		SubmittedAt:   k.SubmittedAt,
		ReviewedAt:    k.ReviewedAt,
		ReviewComment: k.ReviewComment,
		PublishedAt:   k.PublishedAt,
	}
	if k.ReviewedByID != nil {
		result.ReviewedByUserID = *k.ReviewedByID
		result.ReviewedBy = &User{ID: *k.ReviewedByID}
	}
	return result
}
