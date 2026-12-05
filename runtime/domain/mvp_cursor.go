package domain

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"sync"
)

// Cursors are process-scoped and bind to the store. Restarting the host
// requires reading the first page again.
var mvpCursorKey = sync.OnceValues(func() ([32]byte, error) {
	var key [32]byte
	_, err := rand.Read(key[:])
	return key, err
})

func (s *Store) mvpCursorMAC(payload []byte) ([]byte, error) {
	key, err := mvpCursorKey()
	if err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, key[:])
	mac.Write([]byte(s.dir))
	mac.Write([]byte{0})
	mac.Write(payload)
	return mac.Sum(nil), nil
}

func (s *Store) mvpEncodeCursor(value any) (*string, error) {
	payload, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	signature, err := s.mvpCursorMAC(payload)
	if err != nil {
		return nil, err
	}
	token := base64.RawURLEncoding.EncodeToString(append(signature, payload...))
	return &token, nil
}

func (s *Store) mvpDecodeCursor(raw json.RawMessage, value any) error {
	bad := reject("cursor_invalid", "分页游标无效或与当前查询不符。")
	var token string
	if json.Unmarshal(raw, &token) != nil {
		return bad
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(decoded) <= sha256.Size || base64.RawURLEncoding.EncodeToString(decoded) != token {
		return bad
	}
	signature, payload := decoded[:sha256.Size], decoded[sha256.Size:]
	want, err := s.mvpCursorMAC(payload)
	if err != nil {
		return err
	}
	if !hmac.Equal(signature, want) || json.Unmarshal(payload, value) != nil {
		return bad
	}
	return nil
}
