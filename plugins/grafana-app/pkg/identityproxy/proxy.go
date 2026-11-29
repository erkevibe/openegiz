package identityproxy

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/resource/httpadapter"
)

const (
	maxRequest  = 10 << 20
	maxResponse = 32 << 20
)

type settings struct {
	DittoURL            string   `json:"dittoURL"`
	ExtendedURL         string   `json:"extendedURL"`
	DittoDevopsUsername string   `json:"dittoDevopsUsername"`
	ForwardToken        string   `json:"forwardToken"`
	GroupsClaim         string   `json:"groupsClaim"`
	AdminGroups         []string `json:"adminGroups"`
}

type proxy struct {
	handler backend.CallResourceHandler
	settings
	ditto, extended *url.URL
	devopsPassword  string
	client          *http.Client
}

func New(_ context.Context, config backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
	s := settings{
		DittoDevopsUsername: "devops",
		ForwardToken:        "access",
		GroupsClaim:         "groups",
		AdminGroups:         []string{"openegiz-admins"},
	}
	if len(config.JSONData) > 0 && json.Unmarshal(config.JSONData, &s) != nil {
		return nil, errors.New("invalid Identity Proxy settings")
	}
	ditto, ok := baseURL(s.DittoURL)
	if !ok {
		return nil, errors.New("invalid Ditto URL")
	}
	extended, ok := baseURL(s.ExtendedURL)
	if !ok {
		return nil, errors.New("invalid Extended API URL")
	}
	if s.ForwardToken != "access" && s.ForwardToken != "id" {
		return nil, errors.New("forwardToken must be access or id")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DisableCompression = true
	p := &proxy{
		settings: s, ditto: ditto, extended: extended,
		devopsPassword: config.DecryptedSecureJSONData["dittoDevopsPassword"],
		client: &http.Client{
			Transport:     transport,
			Timeout:       60 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	p.handler = httpadapter.New(http.HandlerFunc(p.serveHTTP))
	return p, nil
}

func (p *proxy) CallResource(ctx context.Context, req *backend.CallResourceRequest, sender backend.CallResourceResponseSender) error {
	// Grafana builds URL from its decoded wildcard path. Give the adapter the
	// serialized path so a literal ? or # cannot change the query or route.
	if len(req.Body) > maxRequest {
		return sender.Send(&backend.CallResourceResponse{
			Status:  http.StatusRequestEntityTooLarge,
			Headers: map[string][]string{"Content-Type": {"application/json"}},
			Body:    []byte(`{"message":"request body too large"}`),
		})
	}
	resourceURL, err := url.Parse(req.URL)
	if err != nil {
		return sender.Send(&backend.CallResourceResponse{
			Status:  http.StatusBadRequest,
			Headers: map[string][]string{"Content-Type": {"application/json"}},
			Body:    []byte(`{"message":"invalid resource URL"}`),
		})
	}
	request := *req
	if resourceURL.Path == req.Path {
		request.Path = resourceURL.EscapedPath()
	}
	return p.handler.CallResource(ctx, &request, sender)
}

func baseURL(value string) (*url.URL, bool) {
	u, err := url.Parse(value)
	return u, err == nil && (u.Scheme == "http" || u.Scheme == "https") &&
		u.Hostname() != "" && u.User == nil && !u.ForceQuery && u.RawQuery == "" && !strings.Contains(value, "#")
}

func (p *proxy) Dispose() {
	p.client.CloseIdleConnections()
}

func (p *proxy) CheckHealth(context.Context, *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	if p.devopsPassword == "" {
		return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: "Ditto devops password is required"}, nil
	}
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "Identity Proxy is configured"}, nil
}

func validPath(u *url.URL) bool {
	if strings.Contains(strings.ToLower(u.EscapedPath()), "%2f") {
		return false
	}
	for _, segment := range strings.Split(strings.TrimPrefix(u.Path, "/"), "/") {
		if segment == "" || segment == "." || segment == ".." ||
			strings.ContainsAny(segment, "\\%") || strings.ContainsFunc(segment, unicode.IsControl) {
			return false
		}
	}
	return true
}

func validQuery(raw string) bool {
	values, err := url.ParseQuery(raw)
	if err != nil {
		return false
	}
	for key := range values {
		key = strings.ToLower(key)
		if key == "access_token" || key == "token" || key == "id_token" || strings.HasPrefix(key, "x-ditto-") {
			return false
		}
	}
	return true
}

func matchesPath(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}

func writeError(w http.ResponseWriter, code int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"message": message})
}

