package cms

import (
	"embed"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lakhansoni126/ridex/backend/internal/httpx"
	"github.com/lakhansoni126/ridex/backend/internal/middleware"
	"github.com/lakhansoni126/ridex/backend/internal/service"
)

const (
	// Addr is the CMS listener, separate from the app API.
	Addr = ":8001"

	adminHost    = "admin.goridex.in"
	adminOrigin  = "https://" + adminHost
	cookieName   = "__Host-ridex_admin"
	csp          = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
	maxJSONBytes = 1 << 20
	hashWait     = 2 * time.Second // for the bcrypt slot
)

//go:embed ui
var uiFS embed.FS

var assetTypes = map[string]string{
	"app.css":  "text/css; charset=utf-8",
	"app.js":   "text/javascript; charset=utf-8",
	"login.js": "text/javascript; charset=utf-8",
}

type server struct {
	store   *Store
	dir     string // uploaded pictures
	limiter *service.Limiter
	hashing chan struct{} // one bcrypt at a time
}

// MediaDir is where CMS pictures live under the storage root.
func MediaDir(storageRoot string) string { return filepath.Join(storageRoot, "cms") }

func newServer(db *pgxpool.Pool, storageRoot string) *server {
	return &server{
		store:   NewStore(db),
		dir:     MediaDir(storageRoot),
		limiter: service.NewLimiter(5, 15*time.Minute),
		hashing: make(chan struct{}, 1),
	}
}

// NewHTTPServer builds the CMS listener: the public website on goridex.in and
// the admin screens on admin.goridex.in. It touches neither the database nor the
// disk until a request needs them.
func NewHTTPServer(db *pgxpool.Pool, storageRoot, siteDir string) *http.Server {
	s := newServer(db, storageRoot)
	admin := s.routes()
	// The admin's store, so its saves drop the public cache at once.
	public := newSite(newCache(s.store, &s.store.changes), siteDir, MediaDir(storageRoot)).routes()
	return &http.Server{
		Addr: Addr,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if publicHosts[r.Host] {
				public.ServeHTTP(w, r)
				return
			}
			admin.ServeHTTP(w, r) // answers 404 to any other host
		}),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
}

func (s *server) routes() *gin.Engine {
	r := gin.New()
	// Same trust as the API: nginx on the host, reaching us over loopback or the docker bridge.
	_ = r.SetTrustedProxies([]string{"127.0.0.1", "::1", "172.16.0.0/12"})
	r.MaxMultipartMemory = 8 << 20
	r.Use(middleware.RequestID(), middleware.Recovery(), middleware.Logger(), guard)
	r.NoRoute(func(c *gin.Context) { c.JSON(http.StatusNotFound, gin.H{"detail": "not found"}) })

	r.GET("/login", func(c *gin.Context) {
		c.Header("Clear-Site-Data", `"storage"`)
		s.asset(c, "login.html", "text/html; charset=utf-8")
	})
	r.POST("/login", s.login)
	r.GET("/assets/:name", func(c *gin.Context) {
		ct, ok := assetTypes[c.Param("name")]
		if !ok {
			httpx.Fail(c, httpx.NotFound("not found"))
			return
		}
		s.asset(c, c.Param("name"), ct)
	})

	a := r.Group("/", s.requireSession)
	a.GET("/", func(c *gin.Context) { s.asset(c, "app.html", "text/html; charset=utf-8") })
	a.POST("/logout", s.logout)
	a.GET("/uploads/:name", func(c *gin.Context) {
		if !imageNamePattern.MatchString(c.Param("name")) {
			httpx.Fail(c, httpx.NotFound("not found"))
			return
		}
		c.File(filepath.Join(s.dir, c.Param("name")))
	})

	a.GET("/api/posts", func(c *gin.Context) {
		posts, err := s.store.Posts(c.Request.Context())
		reply(c, posts, err)
	})
	a.GET("/api/posts/:id", func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil {
			httpx.Fail(c, httpx.NotFound("post not found"))
			return
		}
		p, err := s.store.Post(c.Request.Context(), id)
		reply(c, p, err)
	})
	a.DELETE("/api/posts/:id", func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil {
			httpx.Fail(c, httpx.NotFound("post not found"))
			return
		}
		if err := s.store.DeletePost(c.Request.Context(), id); err != nil {
			httpx.Fail(c, err)
			return
		}
		httpx.NoContent(c)
	})
	a.POST("/api/posts", func(c *gin.Context) {
		var in Post
		if httpx.Bind(c, &in) {
			p, err := s.store.SavePost(c.Request.Context(), in)
			reply(c, p, err)
		}
	})
	a.POST("/api/preview", func(c *gin.Context) {
		var in struct {
			Body string `json:"body"`
		}
		if httpx.Bind(c, &in) {
			html, _, err := Render(in.Body)
			reply(c, gin.H{"html": string(html)}, err)
		}
	})
	a.GET("/api/images", func(c *gin.Context) {
		urls, err := s.store.imageURLs(c.Request.Context())
		reply(c, urls, err)
	})
	a.POST("/api/images", s.upload)
	a.DELETE("/api/images/:name", func(c *gin.Context) {
		name := c.Param("name")
		if !imageNamePattern.MatchString(name) {
			httpx.Fail(c, httpx.NotFound("picture not found"))
			return
		}
		if err := s.store.deleteImage(c.Request.Context(), s.dir, name); err != nil {
			httpx.Fail(c, err)
			return
		}
		httpx.NoContent(c)
	})
	a.GET("/api/pages", s.pages)
	a.POST("/api/pages", func(c *gin.Context) {
		var in PageSEO
		if httpx.Bind(c, &in) {
			p, err := s.store.SavePage(c.Request.Context(), in)
			reply(c, p, err)
		}
	})
	a.GET("/api/robots", func(c *gin.Context) {
		robots, err := s.store.Robots(c.Request.Context())
		reply(c, robots, err)
	})
	a.POST("/api/robots", func(c *gin.Context) {
		var in Robots
		if httpx.Bind(c, &in) {
			robots, err := s.store.SaveRobots(c.Request.Context(), in)
			reply(c, robots, err)
		}
	})
	return r
}

