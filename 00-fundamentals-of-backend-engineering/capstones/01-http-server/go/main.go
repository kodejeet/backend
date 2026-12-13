package main

// An HTTP/1.1 server built directly on net.Listen.
//
// This file intentionally does not use net/http. The goal is to see the
// protocol and the concurrency model: one goroutine per connection, a
// bufio.Reader for partial reads, and a hand-written response writer.

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const serverName = "go-http-from-scratch/1.0"

const httpDateLayout = "Mon, 02 Jan 2006 15:04:05 GMT"

var (
	host                     = envString("HOST", "127.0.0.1")
	port                     = envInt("PORT", 8080)
	maxHeaderBytes           = envInt("MAX_HEADER_BYTES", 16*1024)
	keepAliveTimeout         = envDurationMS("KEEP_ALIVE_TIMEOUT_MS", 5000)
	maxRequestsPerConn       = envInt("MAX_REQUESTS_PER_CONNECTION", 1000)
	shutdownGrace            = envDurationMS("SHUTDOWN_GRACE_MS", 5000)
	logRequests              = os.Getenv("LOG_REQUESTS") == "1"
	nextConnectionID   int64 = 0
)

var statusText = map[int]string{
	200: "OK",
	304: "Not Modified",
	400: "Bad Request",
	404: "Not Found",
	405: "Method Not Allowed",
	408: "Request Timeout",
	413: "Payload Too Large",
	431: "Request Header Fields Too Large",
	500: "Internal Server Error",
}

var routes = []string{
	"GET /",
	"GET /health",
	"GET /api/books?limit=&offset=",
	"GET /api/books/:id",
	"GET /api/echo",
	"GET /api/slow?ms=",
	"HEAD <any GET route>",
}

type book struct {
	ID     int    `json:"id"`
	Title  string `json:"title"`
	Author string `json:"author"`
	Year   int    `json:"year"`
}

var books = []book{
	{1, "Eloquent JavaScript", "Marijn Haverbeke", 2018},
	{2, "You Don't Know JS", "Kyle Simpson", 2015},
	{3, "Designing Data-Intensive Applications", "Martin Kleppmann", 2017},
	{4, "Operating Systems: Three Easy Pieces", "Remzi Arpaci-Dusseau", 2018},
	{5, "Systems Performance", "Brendan Gregg", 2020},
}

type request struct {
	method    string
	target    string
	version   string
	headers   map[string]string
	keepAlive bool
	hasBody   bool
}

type response struct {
	status  int
	headers map[string]string
	body    []byte
}

type connState struct {
	conn   net.Conn
	active atomic.Bool
}

type server struct {
	logger       *slog.Logger
	listener     net.Listener
	started      time.Time
	shuttingDown atomic.Bool
	active       atomic.Int64
	wg           sync.WaitGroup
	mu           sync.Mutex
	conns        map[*connState]struct{}
	acceptDone   chan struct{}
}

var (
	errBadRequest     = errors.New("bad request")
	errHeaderTooLarge = errors.New("header too large")
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	srv := &server{
		logger:     logger,
		started:    time.Now(),
		conns:      make(map[*connState]struct{}),
		acceptDone: make(chan struct{}),
	}

	address := net.JoinHostPort(host, strconv.Itoa(port))
	listener, err := net.Listen("tcp", address)
	if err != nil {
		logger.Error("listen failed", "error", err)
		os.Exit(1)
	}
	srv.listener = listener

	logger.Info("listening", "host", host, "port", port, "runtime", "go")
	go srv.acceptLoop()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()

	srv.shutdown()
}

func (s *server) acceptLoop() {
	defer close(s.acceptDone)

	for {
		conn, err := s.listener.Accept()
		if err != nil {
			if s.shuttingDown.Load() {
				return
			}
			s.logger.Error("accept failed", "error", err)
			continue
		}

		state := &connState{conn: conn}
		s.mu.Lock()
		s.conns[state] = struct{}{}
		s.mu.Unlock()

		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			s.handleConn(state)
		}()
	}
}

