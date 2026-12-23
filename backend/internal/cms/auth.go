package cms

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

const (
	bcryptCost      = 12
	minPassword     = 14
	maxPassword     = 72 // bcrypt ignores anything longer
	sessionIdle     = 2 * time.Hour
	sessionAbsolute = 12 * time.Hour
)

// dummyHash equalizes login timing while no account exists.
var dummyHash = sync.OnceValue(func() []byte {
	b, _ := bcrypt.GenerateFromPassword([]byte("ridex-cms-timing-equalizer"), bcryptCost)
	return b
})

// SetAdminPassword creates or resets the single account and ends every session.
func (s *Store) SetAdminPassword(ctx context.Context, password string) error {
	if len(password) < minPassword || len(password) > maxPassword {
		return errors.New("password must be 14 to 72 bytes")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcryptCost)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO cms_admin(id, password_hash) VALUES (1,$1)
			ON CONFLICT (id) DO UPDATE SET password_hash=EXCLUDED.password_hash, updated_at=now()`, string(hash)); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM cms_sessions`)
		return err
	})
}

func (s *Store) checkPassword(ctx context.Context, password string) (bool, error) {
	var hash string
	err := s.db.QueryRow(ctx, `SELECT password_hash FROM cms_admin WHERE id=1`).Scan(&hash)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = bcrypt.CompareHashAndPassword(dummyHash(), []byte(password))
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil, nil
}

func hashSession(id string) string {
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:])
}

func sessionLive(created, lastSeen, now time.Time) bool {
	return now.Sub(lastSeen) < sessionIdle && now.Sub(created) < sessionAbsolute
}

// newSession returns a random id; only its hash is stored.
func (s *Store) newSession(ctx context.Context) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	id := base64.RawURLEncoding.EncodeToString(b)
	now := time.Now().UTC()
	if _, err := s.db.Exec(ctx, `DELETE FROM cms_sessions WHERE created_at < $1 OR last_seen_at < $2`,
		now.Add(-sessionAbsolute), now.Add(-sessionIdle)); err != nil {
		return "", err
	}
	_, err := s.db.Exec(ctx, `INSERT INTO cms_sessions(id_hash, created_at, last_seen_at) VALUES ($1,$2,$2)`, hashSession(id), now)
	return id, err
}

// useSession reports whether id is a live session and extends its idle time.
func (s *Store) useSession(ctx context.Context, id string) (bool, error) {
	var created, seen time.Time
	err := s.db.QueryRow(ctx, `SELECT created_at, last_seen_at FROM cms_sessions WHERE id_hash=$1`, hashSession(id)).Scan(&created, &seen)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	now := time.Now().UTC()
	if !sessionLive(created, seen, now) {
		return false, s.endSession(ctx, id)
	}
	_, err = s.db.Exec(ctx, `UPDATE cms_sessions SET last_seen_at=$2 WHERE id_hash=$1`, hashSession(id), now)
	return err == nil, err
}

func (s *Store) endSession(ctx context.Context, id string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM cms_sessions WHERE id_hash=$1`, hashSession(id))
	return err
}
