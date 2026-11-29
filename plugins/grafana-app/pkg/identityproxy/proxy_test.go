package identityproxy

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

type resourceResponse struct {
	backend.CallResourceResponse
}

func (r *resourceResponse) Send(response *backend.CallResourceResponse) error {
	r.CallResourceResponse = *response
	return nil
}

func call(t *testing.T, p *proxy, user *backend.User, method, resource string, headers http.Header, body []byte) resourceResponse {
	t.Helper()
	path, _, _ := strings.Cut(resource, "?")
	res := resourceResponse{}
	err := p.CallResource(t.Context(), &backend.CallResourceRequest{
		PluginContext: backend.PluginContext{User: user},
		Path:          path, URL: resource, Method: method, Headers: headers, Body: body,
	}, &res)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func testProxy(t *testing.T, base string, opts map[string]any, password string) *proxy {
	t.Helper()
	if opts == nil {
		opts = map[string]any{}
	}
	opts["dittoURL"] = base + "/ditto-base/"
	opts["extendedURL"] = base + "/extended-base/"
	data, err := json.Marshal(opts)
	if err != nil {
		t.Fatal(err)
	}
	instance, err := New(t.Context(), backend.DataSourceInstanceSettings{
		JSONData: data, DecryptedSecureJSONData: map[string]string{"dittoDevopsPassword": password},
	})
	if err != nil {
		t.Fatal(err)
	}
	p := instance.(*proxy)
	t.Cleanup(p.Dispose)
	return p
}

func jwt(claims string) string {
	return "e30." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + ".c2ln"
}

func TestForwardTokensAndHeaders(t *testing.T) {
	const query = "x=a%2Fb&x=a+b&fields=thingId,attributes"
	access := jwt(`{"iss":"test-issuer","sub":"alice","typ":"Bearer"}`)
	id := jwt(`{"iss":"test-issuer","sub":"alice","typ":"ID"}`)
	for _, tt := range []struct {
		name, route, mode, auth, idToken, target, wantToken string
		status                                              int
	}{
		{"missing", "ditto/api/2/things", "access", "", id, "", "", 401},
		{"non bearer", "ditto/api/2/things", "access", "Basic dGVzdA==", id, "", "", 401},
		{"access", "ditto/api/2/things", "access", "Bearer " + access, id, "/ditto-base/api/2/things", access, 201},
		{"ID", "extended/api/twins", "id", "Bearer " + access, id, "/extended-base/api/twins", id, 201},
		{"no ID fallback", "ditto/api/2/things", "id", "Bearer " + access, "", "", "", 401},
		{"ID without access", "ditto/api/2/things", "id", "", id, "", "", 401},
		{"different subject", "ditto/api/2/things", "id", "Bearer " + access, jwt(`{"iss":"test-issuer","sub":"bob"}`), "", "", 401},
		{"different issuer", "ditto/api/2/things", "id", "Bearer " + access, jwt(`{"iss":"other-issuer","sub":"alice"}`), "", "", 401},
	} {
		t.Run(tt.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tt.target == "" {
					t.Error("unexpected upstream request")
				}
				if r.Method != "POST" || r.URL.Path != tt.target || r.URL.RawQuery != query {
					t.Errorf("upstream request = %s %s", r.Method, r.URL)
				}
				if got := r.Header.Values("Authorization"); len(got) != 1 || got[0] != "Bearer "+tt.wantToken {
					t.Error("expected exactly one Authorization header with the selected token")
				}
				for _, header := range []string{"Accept", "Content-Type", "If-Match", "If-None-Match"} {
					if r.Header.Get(header) == "" {
						t.Errorf("missing allowed header %s", header)
					}
				}
				for _, header := range []string{"Cookie", "X-Grafana-Id", "X-Id-Token", "X-Ditto-Pre-Authenticated", "X-Forwarded-For"} {
					if r.Header.Get(header) != "" {
						t.Errorf("forwarded forbidden header %s", header)
					}
				}
				body, _ := io.ReadAll(r.Body)
				if string(body) != `{"entries":{}}` {
					t.Errorf("unexpected upstream body: %q", body)
				}
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("ETag", `"42"`)
				w.Header().Set("Location", "/api/2/policies/test:one")
				w.Header().Set("Set-Cookie", "test=value")
				w.WriteHeader(201)
				_, _ = io.WriteString(w, `{"ok":true}`)
			}))
			defer upstream.Close()
			p := testProxy(t, upstream.URL, map[string]any{"forwardToken": tt.mode}, "secret")
			headers := http.Header{}
			for header, value := range map[string]string{
				"Authorization": tt.auth, "X-Id-Token": tt.idToken, "Accept": "application/json",
				"Content-Type": "application/json", "If-Match": `"1"`, "If-None-Match": "*", "Cookie": "session=test",
				"X-Grafana-Id": "grafana-id", "X-Ditto-Pre-Authenticated": "oidc:group:openegiz-admins", "X-Forwarded-For": "127.0.0.1",
			} {
				headers.Set(header, value)
			}
			res := call(t, p, nil, "POST", tt.route+"?"+query, headers, []byte(`{"entries":{}}`))
			if res.Status != tt.status {
				t.Fatalf("status = %d, want %d (body %s)", res.Status, tt.status, res.Body)
			}
			if res.Status == 201 {
				got := http.Header(res.Headers)
				if string(res.Body) != `{"ok":true}` || got.Get("Content-Type") != "application/json" ||
					got.Get("ETag") != `"42"` || got.Get("Location") != "/api/2/policies/test:one" || got.Get("Set-Cookie") != "" {
					t.Errorf("unexpected response: %s %v", res.Body, got)
				}
			}
		})
	}
}

