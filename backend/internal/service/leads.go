package service

import (
	"context"
	"strings"

	"github.com/lakhansoni126/ridex/backend/internal/httpx"
)

// Lead is a public website sign-up. Website is a honeypot humans never fill.
type Lead struct {
	Name    string `json:"name"`
	Email   string `json:"email"`
	Vehicle string `json:"vehicle"`
	City    string `json:"city"`
	Message string `json:"message"`
	Consent bool   `json:"consent"`
	Website string `json:"website"`
}

func normalizeLead(in Lead) (Lead, error) {
	if !in.Consent {
		return in, httpx.BadRequest("consent is required")
	}
	// Postgres rejects NUL bytes, which would otherwise surface as a 500.
	if strings.ContainsRune(in.Name+in.Email+in.City+in.Message, 0) {
		return in, httpx.BadRequest("invalid characters")
	}
	var err error
	if in.Email, err = NormalizeEmail(in.Email); err != nil {
		return in, err
	}
	if in.Name, err = TrimmedText("name", in.Name, 1, 80); err != nil {
		return in, err
	}
	if in.City, err = TrimmedText("city", in.City, 0, 80); err != nil {
		return in, err
	}
	if in.Message, err = TrimmedText("message", in.Message, 0, 1000); err != nil {
		return in, err
	}
	switch in.Vehicle {
	case "car", "bike", "both":
		return in, nil
	}
	return in, httpx.BadRequest("vehicle must be car, bike or both")
}

// CreateLead stores or updates a lead by email. A filled honeypot succeeds
// without storing anything. ip is used for abuse rate limiting ("" skips it).
func (s *Svc) CreateLead(ctx context.Context, ip string, in Lead) error {
	if ip != "" && !s.lead.Allow(ip) {
		return errTooManyAttempts
	}
	if in.Website != "" {
		return nil
	}
	in, err := normalizeLead(in)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(ctx, `
		INSERT INTO leads(email, name, vehicle, city, message)
		VALUES ($1,$2,$3,NULLIF($4,''),NULLIF($5,''))
		ON CONFLICT (email) DO UPDATE SET
		  name=EXCLUDED.name, vehicle=EXCLUDED.vehicle, city=EXCLUDED.city,
		  message=EXCLUDED.message, updated_at=now()`,
		in.Email, in.Name, in.Vehicle, in.City, in.Message)
	return err
}