func (s *server) handleConn(state *connState) {
	defer func() {
		state.conn.Close()
		s.mu.Lock()
		delete(s.conns, state)
		s.mu.Unlock()
	}()

	reader := bufio.NewReaderSize(state.conn, maxHeaderBytes+4)
	writer := bufio.NewWriterSize(state.conn, 32*1024)
	connectionID := atomic.AddInt64(&nextConnectionID, 1)
	requestCount := 0

	for {
		state.conn.SetReadDeadline(time.Now().Add(keepAliveTimeout))

		req, err := readRequest(reader)
		if err != nil {
			if errors.Is(err, io.EOF) || isTimeout(err) {
				return
			}

			status := 400
			message := "Bad request"
			if errors.Is(err, errHeaderTooLarge) {
				status = 431
				message = "Request Header Fields Too Large"
			}

			state.active.Store(true)
			s.active.Add(1)
			writeResponse(writer, &request{method: "GET"}, errorResponse(status, message), false, connectionID, 0)
			writer.Flush()
			state.active.Store(false)
			s.active.Add(-1)
			return
		}

		requestCount++

		state.active.Store(true)
		s.active.Add(1)
		startedAt := time.Now()

		res := applyEtag(req, route(req, s.started))

		// Recompute after the handler: SIGTERM may have arrived while a slow
		// request was in flight. The response must then say Connection: close.
		keepAlive := req.keepAlive && !s.shuttingDown.Load() && requestCount < maxRequestsPerConn
		writeResponse(writer, req, res, keepAlive, connectionID, requestCount)
		writer.Flush()

		state.active.Store(false)
		s.active.Add(-1)

		if logRequests {
			s.logger.Info("request",
				"method", req.method,
				"path", req.target,
				"status", res.status,
				"durationMs", float64(time.Since(startedAt).Microseconds())/1000,
				"connectionId", connectionID,
			)
		}

		if !keepAlive {
			return
		}
	}
}

func (s *server) shutdown() {
	if !s.shuttingDown.CompareAndSwap(false, true) {
		return
	}

	s.logger.Info("shutdown started",
		"connections", s.connectionCount(),
		"activeRequests", s.active.Load(),
	)

	s.listener.Close()
	<-s.acceptDone

	// Idle keep-alive connections can be closed immediately. In-flight
	// requests are allowed to finish; their response will carry
	// "Connection: close" because shuttingDown is now true.
	s.mu.Lock()
	for state := range s.conns {
		if !state.active.Load() {
			state.conn.Close()
		}
	}
	s.mu.Unlock()

	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(shutdownGrace):
		s.mu.Lock()
		for state := range s.conns {
			state.conn.Close()
		}
		s.mu.Unlock()
		<-done
	}

	s.logger.Info("shutdown complete")
}

func (s *server) connectionCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.conns)
}

