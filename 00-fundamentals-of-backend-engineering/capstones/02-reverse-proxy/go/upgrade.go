package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
)

// handleUpgrade tunnels a connection-level protocol upgrade (WebSocket is the
// common case). net/http cannot proxy this: the handler has to take over the
// client connection and copy bytes in both directions.
func (p *proxy) handleUpgrade(w http.ResponseWriter, r *http.Request) {
	upstream := p.pool.selectUpstream(nil)
	if upstream == nil {
		writeError(w, http.StatusServiceUnavailable, "No healthy upstream")
		return
	}

	hijacker, ok := w.(http.Hijacker)
	if !ok {
		writeError(w, http.StatusInternalServerError, "Connection hijacking is not supported")
		return
	}

	clientConn, clientBuffer, err := hijacker.Hijack()
	if err != nil {
		return
	}
	p.trackTunnel(clientConn)
	defer p.untrackTunnel(clientConn)

	target, err := net.DialTimeout("tcp", upstream.host, p.cfg.UpstreamTimeout)
	if err != nil {
		upstream.recordFailure(err)
		_ = clientConn.Close()
		return
	}

	var head strings.Builder
	fmt.Fprintf(&head, "%s %s HTTP/1.1\r\n", r.Method, r.URL.RequestURI())
	fmt.Fprintf(&head, "Host: %s\r\n", r.Host)
	for name, values := range r.Header {
		if strings.EqualFold(name, "Host") {
			continue
		}
		for _, value := range values {
			fmt.Fprintf(&head, "%s: %s\r\n", name, value)
		}
	}
	forwardedFor := clientIP(r)
	if existing := r.Header.Get("X-Forwarded-For"); existing != "" {
		forwardedFor = existing + ", " + clientIP(r)
	}
	fmt.Fprintf(&head, "X-Forwarded-For: %s\r\n", forwardedFor)
	fmt.Fprintf(&head, "X-Forwarded-Proto: http\r\n")
	fmt.Fprintf(&head, "X-Forwarded-Host: %s\r\n", r.Host)
	head.WriteString("\r\n")

	if _, err := io.WriteString(target, head.String()); err != nil {
		upstream.recordFailure(err)
		_ = target.Close()
		_ = clientConn.Close()
		return
	}

	// The client may have sent bytes that net/http already buffered while
	// parsing the upgrade request. Forward those before starting the copy.
	if buffered := clientBuffer.Reader.Buffered(); buffered > 0 {
		pending, peekErr := clientBuffer.Reader.Peek(buffered)
		if peekErr == nil {
			if _, writeErr := target.Write(pending); writeErr != nil {
				upstream.recordFailure(writeErr)
				_ = target.Close()
				_ = clientConn.Close()
				return
			}
			_, _ = clientBuffer.Reader.Discard(buffered)
		}
	}

	upstream.mu.Lock()
	upstream.requests++
	upstream.mu.Unlock()

	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(target, clientConn)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(clientConn, target)
		done <- struct{}{}
	}()

	<-done
	_ = clientConn.Close()
	_ = target.Close()
	<-done
}
