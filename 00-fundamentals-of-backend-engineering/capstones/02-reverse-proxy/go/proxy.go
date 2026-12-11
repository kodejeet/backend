package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type upstreamSnapshot struct {
	Name          string `json:"name"`
	Healthy       bool   `json:"healthy"`
	CircuitOpen   bool   `json:"circuitOpen"`
	Failures      int    `json:"failures"`
	Requests      int64  `json:"requests"`
	Successes     int64  `json:"successes"`
	FailuresTotal int64  `json:"failuresTotal"`
	Retries       int64  `json:"retries"`
	LastError     string `json:"lastError"`
}

type proxy struct {
	cfg       *config
	pool      *pool
	transport *http.Transport

	startedAt    time.Time
	requests     atomic.Int64
	proxied      atomic.Int64
	errors       atomic.Int64
	retries      atomic.Int64
	inFlight     atomic.Int64
	shuttingDown atomic.Bool

	tunnelMu sync.Mutex
	tunnels  map[net.Conn]struct{}
}

func newProxy(cfg *config, pool *pool) *proxy {
	transport := &http.Transport{
		Proxy:               nil,
		DialContext:         (&net.Dialer{Timeout: cfg.UpstreamTimeout, KeepAlive: 30 * time.Second}).DialContext,
		MaxIdleConns:        512,
		MaxIdleConnsPerHost: 256,
		MaxConnsPerHost:     0,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: 5 * time.Second,
		// The proxy must not silently decompress bodies or add Accept-Encoding:
		// that would change what the client sees and break Content-Length.
		DisableCompression: true,
		ForceAttemptHTTP2:  false,
	}

	return &proxy{
		cfg:       cfg,
		pool:      pool,
		transport: transport,
		startedAt: time.Now(),
		tunnels:   make(map[net.Conn]struct{}),
	}
}

func (p *proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/__proxy/") {
		p.handleInternal(w, r)
		return
	}

	if isUpgradeRequest(r) {
		p.handleUpgrade(w, r)
		return
	}

	p.requests.Add(1)
	p.inFlight.Add(1)
	startedAt := time.Now()
	recorder := &statusWriter{ResponseWriter: w}
	defer p.inFlight.Add(-1)

	p.proxyRequest(recorder, r)

	if p.cfg.LogRequests {
		logJSON("info", "request", map[string]any{
			"method":     r.Method,
			"path":       r.URL.RequestURI(),
			"status":     recorder.status,
			"durationMs": float64(time.Since(startedAt).Microseconds()) / 1000,
			"inFlight":   p.inFlight.Load(),
		})
	}
}

// statusWriter records the status code for access logs while staying
// transparent to ResponseController (via Unwrap) and to direct writes.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *statusWriter) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(body)
}

