package cms

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/lakhansoni126/ridex/backend/internal/httpx"
)

const (
	maxImageBytes = 5 << 20
	maxImageSide  = 2400 // what the editor downsizes to; this bounds decode memory
)

var imageNamePattern = regexp.MustCompile(`^[a-f0-9]{32}\.(jpg|png)$`)

// decodeMu keeps decode memory to one picture at a time.
var decodeMu sync.Mutex

type processedImage struct {
	Name          string
	Data          []byte
	Width, Height int
}

// processImage sniffs, bounds, then re-encodes a picture, which drops metadata
// and anything appended to the file. The name is a hash of the result.
// WebP is converted to JPEG by the editor; the stdlib cannot decode it.
func processImage(data []byte) (processedImage, error) {
	var out processedImage
	tooLarge := httpx.E(http.StatusRequestEntityTooLarge, "the picture is larger than 5 MB")
	if len(data) > maxImageBytes {
		return out, tooLarge
	}
	var decodeConfig func() (image.Config, error)
	var decode func() (image.Image, error)
	var encode func(*bytes.Buffer, image.Image) error
	var ext string
	switch http.DetectContentType(data) {
	case "image/jpeg":
		ext = ".jpg"
		decodeConfig = func() (image.Config, error) { return jpeg.DecodeConfig(bytes.NewReader(data)) }
		decode = func() (image.Image, error) { return jpeg.Decode(bytes.NewReader(data)) }
		encode = func(w *bytes.Buffer, m image.Image) error { return jpeg.Encode(w, m, &jpeg.Options{Quality: 85}) }
	case "image/png":
		ext = ".png"
		decodeConfig = func() (image.Config, error) { return png.DecodeConfig(bytes.NewReader(data)) }
		decode = func() (image.Image, error) { return png.Decode(bytes.NewReader(data)) }
		encode = func(w *bytes.Buffer, m image.Image) error { return png.Encode(w, m) }
	default:
		return out, httpx.E(http.StatusUnsupportedMediaType, "only JPEG or PNG pictures can be stored")
	}
	damaged := httpx.BadRequest("the picture is damaged")
	cfg, err := decodeConfig()
	if err != nil {
		return out, damaged
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxImageSide || cfg.Height > maxImageSide {
		return out, httpx.BadRequest("the picture is larger than 2400 pixels on one side")
	}
	decodeMu.Lock()
	defer decodeMu.Unlock()
	img, err := decode()
	if err != nil {
		return out, damaged
	}
	var buf bytes.Buffer
	if err := encode(&buf, img); err != nil {
		return out, err
	}
	if buf.Len() > maxImageBytes {
		return out, tooLarge
	}
	sum := sha256.Sum256(buf.Bytes())
	return processedImage{Name: hex.EncodeToString(sum[:16]) + ext, Data: buf.Bytes(), Width: cfg.Width, Height: cfg.Height}, nil
}

// saveImage writes a processed picture under dir, records it and returns its URL.
func (s *Store) saveImage(ctx context.Context, dir string, data []byte) (string, error) {
	img, err := processImage(data)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// Rename so a half-written file is never served under its final name.
	tmp, err := os.CreateTemp(dir, ".upload-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name()) // no-op after the rename
	_, err = tmp.Write(img.Data)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", err
	}
	if err := os.Chmod(tmp.Name(), 0o644); err != nil {
		return "", err
	}
	if err := os.Rename(tmp.Name(), filepath.Join(dir, img.Name)); err != nil {
		return "", err
	}
	_, err = s.db.Exec(ctx, `
		INSERT INTO cms_images(name, width, height, bytes) VALUES ($1,$2,$3,$4)
		ON CONFLICT (name) DO NOTHING`, img.Name, img.Width, img.Height, len(img.Data))
	if err != nil {
		return "", err
	}
	return "/uploads/" + img.Name, nil
}

// deleteImage removes a picture that no post (drafts included) or page mentions.
func (s *Store) deleteImage(ctx context.Context, dir, name string) error {
	err := s.write(ctx, func(tx pgx.Tx) error {
		var used bool
		// name has passed imageNamePattern, so it holds no LIKE wildcards.
		err := tx.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM cms_posts WHERE cover || body_md || schema_json LIKE '%' || $1 || '%')
			    OR EXISTS(SELECT 1 FROM cms_pages WHERE schema_json LIKE '%' || $1 || '%')`, name).Scan(&used)
		if err != nil {
			return err
		}
		if used {
			return httpx.Conflict("this picture is used by a post or page; remove it there and save first")
		}
		tag, err := tx.Exec(ctx, `DELETE FROM cms_images WHERE name=$1`, name)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.NotFound("picture not found")
		}
		return nil
	})
	if err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func (s *Store) imageURLs(ctx context.Context) ([]string, error) {
	rows, err := s.db.Query(ctx, `SELECT name FROM cms_images ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, "/uploads/"+name)
	}
	return out, rows.Err()
}
