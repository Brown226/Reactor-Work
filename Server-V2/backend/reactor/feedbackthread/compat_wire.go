package reactorfeedbackthread

import (
	"encoding/json"
	"fmt"
)

type legacyTicketContent struct {
	Description string `json:"description"`
	Category    string `json:"category"`
	Function    string `json:"function,omitempty"`
	Severity    string `json:"severity,omitempty"`
}

type legacyTicketSummary struct {
	TicketID     string              `json:"ticket_id"`
	DeviceMID    string              `json:"device_mid,omitempty"`
	Title        string              `json:"title"`
	Status       string              `json:"status"`
	CreatedAt    string              `json:"created_at"`
	UpdatedAt    string              `json:"updated_at"`
	Content      legacyTicketContent `json:"content"`
	ReporterName string              `json:"reporter_display,omitempty"`
}

type legacyTicketDetail struct {
	legacyTicketSummary
	Environment json.RawMessage    `json:"environment,omitempty"`
	Messages    []legacyMessage    `json:"messages"`
	Attachments []legacyAttachment `json:"attachments"`
}

type legacyMessageContent struct {
	Text string `json:"text"`
}

type legacyMessage struct {
	MessageID         string               `json:"message_id"`
	TicketID          string               `json:"ticket_id"`
	SenderType        string               `json:"sender_type"`
	AuthorDisplayName string               `json:"author_display_name,omitempty"`
	Content           legacyMessageContent `json:"content"`
	Attachments       []legacyAttachment   `json:"attachments"`
	CreatedAt         string               `json:"created_at"`
}

type legacyAttachment struct {
	AttachmentID string `json:"attachment_id"`
	TicketID     string `json:"ticket_id"`
	FileName     string `json:"file_name"`
	Kind         string `json:"kind"`
	Size         int64  `json:"size"`
	ContentType  string `json:"content_type,omitempty"`
	SHA256       string `json:"sha256,omitempty"`
	DownloadURL  string `json:"download_url,omitempty"`
	CreatedAt    string `json:"created_at"`
}

func summaryWire(ticket compatTicket) legacyTicketSummary {
	return legacyTicketSummary{
		TicketID:  ticket.ID,
		DeviceMID: deref(ticket.DeviceMID),
		Title:     ticket.displayTitle(),
		Status:    ticket.displayStatus(),
		CreatedAt: formatCompatTime(ticket.CreatedAt),
		UpdatedAt: formatCompatTime(ticket.UpdatedAt),
		Content: legacyTicketContent{
			Description: ticket.Content,
			Category:    ticket.displayType(),
			Function:    deref(ticket.Module),
			Severity:    deref(ticket.Severity),
		},
		ReporterName: deref(ticket.ReporterDisplay),
	}
}

func detailWire(ticket compatTicket, messages []compatMessage, attachments []compatAttachment) legacyTicketDetail {
	byMessage := make(map[string][]legacyAttachment)
	for _, attachment := range attachments {
		if attachment.MessageID == nil || *attachment.MessageID == "" {
			continue
		}
		byMessage[*attachment.MessageID] = append(byMessage[*attachment.MessageID],
			attachmentWire(attachment, publicAttachmentURL))
	}
	wireMessages := make([]legacyMessage, 0, len(messages))
	for _, message := range messages {
		wireMessages = append(wireMessages, legacyMessage{
			MessageID:         message.MessageID,
			TicketID:          message.FeedbackID,
			SenderType:        message.SenderType,
			AuthorDisplayName: deref(message.AuthorDisplayName),
			Content:           legacyMessageContent{Text: message.Body},
			Attachments:       append([]legacyAttachment{}, byMessage[message.MessageID]...),
			CreatedAt:         formatCompatTime(message.CreatedAt),
		})
	}
	wireAttachments := make([]legacyAttachment, 0, len(attachments))
	for _, attachment := range attachments {
		wireAttachments = append(wireAttachments, attachmentWire(attachment, publicAttachmentURL))
	}
	var environment json.RawMessage
	if ticket.EnvironmentJSON != "" {
		environment = json.RawMessage(ticket.EnvironmentJSON)
	}
	return legacyTicketDetail{
		legacyTicketSummary: summaryWire(ticket),
		Environment:         environment,
		Messages:            wireMessages,
		Attachments:         wireAttachments,
	}
}

func publicAttachmentURL(ticketID, attachmentID string) string {
	return fmt.Sprintf("/api/v1/feedback/ticket/%s/attachments/%s", ticketID, attachmentID)
}

func adminAttachmentURL(ticketID, attachmentID string) string {
	return fmt.Sprintf("/api/admin/v1/feedback/tickets/%s/attachments/%s/download", ticketID, attachmentID)
}

func attachmentWire(attachment compatAttachment, urlFor func(string, string) string) legacyAttachment {
	return legacyAttachment{
		AttachmentID: attachment.ID,
		TicketID:     attachment.FeedbackID,
		FileName:     attachment.FileName,
		Kind:         attachment.Kind,
		Size:         attachment.ByteSize,
		ContentType:  attachment.MIMEType,
		SHA256:       attachment.SHA256,
		DownloadURL:  urlFor(attachment.FeedbackID, attachment.ID),
		CreatedAt:    formatCompatTime(attachment.CreatedAt),
	}
}

