package main

import (
	"encoding/json"
	"net/http"
	"time"
)

type proxyStats struct {
	StartedAt     string             `json:"startedAt"`
	Requests      int64              `json:"requests"`
	Proxied       int64              `json:"proxied"`
	Errors        int64              `json:"errors"`
	Retries       int64              `json:"retries"`
	UptimeSeconds int64              `json:"uptimeSeconds"`
	InFlight      int64              `json:"inFlight"`
	Upstreams     []upstreamSnapshot `json:"upstreams"`
}

func (p *proxy) handleInternal(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/__proxy/health":
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":            true,
			"runtime":       "go",
			"uptimeSeconds": p.uptimeSeconds(),
		})

	case "/__proxy/stats":
		writeJSON(w, http.StatusOK, proxyStats{
			StartedAt:     p.startedAt.UTC().Format("2006-01-02T15:04:05.000Z"),
			Requests:      p.requests.Load(),
			Proxied:       p.proxied.Load(),
			Errors:        p.errors.Load(),
			Retries:       p.retries.Load(),
			UptimeSeconds: p.uptimeSeconds(),
			InFlight:      p.inFlight.Load(),
			Upstreams:     p.pool.snapshots(),
		})

	case "/__proxy/upstreams":
		writeJSON(w, http.StatusOK, map[string]any{
			"upstreams": p.pool.snapshots(),
		})

	default:
		writeError(w, http.StatusNotFound, "Not found")
	}
}

func (p *proxy) uptimeSeconds() int64 {
	return int64(time.Since(p.startedAt) / time.Second)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	body, err := json.Marshal(payload)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "Could not encode response")
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