func (p *proxy) serveHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if r.URL.Path == "/" {
		writeError(w, http.StatusNotFound, "resource not found")
		return
	}
	if !validPath(r.URL) || !validQuery(r.URL.RawQuery) {
		writeError(w, http.StatusBadRequest, "invalid resource path or query")
		return
	}
	route, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	lowerRest := strings.ToLower(rest)
	dittoConnections := matchesPath(lowerRest, "api/2/connections")
	base := p.ditto
	switch {
	case route == "ditto" && strings.HasPrefix(rest, "api/2/") && !dittoConnections:
	case route == "devops" && dittoConnections:
	case route == "extended" && strings.HasPrefix(lowerRest, "api/"):
		if matchesPath(lowerRest, "api/connections") || matchesPath(lowerRest, "api/v1/connections") {
			writeError(w, http.StatusForbidden, "connection routes are restricted")
			return
		}
		if !strings.HasPrefix(rest, "api/") {
			writeError(w, http.StatusNotFound, "resource not found")
			return
		}
		base = p.extended
	default:
		writeError(w, http.StatusNotFound, "resource not found")
		return
	}

	token := accessToken(r.Header)
	if route == "devops" {
		user := backend.PluginConfigFromContext(r.Context()).User
		if user == nil || user.Role != "Admin" {
			writeError(w, http.StatusForbidden, "Grafana Admin role required")
			return
		}
	} else if p.ForwardToken == "id" {
		idToken := singleToken(r.Header, backend.OAuthIdentityIDTokenHeaderName)
		// Grafana does not clear a client X-Id-Token when the OAuth provider
		// supplies no ID token. Bind its subject and issuer to the stored access
		// token. The upstream still verifies the forwarded token.
		if !sameIdentity(token, idToken) {
			idToken = ""
		}
		token = idToken
	}
	if !validToken(token) {
		writeError(w, http.StatusUnauthorized, "OAuth token required")
		return
	}
	if route == "devops" {
		if !p.isCurrentAdmin(token) {
			writeError(w, http.StatusForbidden, "current IdP admin group membership required")
			return
		}
		if p.devopsPassword == "" {
			writeError(w, http.StatusServiceUnavailable, "Ditto devops password is required")
			return
		}
	}

	target := *base
	target.Path = strings.TrimRight(base.Path, "/") + "/" + rest
	_, rawRest, _ := strings.Cut(strings.TrimPrefix(r.URL.EscapedPath(), "/"), "/")
	target.RawPath = strings.TrimRight(base.EscapedPath(), "/") + "/" + rawRest
	target.RawQuery = r.URL.RawQuery
	p.forward(w, r, &target, route, token)
}

func (p *proxy) forward(w http.ResponseWriter, r *http.Request, target *url.URL, route, token string) {
	req, err := http.NewRequestWithContext(r.Context(), r.Method, target.String(), r.Body)
	if err != nil {
		writeError(w, http.StatusBadGateway, "upstream request failed")
		return
	}
	req.ContentLength = r.ContentLength
	copyHeaders(req.Header, r.Header, "Accept", "Content-Type", "If-Match", "If-None-Match")
	req.Header.Set("User-Agent", "") // Suppress the default Go User-Agent.
	if route == "devops" {
		req.SetBasicAuth(p.DittoDevopsUsername, p.devopsPassword)
	} else {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	res, err := p.client.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "upstream request failed")
		return
	}
	defer res.Body.Close()
	response, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil || len(response) > maxResponse {
		writeError(w, http.StatusBadGateway, "could not read upstream response")
		return
	}
	copyHeaders(w.Header(), res.Header, "Content-Type", "ETag", "Location")
	w.WriteHeader(res.StatusCode)
	_, _ = w.Write(response)
}

func copyHeaders(dst, src http.Header, names ...string) {
	for _, name := range names {
		for _, value := range src.Values(name) {
			dst.Add(name, value)
		}
	}
}
