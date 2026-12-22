package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/lakhansoni126/ridex/backend/internal/config"
	"github.com/lakhansoni126/ridex/backend/internal/service"
	"github.com/lakhansoni126/ridex/backend/internal/ws"
)

// Gin panics at registration on conflicting wildcard routes, which the
// compiler can't catch. Mounting the full router here fails fast in CI.
func TestMountRoutesAndAuthGate(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	svc := service.New(nil, config.Config{JWTSecret: "test-secret-test-secret-test-secret"}, ws.NewHub())
	(&API{Svc: svc}).Mount(r)

	cases := []struct {
		method, path string
		want         int
	}{
		{"GET", "/health", http.StatusOK},
		{"GET", "/api/v1/users/me", http.StatusUnauthorized},
		{"POST", "/api/v1/rides/join", http.StatusUnauthorized},
		{"DELETE", "/api/v1/friends/requests/abc", http.StatusUnauthorized},
		{"GET", "/api/v1/media/../../etc/passwd", http.StatusUnauthorized},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(c.method, c.path, nil))
		if w.Code != c.want {
			t.Errorf("%s %s = %d, want %d", c.method, c.path, w.Code, c.want)
		}
	}
}

// Only paths that never reach the database (the service has a nil pool).
func TestCreateLeadWithoutStore(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	svc := service.New(nil, config.Config{}, ws.NewHub())
	(&API{Svc: svc}).Mount(r)

	cases := []struct {
		name, body string
		want       int
	}{
		{"honeypot", `{"website":"http://spam.example"}`, http.StatusCreated},
		{"no consent", `{"name":"A","email":"a@b.co","vehicle":"car"}`, http.StatusBadRequest},
		{"too large", `{"message":"` + strings.Repeat("a", 9<<10) + `"}`, http.StatusRequestEntityTooLarge},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/leads", strings.NewReader(c.body)))
		if w.Code != c.want {
			t.Errorf("%s = %d, want %d", c.name, w.Code, c.want)
		}
	}
}

func TestWSTokenHeaderThenQuery(t *testing.T) {
	cases := []struct{ header, url, want string }{
		{"Bearer from-header", "/ws/location-shares", "from-header"},
		{"", "/ws/location-shares?token=from-query", "from-query"},
		{"Bearer from-header", "/ws/location-shares?token=from-query", "from-header"},
		{"", "/ws/location-shares", ""},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", c.url, nil)
		if c.header != "" {
			r.Header.Set("Authorization", c.header)
		}
		if got := wsToken(r); got != c.want {
			t.Errorf("wsToken(%q, %s) = %q, want %q", c.header, c.url, got, c.want)
		}
	}
}