func TestAdminGating(t *testing.T) {
	now := time.Now().Unix()
	allowed := "Bearer " + jwt(fmt.Sprintf(`{"exp":%d,"groups":["openegiz-editors","openegiz-admins"]}`, now+3600))
	for _, tt := range []struct {
		name, role, auth, route string
		status                  int
		settings                map[string]any
	}{
		{"admin group", "Admin", allowed, "devops/api/2/connections", 200, nil},
		{"custom string group", "Admin", "Bearer " + jwt(fmt.Sprintf(`{"exp":%d,"roles":"dt-admin"}`, now+3600)), "devops/api/2/connections/id/logs", 200, map[string]any{"groupsClaim": "roles", "adminGroups": []string{"dt-admin"}, "forwardToken": "id"}},
		{"empty admin group list", "Admin", allowed, "devops/api/2/connections", 403, map[string]any{"adminGroups": []string{}}},
		{"no group", "Admin", "Bearer " + jwt(fmt.Sprintf(`{"exp":%d,"groups":["openegiz-editors"]}`, now+3600)), "devops/api/2/connections", 403, nil},
		{"expired", "Admin", "Bearer " + jwt(fmt.Sprintf(`{"exp":%d,"groups":"openegiz-admins"}`, now-3600)), "devops/api/2/connections", 403, nil},
		{"missing token", "Admin", "", "devops/api/2/connections", 401, nil},
		{"malformed token", "Admin", "Bearer malformed", "devops/api/2/connections", 403, nil},
		{"editor", "Editor", allowed, "devops/api/2/connections", 403, nil},
		{"viewer", "Viewer", allowed, "devops/api/2/connections", 403, nil},
		{"no user", "", allowed, "devops/api/2/connections", 403, nil},
		{"extended admin", "Admin", allowed, "extended/api/connections", 403, nil},
		{"extended viewer", "Viewer", allowed, "extended/API/V1/cOnNeCtIoNs/other", 403, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tt.status != 200 {
					t.Error("unexpected upstream request")
				}
				user, password, ok := r.BasicAuth()
				if !ok || user != "devops" || password != "secret" || len(r.Header.Values("Authorization")) != 1 || r.Header.Get("X-Id-Token") != "" {
					t.Error("expected only devops Basic credentials")
				}
				w.WriteHeader(200)
			}))
			defer upstream.Close()
			p := testProxy(t, upstream.URL, tt.settings, "secret")
			var user *backend.User
			if tt.role != "" {
				user = &backend.User{Role: tt.role}
			}
			res := call(t, p, user, "GET", tt.route, http.Header{"Authorization": {tt.auth}}, nil)
			if res.Status != tt.status {
				t.Fatalf("status = %d, want %d", res.Status, tt.status)
			}
		})
	}
}

func TestRejectInvalidResources(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("unexpected upstream request")
	}))
	defer upstream.Close()
	p := testProxy(t, upstream.URL, nil, "secret")
	for _, tt := range []struct {
		path, method string
		status       int
	}{
		{"anything/api", "GET", 404},
		{"ditto/health", "GET", 404},
		{"ditto/api/2/Connections", "GET", 404},
		{"ditto/api/2/%43onnections/id", "GET", 404},
		{"devops/api/2/policies", "GET", 404},
		{"extended/health", "GET", 404},
		{"ditto/api/2/things/../connections", "GET", 400},
		{"ditto/api/2/things/./connections", "GET", 400},
		{"ditto/api/2/things/%2E%2e/connections", "GET", 400},
		{"ditto/api/2/things/%252e%252e/connections", "GET", 400},
		{"ditto/api/2/things%2Fname", "GET", 400},
		{"ditto/api/2/things\\name", "GET", 400},
		{"ditto/api/2/things%5cname", "GET", 400},
		{"ditto/api/2/things%00", "GET", 400},
		{"ditto/api/2/things%1F", "GET", 400},
		{"ditto/api/2//things", "GET", 400},
		{"ditto/api/2/things/", "GET", 400},
		{"ditto/api/2/things?Access_Token=secret", "GET", 400},
		{"ditto/api/2/things?%74oken=secret", "GET", 400},
		{"ditto/api/2/things?ID_TOKEN=secret", "GET", 400},
		{"ditto/api/2/things?X-Ditto-Pre-Authenticated=oidc:alice", "GET", 400},
		{"ditto/api/2/things?bad=%", "GET", 400},
		{"ditto/api/2/things", "OPTIONS", 405},
	} {
		t.Run(tt.method+" "+tt.path, func(t *testing.T) {
			res := call(t, p, nil, tt.method, tt.path, http.Header{"Authorization": {"Bearer token"}}, nil)
			if res.Status != tt.status || !json.Valid(res.Body) {
				t.Errorf("status = %d, want %d, body = %q", res.Status, tt.status, res.Body)
			}
		})
	}
}

