package main

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"
)

// upstream is one origin server. All mutable fields are guarded by mu because
// health checks, request paths, and the stats endpoint read them concurrently.
type upstream struct {
	name   string
	scheme string
	host   string

	mu        sync.Mutex
	healthy   bool
	failures  int
	openUntil time.Time
	lastError string

	circuitThreshold int
	circuitCooldown  time.Duration

	requests      int64
	successes     int64
	failuresTotal int64
	retries       int64
}

func (u *upstream) snapshot() upstreamSnapshot {
	u.mu.Lock()
	defer u.mu.Unlock()

	return upstreamSnapshot{
		Name:          u.name,
		Healthy:       u.healthy,
		CircuitOpen:   !u.openUntil.IsZero() && time.Now().Before(u.openUntil),
		Failures:      u.failures,
		Requests:      u.requests,
		Successes:     u.successes,
		FailuresTotal: u.failuresTotal,
		Retries:       u.retries,
		LastError:     u.lastError,
	}
}

func (u *upstream) recordSuccess() {
	u.mu.Lock()
	defer u.mu.Unlock()

	u.failures = 0
	u.openUntil = time.Time{}
	u.healthy = true
	u.successes++
}

func (u *upstream) recordFailure(err error) {
	u.mu.Lock()
	defer u.mu.Unlock()

	u.failures++
	u.failuresTotal++
	if err != nil {
		u.lastError = err.Error()
	}
	if u.failures >= u.circuitThreshold {
		u.openUntil = time.Now().Add(u.circuitCooldown)
	}
}

// circuitThreshold and circuitCooldown are copied into each upstream so a
// failure can be recorded without reaching back into the pool.
func (u *upstream) applyCircuitPolicy(threshold int, cooldown time.Duration) {
	u.circuitThreshold = threshold
	u.circuitCooldown = cooldown
}

type pool struct {
	cfg       *config
	upstreams []*upstream

	mu   sync.Mutex
	next int

	healthStop chan struct{}
	healthOnce sync.Once
}

func newPool(cfg *config) (*pool, error) {
	p := &pool{cfg: cfg}

	for _, raw := range cfg.Upstreams {
		parsed, err := url.Parse(raw)
		if err != nil {
			return nil, fmt.Errorf("invalid upstream %q: %w", raw, err)
		}
		if parsed.Scheme != "http" {
			return nil, fmt.Errorf("upstream %q must use http:// (TLS belongs behind this proxy)", raw)
		}
		if parsed.Host == "" {
			return nil, fmt.Errorf("upstream %q has no host", raw)
		}

		u := &upstream{
			name:          parsed.Host,
			scheme:        parsed.Scheme,
			host:          parsed.Host,
			healthy:       true,
			openUntil:     time.Time{},
			lastError:     "",
			requests:      0,
			successes:     0,
			failuresTotal: 0,
			retries:       0,
		}
		u.applyCircuitPolicy(cfg.CircuitThreshold, cfg.CircuitCooldown)
		p.upstreams = append(p.upstreams, u)
	}

	return p, nil
}

func (p *pool) startHealthChecks() {
	if p.cfg.HealthInterval <= 0 {
		return
	}

	p.healthStop = make(chan struct{})
	client := &http.Client{
		Timeout: p.cfg.HealthTimeout,
		Transport: &http.Transport{
			DisableKeepAlives: true,
		},
	}

	go func() {
		ticker := time.NewTicker(p.cfg.HealthInterval)
		defer ticker.Stop()

		p.checkAll(client)
		for {
			select {
			case <-p.healthStop:
				return
			case <-ticker.C:
				p.checkAll(client)
			}
		}
	}()
}

func (p *pool) stopHealthChecks() {
	p.healthOnce.Do(func() {
		if p.healthStop != nil {
			close(p.healthStop)
		}
	})
}

func (p *pool) checkAll(client *http.Client) {
	for _, u := range p.upstreams {
		p.checkOne(client, u)
	}
}

func (p *pool) checkOne(client *http.Client, u *upstream) {
	request, err := http.NewRequest(http.MethodGet, fmt.Sprintf("%s://%s/health", u.scheme, u.host), nil)
	if err != nil {
		u.markUnhealthy(err)
		return
	}

	response, err := client.Do(request)
	if err != nil {
		u.markUnhealthy(err)
		return
	}
	defer response.Body.Close()
	// The health client disables keep-alive, so closing the body is enough.

	if response.StatusCode >= 200 && response.StatusCode < 300 {
		u.markHealthy()
		return
	}

	u.markUnhealthy(fmt.Errorf("health %d", response.StatusCode))
}

func (u *upstream) markHealthy() {
	u.mu.Lock()
	defer u.mu.Unlock()

	u.healthy = true
	u.failures = 0
	u.openUntil = time.Time{}
}

func (u *upstream) markUnhealthy(err error) {
	u.mu.Lock()
	defer u.mu.Unlock()

	u.healthy = false
	if err != nil {
		u.lastError = err.Error()
	}
}

// selectUpstream returns the next healthy upstream that is not excluded by the
// current request. It returns nil when every upstream is unhealthy or cooling
// down after a circuit trip.
func (p *pool) selectUpstream(excluded map[*upstream]bool) *upstream {
	p.mu.Lock()
	defer p.mu.Unlock()

	now := time.Now()
	for attempt := 0; attempt < len(p.upstreams); attempt++ {
		u := p.upstreams[p.next]
		p.next = (p.next + 1) % len(p.upstreams)

		if excluded[u] {
			continue
		}

		u.mu.Lock()
		open := !u.openUntil.IsZero() && now.Before(u.openUntil)
		usable := u.healthy && !open
		if usable && !u.openUntil.IsZero() {
			// Half-open probe: reserve a window so a recovering upstream is not
			// flooded by every waiting request at once.
			u.openUntil = now.Add(u.circuitCooldown)
		}
		u.mu.Unlock()

		if usable {
			return u
		}
	}

	return nil
}

func (p *pool) snapshots() []upstreamSnapshot {
	out := make([]upstreamSnapshot, 0, len(p.upstreams))
	for _, u := range p.upstreams {
		out = append(out, u.snapshot())
	}
	return out
}

// clientIP returns the peer address without the port.
func clientIP(request *http.Request) string {
	host, _, err := net.SplitHostPort(request.RemoteAddr)
	if err != nil {
		return request.RemoteAddr
	}
	return host
}

var errNoUpstream = errors.New("no healthy upstream")
