package identityproxy

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func singleToken(headers http.Header, name string) string {
	values := headers.Values(name)
	if len(values) != 1 {
		return ""
	}
	return values[0]
}

func accessToken(headers http.Header) string {
	scheme, value, _ := strings.Cut(singleToken(headers, backend.OAuthIdentityTokenHeaderName), " ")
	if !strings.EqualFold(scheme, "Bearer") || !validToken(value) {
		return ""
	}
	return value
}

func validToken(value string) bool {
	return value != "" && !strings.Contains(value, ",") &&
		!strings.ContainsFunc(value, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}

func tokenClaims(token string) map[string]json.RawMessage {
	if !validToken(token) {
		return nil
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] == "" || parts[2] == "" {
		return nil
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil
	}
	var claims map[string]json.RawMessage
	if json.Unmarshal(payload, &claims) != nil {
		return nil
	}
	return claims
}

func sameIdentity(accessToken, idToken string) bool {
	access, id := tokenClaims(accessToken), tokenClaims(idToken)
	for _, claim := range []string{"iss", "sub"} {
		var a, b string
		if json.Unmarshal(access[claim], &a) != nil || json.Unmarshal(id[claim], &b) != nil || a == "" || a != b {
			return false
		}
	}
	return true
}

// Grafana injects the stored OAuth access token before calling the backend.
func (p *proxy) isCurrentAdmin(token string) bool {
	claims := tokenClaims(token)
	var exp float64
	if json.Unmarshal(claims["exp"], &exp) != nil ||
		exp <= float64(time.Now().UnixNano())/1e9 {
		return false
	}
	var groups []string
	if json.Unmarshal(claims[p.GroupsClaim], &groups) != nil {
		var group string
		if json.Unmarshal(claims[p.GroupsClaim], &group) != nil {
			return false
		}
		groups = []string{group}
	}
	for _, group := range groups {
		if group != "" && slices.Contains(p.AdminGroups, group) {
			return true
		}
	}
	return false
}