func readRequest(reader *bufio.Reader) (*request, error) {
	remaining := maxHeaderBytes

	// Read one CRLF-terminated line while enforcing the total header budget.
	// ReadString would happily buffer an unbounded line before we could check
	// it, so consume fixed-size fragments and stop the moment the budget is
	// exhausted.
	readLine := func() (string, error) {
		var builder strings.Builder
		for {
			fragment, err := reader.ReadSlice('\n')
			remaining -= len(fragment)
			if remaining < 0 {
				return "", errHeaderTooLarge
			}
			builder.Write(fragment)
			if err == nil {
				line := builder.String()
				return strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r"), nil
			}
			if errors.Is(err, bufio.ErrBufferFull) {
				continue
			}
			return "", err
		}
	}

	requestLine, err := readLine()
	if err != nil {
		return nil, err
	}

	parts := strings.Split(requestLine, " ")
	if len(parts) != 3 {
		return nil, errBadRequest
	}

	method, target, version := parts[0], parts[1], parts[2]
	if !validToken(method) || len(method) > 16 {
		return nil, errBadRequest
	}
	if version != "HTTP/1.0" && version != "HTTP/1.1" {
		return nil, errBadRequest
	}
	if !strings.HasPrefix(target, "/") {
		return nil, errBadRequest
	}

	headers := make(map[string]string)
	for {
		line, err := readLine()
		if err != nil {
			return nil, err
		}
		if line == "" {
			break
		}

		name, value, ok := strings.Cut(line, ":")
		if !ok {
			return nil, errBadRequest
		}
		name = strings.ToLower(strings.TrimSpace(name))
		if !validToken(name) {
			return nil, errBadRequest
		}
		value = strings.TrimSpace(value)
		if previous, exists := headers[name]; exists {
			headers[name] = previous + ", " + value
		} else {
			headers[name] = value
		}
	}

	if _, exists := headers["transfer-encoding"]; exists {
		return nil, errBadRequest
	}

	hasBody := false
	if rawLength, exists := headers["content-length"]; exists {
		length, err := strconv.Atoi(rawLength)
		if err != nil || length < 0 {
			return nil, errBadRequest
		}
		hasBody = length > 0
	}

	connection := strings.ToLower(headers["connection"])
	allowedMethod := method == "GET" || method == "HEAD"
	keepAlive := allowedMethod && ((version == "HTTP/1.1" && connection != "close") ||
		(version == "HTTP/1.0" && connection == "keep-alive"))

	return &request{
		method:    method,
		target:    target,
		version:   version,
		headers:   headers,
		keepAlive: keepAlive,
		hasBody:   hasBody,
	}, nil
}

func route(req *request, started time.Time) response {
	parsed, err := url.ParseRequestURI(req.target)
	if err != nil {
		return errorResponse(400, "Bad request")
	}

	if req.method != "GET" && req.method != "HEAD" {
		return jsonResponse(405, map[string]any{"error": "Method not allowed"},
			map[string]string{"Allow": "GET, HEAD"})
	}

	switch {
	case parsed.Path == "/":
		return jsonResponse(200, map[string]any{
			"name":    "http-server-capstone",
			"runtime": "go",
			"routes":  routes,
		})

	case parsed.Path == "/health":
		return jsonResponse(200, map[string]any{
			"ok":            true,
			"uptimeSeconds": int(time.Since(started).Seconds()),
		})

	case parsed.Path == "/api/books":
		limit, err := intQuery(parsed, "limit", 10, 1, 50)
		if err != nil {
			return errorResponse(400, err.Error())
		}
		offset, err := intQuery(parsed, "offset", 0, 0, 10000)
		if err != nil {
			return errorResponse(400, err.Error())
		}

		end := offset + limit
		if offset > len(books) {
			offset = len(books)
		}
		if end > len(books) {
			end = len(books)
		}

		return jsonResponse(200, map[string]any{
			"data": books[offset:end],
			"pagination": map[string]int{
				"total":  len(books),
				"limit":  limit,
				"offset": offset,
			},
		})

	case strings.HasPrefix(parsed.Path, "/api/books/"):
		rawID := strings.TrimPrefix(parsed.Path, "/api/books/")
		id, err := strconv.Atoi(rawID)
		if err != nil || strings.Contains(rawID, "/") {
			return errorResponse(404, "Book not found")
		}
		for _, item := range books {
			if item.ID == id {
				return jsonResponse(200, map[string]any{"data": item})
			}
		}
		return errorResponse(404, "Book not found")

	case parsed.Path == "/api/echo":
		query := make(map[string]string)
		for key, values := range parsed.Query() {
			query[key] = strings.Join(values, ",")
		}
		return jsonResponse(200, map[string]any{
			"method":  req.method,
			"path":    parsed.Path,
			"query":   query,
			"headers": req.headers,
		})

	case parsed.Path == "/api/slow":
		ms, err := intQuery(parsed, "ms", 100, 0, 5000)
		if err != nil {
			return errorResponse(400, err.Error())
		}
		time.Sleep(time.Duration(ms) * time.Millisecond)
		return jsonResponse(200, map[string]any{"ok": true, "sleptMs": ms})

	default:
		return errorResponse(404, "Not found")
	}
}

