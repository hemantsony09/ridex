// Command cms manages the website CMS: the admin password, content import and a
// render of the public pages from fixture posts.
package main

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/lakhansoni126/ridex/backend/internal/cms"
	"github.com/lakhansoni126/ridex/backend/internal/config"
	"github.com/lakhansoni126/ridex/backend/internal/db"
	"golang.org/x/term"
)

const usage = "usage: cms admin | cms import <content dir> | cms render <out dir>"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 2 && args[0] == "render" { // needs no database
		gin.SetMode(gin.ReleaseMode)
		return cms.RenderFixtures(config.Load().SiteDir, args[1])
	}
	admin := len(args) == 1 && args[0] == "admin"
	if !admin && !(len(args) == 2 && args[0] == "import") {
		return errors.New(usage)
	}
	cfg := config.Load()
	ctx := context.Background()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return fmt.Errorf("database connect: %w", err)
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}
	store := cms.NewStore(pool)
	if !admin {
		return store.Import(ctx, args[1], cms.MediaDir(cfg.StorageRoot), func(format string, a ...any) {
			fmt.Printf(format+"\n", a...)
		})
	}

	fd := int(os.Stdin.Fd())
	if !term.IsTerminal(fd) {
		return errors.New("run this in an interactive terminal (docker compose exec without -T)")
	}
	read := func(prompt string) (string, error) {
		fmt.Print(prompt)
		b, err := term.ReadPassword(fd) // no echo
		fmt.Println()
		return string(b), err
	}
	first, err := read("New admin password (14 to 72 characters): ")
	if err != nil {
		return err
	}
	second, err := read("Repeat it: ")
	if err != nil {
		return err
	}
	if first != second {
		return errors.New("the passwords do not match")
	}
	if err := store.SetAdminPassword(ctx, first); err != nil {
		return err
	}
	fmt.Println("Password saved. All sessions were signed out.")
	return nil
}