type adminTicketSummary struct {
	ID                 string  `json:"id"`
	Title              string  `json:"title"`
	Type               string  `json:"type"`
	Severity           *string `json:"severity"`
	Module             *string `json:"module"`
	Status             string  `json:"status"`
	Unread             bool    `json:"unread"`
	ReporterDisplay    *string `json:"reporter_display"`
	ReporterUID        *string `json:"reporter_uid"`
	ReporterDept       *string `json:"reporter_dept"`
	DeviceMID          *string `json:"device_mid"`
	AssigneeID         *string `json:"assignee_id"`
	AssigneeDisplay    *string `json:"assignee_display"`
	LastUserActivityAt *string `json:"last_user_activity_at"`
	CreatedAt          string  `json:"created_at"`
	UpdatedAt          string  `json:"updated_at"`
}

type adminTicketDetail struct {
	adminTicketSummary
	Description string             `json:"description"`
	Contact     *string            `json:"contact"`
	Environment json.RawMessage    `json:"environment"`
	Locale      *string            `json:"locale"`
	Source      *string            `json:"source"`
	Messages    []adminMessage     `json:"messages"`
	Events      []adminEvent       `json:"events"`
	Attachments []legacyAttachment `json:"attachments"`
}

type adminMessage struct {
	ID                any     `json:"id"`
	MessageID         string  `json:"message_id"`
	SenderType        string  `json:"sender_type"`
	AuthorUserID      *string `json:"author_user_id"`
	AuthorDisplayName *string `json:"author_display_name"`
	Body              string  `json:"body"`
	IsStaff           bool    `json:"is_staff"`
	CreatedAt         string  `json:"created_at"`
}

type adminEvent struct {
	ID               int64           `json:"id"`
	Type             string          `json:"type"`
	Summary          string          `json:"summary"`
	ActorDisplayName *string         `json:"actor_display_name"`
	Payload          json.RawMessage `json:"payload"`
	CreatedAt        string          `json:"created_at"`
}

func adminSummaryWire(ticket compatTicket) adminTicketSummary {
	return adminTicketSummary{
		ID:                 ticket.ID,
		Title:              ticket.displayTitle(),
		Type:               ticket.displayType(),
		Severity:           ticket.Severity,
		Module:             ticket.Module,
		Status:             ticket.displayStatus(),
		Unread:             ticket.Unread,
		ReporterDisplay:    ticket.ReporterDisplay,
		ReporterUID:        ticket.ReporterUID,
		ReporterDept:       ticket.ReporterDept,
		DeviceMID:          ticket.DeviceMID,
		AssigneeID:         ticket.AssigneeID,
		AssigneeDisplay:    ticket.AssigneeDisplay,
		LastUserActivityAt: formatOptionalCompatTime(ticket.LastUserActivityAt),
		CreatedAt:          formatCompatTime(ticket.CreatedAt),
		UpdatedAt:          formatCompatTime(ticket.UpdatedAt),
	}
}

func adminDetailWire(ticket compatTicket, messages []compatMessage, events []compatEvent, attachments []compatAttachment) adminTicketDetail {
	wireMessages := make([]adminMessage, 0, len(messages))
	for _, message := range messages {
		var id any
		if message.ID > 0 {
			id = message.ID
		} else {
			id = message.MessageID
		}
		wireMessages = append(wireMessages, adminMessage{
			ID:                id,
			MessageID:         message.MessageID,
			SenderType:        message.SenderType,
			AuthorUserID:      message.AuthorUserID,
			AuthorDisplayName: message.AuthorDisplayName,
			Body:              message.Body,
			IsStaff:           message.SenderType == "staff" || message.SenderType == "admin",
			CreatedAt:         formatCompatTime(message.CreatedAt),
		})
	}
	wireEvents := make([]adminEvent, 0, len(events))
	for _, event := range events {
		wireEvents = append(wireEvents, adminEvent{
			ID:               event.ID,
			Type:             event.Type,
			Summary:          event.Summary,
			ActorDisplayName: event.ActorDisplayName,
			Payload:          event.Payload,
			CreatedAt:        formatCompatTime(event.CreatedAt),
		})
	}
	wireAttachments := make([]legacyAttachment, 0, len(attachments))
	for _, attachment := range attachments {
		wireAttachments = append(wireAttachments, attachmentWire(attachment, adminAttachmentURL))
	}
	var environment json.RawMessage
	if ticket.EnvironmentJSON != "" {
		environment = json.RawMessage(ticket.EnvironmentJSON)
	}
	return adminTicketDetail{
		adminTicketSummary: adminSummaryWire(ticket),
		Description:        ticket.Content,
		Contact:            ticket.Contact,
		Environment:        environment,
		Locale:             ticket.Locale,
		Source:             ticket.Source,
		Messages:           wireMessages,
		Events:             wireEvents,
		Attachments:        wireAttachments,
	}
}
