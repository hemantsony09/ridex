package service

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
)

// RunJanitor performs periodic cleanup until ctx is cancelled.
func (s *Svc) RunJanitor(ctx context.Context, every time.Duration) {
	s.cleanup(ctx)
	t := time.NewTicker(every)
	defer t.Stop()
	// Expired shares must drop off friends' maps sooner than the full cleanup.
	shares := time.NewTicker(time.Minute)
	defer shares.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.cleanup(ctx)
		case <-shares.C:
			s.expireShares(ctx)
		}
	}
}

// expireShares deactivates shares past their expiry and tells owner and viewers.
func (s *Svc) expireShares(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	rows, err := s.DB.Query(ctx, `
		UPDATE location_shares SET is_active=false
		WHERE is_active AND expires_at IS NOT NULL AND expires_at <= now()
		RETURNING id, owner_id`)
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("janitor job failed", "job", "expire_location_shares", "err", err)
		}
		return
	}
	var expired [][2]uuid.UUID // share, owner
	for rows.Next() {
		var id, owner uuid.UUID
		if err := rows.Scan(&id, &owner); err != nil {
			slog.Error("janitor job failed", "job", "expire_location_shares", "err", err)
			break
		}
		expired = append(expired, [2]uuid.UUID{id, owner})
	}
	rows.Close() // free the connection before notifying, which queries again
	if err := rows.Err(); err != nil {
		slog.Error("janitor job failed", "job", "expire_location_shares", "err", err)
	}
	for _, e := range expired {
		s.notifyShareEnded(ctx, e[1], e[0], nil)
	}
	if len(expired) > 0 {
		slog.Info("janitor", "job", "expire_location_shares", "rows", len(expired))
	}
}

func (s *Svc) cleanup(ctx context.Context) {
	s.wsLocation.Prune()
	s.login.Prune()
	s.register.Prune()
	s.lead.Prune()

	s.expireShares(ctx)

	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	jobs := []struct {
		name string
		sql  string
		args []any
	}{
		{"location_points_retention", `DELETE FROM location_points WHERE recorded_at < now() - make_interval(days => $1)`, []any{s.Cfg.LocationRetainDays}},
		{"refresh_tokens", `DELETE FROM refresh_tokens WHERE (expires_at < now() - interval '7 days') OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')`, nil},
	}
	for _, j := range jobs {
		if j.name == "location_points_retention" && s.Cfg.LocationRetainDays <= 0 {
			continue
		}
		tag, err := s.DB.Exec(ctx, j.sql, j.args...)
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("janitor job failed", "job", j.name, "err", err)
			}
			continue
		}
		if n := tag.RowsAffected(); n > 0 {
			slog.Info("janitor", "job", j.name, "rows", n)
		}
	}
}