func TestDecodedGrafanaResourcePath(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ditto-base/api/2/things/test:one?part#other" || r.URL.RawQuery != "fields=thingId" {
			t.Errorf("unexpected upstream URL %s", r.URL)
		}
		w.WriteHeader(200)
	}))
	defer upstream.Close()
	p := testProxy(t, upstream.URL, nil, "secret")
	u := url.URL{Path: "ditto/api/2/things/test:one?part#other", RawQuery: "fields=thingId"}
	res := resourceResponse{}
	err := p.CallResource(t.Context(), &backend.CallResourceRequest{
		Path: u.Path, URL: u.String(), Method: "GET", Headers: map[string][]string{"Authorization": {"Bearer token"}},
	}, &res)
	if err != nil || res.Status != 200 {
		t.Fatalf("status = %d, error = %v", res.Status, err)
	}
}

func TestLimitsAndRedirects(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/ditto-base/api/2/redirect":
			w.Header().Set("Location", "/ditto-base/api/2/things")
			w.WriteHeader(307)
		case "/ditto-base/api/2/big":
			_, _ = io.WriteString(w, strings.Repeat("x", maxResponse+1))
		default:
			w.WriteHeader(200)
		}
	}))
	p := testProxy(t, upstream.URL, nil, "secret")
	for _, tt := range []struct {
		path, method string
		size, status int
		calls        int32
	}{
		{"things", "POST", maxRequest + 1, 413, 0},
		{"things", "POST", maxRequest, 200, 1},
		{"redirect", "GET", 0, 307, 1},
		{"big", "GET", 0, 502, 1},
	} {
		t.Run(tt.path+fmt.Sprint(tt.size), func(t *testing.T) {
			calls.Store(0)
			response := call(t, p, nil, tt.method, "ditto/api/2/"+tt.path, http.Header{"Authorization": {"Bearer token"}}, make([]byte, tt.size))
			if response.Status != tt.status || calls.Load() != tt.calls {
				t.Errorf("status = %d, calls = %d, want %d, %d", response.Status, calls.Load(), tt.status, tt.calls)
			}
			if tt.status == 307 && http.Header(response.Headers).Get("Location") != "/ditto-base/api/2/things" {
				t.Error("missing redirect's Location")
			}
		})
	}
	upstream.Close()
	response := call(t, p, nil, "GET", "ditto/api/2/things", http.Header{"Authorization": {"Bearer token"}}, nil)
	if response.Status != 502 || string(response.Body) != "{\"message\":\"upstream request failed\"}\n" {
		t.Errorf("unexpected response for closed upstream: %d %s", response.Status, response.Body)
	}
}

func TestSettingsAndHealth(t *testing.T) {
	for _, value := range []string{"", "file:///tmp/socket", "https://user:secret@example.com", "http://example.com?x=y", "http://example.com?", "https://example.com#frag", "https://example.com#"} {
		data, _ := json.Marshal(map[string]string{"dittoURL": value, "extendedURL": "http://example.com"})
		_, err := New(t.Context(), backend.DataSourceInstanceSettings{JSONData: data})
		if err == nil || err.Error() != "invalid Ditto URL" {
			t.Errorf("expected generic Ditto URL error for %q, got %v", value, err)
		}
	}
	p := testProxy(t, "http://example.com", nil, "")
	result, err := p.CheckHealth(context.Background(), nil)
	if err != nil || result.Status != backend.HealthStatusError {
		t.Errorf("missing password health = %v, %v", result, err)
	}
	p = testProxy(t, "https://example.com", nil, "secret")
	result, err = p.CheckHealth(context.Background(), nil)
	if err != nil || result.Status != backend.HealthStatusOk {
		t.Errorf("configured health = %v, %v", result, err)
	}
}