func intQuery(parsed *url.URL, key string, fallback, min, max int) (int, error) {
	raw := parsed.Query().Get(key)
	if raw == "" {
		return fallback, nil
	}
	if strings.HasPrefix(raw, "-") {
		return 0, fmt.Errorf("%s must be a non-negative integer", key)
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < min || value > max {
		return 0, fmt.Errorf("%s must be between %d and %d", key, min, max)
	}
	return value, nil
}

func applyEtag(req *request, res response) response {
	if res.status != 200 || len(res.body) == 0 {
		return res
	}

	etag := makeEtag(res.body)
	if res.headers == nil {
		res.headers = make(map[string]string)
	}
	res.headers["ETag"] = etag

	if req.headers["if-none-match"] == etag || req.headers["if-none-match"] == "*" {
		return response{
			status:  304,
			headers: map[string]string{"ETag": etag, "Cache-Control": "no-store"},
		}
	}

	return res
}

func jsonResponse(status int, value any, extraHeaders ...map[string]string) response {
	body, err := json.Marshal(value)
	if err != nil {
		return errorResponse(500, "Internal server error")
	}

	headers := map[string]string{
		"Content-Type":  "application/json; charset=utf-8",
		"Cache-Control": "no-store",
	}
	for _, extra := range extraHeaders {
		for key, value := range extra {
			headers[key] = value
		}
	}

	return response{status: status, headers: headers, body: body}
}

func errorResponse(status int, message string) response {
	return jsonResponse(status, map[string]string{"error": message})
}

func makeEtag(body []byte) string {
	digest := sha1.Sum(body)
	return fmt.Sprintf("\"%s\"", base64.RawURLEncoding.EncodeToString(digest[:])[:16])
}

func writeResponse(writer *bufio.Writer, req *request, res response, keepAlive bool, connectionID int64, requestCount int) {
	body := res.body
	if req.method == "HEAD" {
		body = nil
	}

	headers := map[string]string{
		"Date":           time.Now().UTC().Format(httpDateLayout),
		"Server":         serverName,
		"Content-Length": strconv.Itoa(len(res.body)),
		"Connection":     "close",
		"X-Request-Id":   fmt.Sprintf("%d-%d", connectionID, requestCount),
	}
	if res.status == 304 {
		// An empty 304 does not imply that the selected representation is empty.
		delete(headers, "Content-Length")
	}
	if keepAlive {
		headers["Connection"] = "keep-alive"
	}
	for key, value := range res.headers {
		headers[key] = value
	}

	fmt.Fprintf(writer, "HTTP/1.1 %d %s\r\n", res.status, statusText[res.status])
	names := make([]string, 0, len(headers))
	for name := range headers {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		fmt.Fprintf(writer, "%s: %s\r\n", name, headers[name])
	}
	fmt.Fprint(writer, "\r\n")
	writer.Write(body)
}

func validToken(value string) bool {
	if value == "" {
		return false
	}
	for _, character := range value {
		switch {
		case character >= 'a' && character <= 'z':
		case character >= 'A' && character <= 'Z':
		case character >= '0' && character <= '9':
		case strings.ContainsRune("!#$%&'*+-.^_`|~", character):
		default:
			return false
		}
	}
	return true
}

func isTimeout(err error) bool {
	var netError net.Error
	return errors.As(err, &netError) && netError.Timeout()
}

func envString(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func envInt(name string, fallback int) int {
	if value := os.Getenv(name); value != "" {
		if parsed, err := strconv.Atoi(value); err == nil {
			return parsed
		}
	}
	return fallback
}

func envDurationMS(name string, fallback int) time.Duration {
	return time.Duration(envInt(name, fallback)) * time.Millisecond
}