func (w *statusWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (p *proxy) proxyRequest(w http.ResponseWriter, r *http.Request) {
	canRetry := r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions
	maxAttempts := 1
	if canRetry {
		maxAttempts += p.cfg.MaxRetries
	}

	excluded := make(map[*upstream]bool)
	var lastErr error
	attempted := 0

	for attempt := 0; attempt < maxAttempts; attempt++ {
		upstream := p.pool.selectUpstream(excluded)
		if upstream == nil {
			break
		}
		excluded[upstream] = true
		attempted++

		outcome, err := p.attempt(w, r, upstream, attempt, maxAttempts, canRetry)
		if outcome == attemptDone {
			return
		}

		lastErr = err
		p.retries.Add(1)
	}

	p.errors.Add(1)

	if attempted == 0 {
		writeError(w, http.StatusServiceUnavailable, "No healthy upstream")
		return
	}
	if isTimeout(lastErr) {
		writeError(w, http.StatusGatewayTimeout, "Upstream timeout")
		return
	}
	writeError(w, http.StatusBadGateway, "All upstream attempts failed")
}

type attemptOutcome int

const (
	attemptDone attemptOutcome = iota
	attemptRetry
)

func (p *proxy) attempt(
	w http.ResponseWriter,
	r *http.Request,
	upstream *upstream,
	attempt int,
	maxAttempts int,
	canRetry bool,
) (attemptOutcome, error) {
	ctx, cancel := context.WithTimeout(r.Context(), p.cfg.UpstreamTimeout)
	defer cancel()

	outgoing, err := p.outgoingRequest(ctx, r, upstream)
	if err != nil {
		upstream.recordFailure(err)
		writeError(w, http.StatusBadGateway, "Could not build upstream request")
		return attemptDone, err
	}

	response, err := p.transport.RoundTrip(outgoing)
	if err != nil {
		upstream.recordFailure(err)
		if canRetry && attempt < maxAttempts-1 && r.Context().Err() == nil {
			return attemptRetry, err
		}
		status := http.StatusBadGateway
		if isTimeout(err) {
			status = http.StatusGatewayTimeout
		}
		writeError(w, status, "Upstream request failed")
		return attemptDone, err
	}
	defer response.Body.Close()

	upstream.mu.Lock()
	upstream.requests++
	upstream.mu.Unlock()

	if canRetry && attempt < maxAttempts-1 && isRetryableStatus(response.StatusCode) {
		upstream.mu.Lock()
		upstream.retries++
		upstream.mu.Unlock()
		upstream.recordFailure(fmt.Errorf("status %d", response.StatusCode))
		// Drain a bounded amount so the connection can be reused; a large or
		// endless error body must not delay the retry.
		_, _ = io.CopyN(io.Discard, response.Body, 64<<10)
		return attemptRetry, fmt.Errorf("upstream status %d", response.StatusCode)
	}

	if response.StatusCode >= 500 {
		upstream.recordFailure(fmt.Errorf("status %d", response.StatusCode))
	} else {
		upstream.recordSuccess()
	}

	headers := filterHeaders(response.Header)
	headers.Set("Via", "1.1 "+serverName)
	headers.Set("X-Proxy-Upstream", upstream.name)
	if p.shuttingDown.Load() {
		headers.Set("Connection", "close")
	}

	copyHeader(w.Header(), headers)
	w.WriteHeader(response.StatusCode)
	p.proxied.Add(1)

	// Send headers immediately for streamed responses; leave Content-Length
	// responses to the normal buffered path.
	if response.ContentLength < 0 {
		_ = http.NewResponseController(w).Flush()
	}
	p.copyBody(w, response.Body)

	return attemptDone, nil
}

// copyBody avoids io.Copy's per-call 32 KiB allocation: at tens of thousands of
// responses per second that allocation is hundreds of MB/s of garbage.
var copyBufferPool = sync.Pool{
	New: func() any {
		buffer := make([]byte, 32*1024)
		return &buffer
	},
}

func (p *proxy) copyBody(destination io.Writer, source io.Reader) {
	buffer := copyBufferPool.Get().(*[]byte)
	defer copyBufferPool.Put(buffer)
	_, _ = io.CopyBuffer(destination, source, *buffer)
}

func (p *proxy) outgoingRequest(ctx context.Context, r *http.Request, upstream *upstream) (*http.Request, error) {
	outgoing := r.Clone(ctx)

	url := *r.URL
	url.Scheme = upstream.scheme
	url.Host = upstream.host
	outgoing.URL = &url
	outgoing.RequestURI = ""
	outgoing.Host = upstream.host
	outgoing.Close = false

	headers := filterHeaders(r.Header)

	forwardedFor := clientIP(r)
	if existing := r.Header.Get("X-Forwarded-For"); existing != "" {
		forwardedFor = existing + ", " + clientIP(r)
	}
	headers.Set("X-Forwarded-For", forwardedFor)
	headers.Set("X-Forwarded-Proto", "http")
	headers.Set("X-Forwarded-Host", r.Host)
	if headers.Get("X-Request-Id") == "" {
		headers.Set("X-Request-Id", newRequestID())
	}

	outgoing.Header = headers
	return outgoing, nil
}

// hopByHopHeaders are meaningful for a single connection and must not be
// forwarded by a proxy (RFC 9110 §7.6.1).
var hopByHopHeaders = []string{
	"Connection",
	"Proxy-Connection",
	"Keep-Alive",
	"Proxy-Authenticate",
	"Proxy-Authorization",
	"Te",
	"Trailer",
	"Transfer-Encoding",
	"Upgrade",
}

func filterHeaders(source http.Header) http.Header {
	filtered := make(http.Header, len(source))

	remove := make(map[string]bool, len(hopByHopHeaders)+4)
	for _, name := range hopByHopHeaders {
		remove[http.CanonicalHeaderKey(name)] = true
	}
	// Headers named in Connection are also hop-by-hop, e.g.
	// "Connection: keep-alive, X-Remove-Me".
	for _, token := range connectionTokens(source) {
		remove[http.CanonicalHeaderKey(token)] = true
	}

	for name, values := range source {
		if remove[http.CanonicalHeaderKey(name)] {
			continue
		}
		filtered[name] = append([]string(nil), values...)
	}

	return filtered
}

func connectionTokens(headers http.Header) []string {
	values := headers.Values("Connection")
	tokens := make([]string, 0, len(values))
	for _, value := range values {
		for _, token := range strings.Split(value, ",") {
			if token = strings.TrimSpace(token); token != "" {
				tokens = append(tokens, token)
			}
		}
	}
	return tokens
}

func copyHeader(destination, source http.Header) {
	for name, values := range source {
		for _, value := range values {
			destination.Add(name, value)
		}
	}
}

func isRetryableStatus(status int) bool {
	return status == http.StatusBadGateway || status == http.StatusServiceUnavailable || status == http.StatusGatewayTimeout
}

func isTimeout(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func isUpgradeRequest(r *http.Request) bool {
	if r.Header.Get("Upgrade") == "" {
		return false
	}
	for _, token := range connectionTokens(r.Header) {
		if strings.EqualFold(token, "upgrade") {
			return true
		}
	}
	return false
}

func writeError(w http.ResponseWriter, status int, message string) {
	body, err := json.Marshal(map[string]string{"error": message})
	if err != nil {
		http.Error(w, message, status)
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func newRequestID() string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	raw[6] = (raw[6] & 0x0f) | 0x40 // version 4
	raw[8] = (raw[8] & 0x3f) | 0x80 // variant 10

	encoded := hex.EncodeToString(raw[:])
	return encoded[0:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:32]
}

func (p *proxy) beginShutdown() {
	p.shuttingDown.Store(true)
}

func (p *proxy) trackTunnel(conn net.Conn) {
	p.tunnelMu.Lock()
	p.tunnels[conn] = struct{}{}
	p.tunnelMu.Unlock()
}

func (p *proxy) untrackTunnel(conn net.Conn) {
	p.tunnelMu.Lock()
	delete(p.tunnels, conn)
	p.tunnelMu.Unlock()
}

func (p *proxy) closeTunnels() {
	p.tunnelMu.Lock()
	tunnels := make([]net.Conn, 0, len(p.tunnels))
	for conn := range p.tunnels {
		tunnels = append(tunnels, conn)
	}
	p.tunnelMu.Unlock()

	for _, conn := range tunnels {
		_ = conn.Close()
	}
}