// guard applies the host check, security headers, Origin check and body cap.
func guard(c *gin.Context) {
	h := c.Writer.Header()
	h.Set("Content-Security-Policy", csp)
	h.Set("Referrer-Policy", "same-origin")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Robots-Tag", "noindex, nofollow")
	h.Set("Cache-Control", "no-store")
	h.Set("Strict-Transport-Security", "max-age=31536000")
	if c.Request.Host != adminHost {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"detail": "not found"})
		return
	}
	if m := c.Request.Method; m != http.MethodGet && m != http.MethodHead && c.GetHeader("Origin") != adminOrigin {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"detail": "bad origin"})
		return
	}
	limit := int64(maxJSONBytes)
	if c.Request.URL.Path == "/api/images" {
		limit = maxImageBytes + (64 << 10)
	}
	middleware.BodyLimit(limit)(c)
}

func reply(c *gin.Context, v any, err error) {
	if err != nil {
		httpx.Fail(c, err)
		return
	}
	httpx.OK(c, v)
}

func (s *server) asset(c *gin.Context, name, contentType string) {
	b, err := uiFS.ReadFile("ui/" + name)
	if err != nil {
		httpx.Fail(c, err)
		return
	}
	c.Data(http.StatusOK, contentType, b)
}

func setSessionCookie(c *gin.Context, value string, maxAge int) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name: cookieName, Value: value, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode,
	})
}

func (s *server) requireSession(c *gin.Context) {
	ok := false
	if id, err := c.Cookie(cookieName); err == nil && id != "" {
		if ok, err = s.store.useSession(c.Request.Context(), id); err != nil {
			httpx.Fail(c, err)
			return
		}
	}
	if ok {
		c.Next()
		return
	}
	if c.FullPath() == "/" {
		c.Redirect(http.StatusSeeOther, "/login")
		c.Abort()
		return
	}
	c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"detail": "please sign in"})
}

func (s *server) login(c *gin.Context) {
	ip := c.ClientIP()
	s.limiter.Prune()
	if !s.limiter.Allow(ip) {
		httpx.Fail(c, httpx.E(http.StatusTooManyRequests, "too many attempts, try again in 15 minutes"))
		return
	}
	var in struct {
		Password string `json:"password"`
	}
	if !httpx.Bind(c, &in) {
		return
	}
	wrong := httpx.E(http.StatusUnauthorized, "wrong password")
	if len(in.Password) > maxPassword {
		httpx.Fail(c, wrong)
		return
	}
	ctx := c.Request.Context()
	select {
	case s.hashing <- struct{}{}:
	case <-ctx.Done():
		return
	case <-time.After(hashWait):
		httpx.Fail(c, httpx.E(http.StatusServiceUnavailable, "sign-in is busy, try again shortly"))
		return
	}
	ok, err := s.store.checkPassword(ctx, in.Password)
	<-s.hashing
	if err != nil {
		httpx.Fail(c, err)
		return
	}
	if !ok {
		httpx.Fail(c, wrong)
		return
	}
	id, err := s.store.newSession(ctx)
	if err != nil {
		httpx.Fail(c, err)
		return
	}
	s.limiter.Reset(ip)
	setSessionCookie(c, id, int(sessionAbsolute/time.Second))
	httpx.NoContent(c)
}

func (s *server) logout(c *gin.Context) {
	if id, err := c.Cookie(cookieName); err == nil {
		if err := s.store.endSession(c.Request.Context(), id); err != nil {
			httpx.Fail(c, err)
			return
		}
	}
	setSessionCookie(c, "", -1)
	httpx.NoContent(c)
}

func (s *server) upload(c *gin.Context) {
	fh, err := c.FormFile("image")
	if err != nil {
		httpx.Fail(c, httpx.BadRequest("choose a picture of at most 5 MB"))
		return
	}
	f, err := fh.Open()
	if err != nil {
		httpx.Fail(c, httpx.BadRequest("could not read upload"))
		return
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxImageBytes+1))
	if err != nil {
		httpx.Fail(c, httpx.BadRequest("could not read upload"))
		return
	}
	url, err := s.store.saveImage(c.Request.Context(), s.dir, data)
	reply(c, gin.H{"url": url}, err)
}

func (s *server) pages(c *gin.Context) {
	type row struct {
		PageSEO
		Path         string `json:"path"`
		DefaultTitle string `json:"default_title"`
		MustIndex    bool   `json:"must_index"`
	}
	out := []row{}
	for _, p := range Pages {
		seo, err := s.store.PageSEO(c.Request.Context(), p.Key)
		if err != nil {
			httpx.Fail(c, err)
			return
		}
		out = append(out, row{PageSEO: seo, Path: p.Path, DefaultTitle: p.Title, MustIndex: p.MustIndex})
	}
	httpx.OK(c, out)
}
