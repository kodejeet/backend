package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const serverName = "go-reverse-proxy/1.0"

type config struct {
	Host             string
	Port             int
	Upstreams        []string
	UpstreamTimeout  time.Duration
	MaxRetries       int
	HealthInterval   time.Duration
	HealthTimeout    time.Duration
	CircuitThreshold int
	CircuitCooldown  time.Duration
	ShutdownGrace    time.Duration
	LogRequests      bool
}

func loadConfig() (*config, error) {
	cfg := &config{
		Host:             envString("HOST", "127.0.0.1"),
		Port:             envInt("PORT", 8080),
		UpstreamTimeout:  envMillis("UPSTREAM_TIMEOUT_MS", 5000),
		MaxRetries:       envInt("MAX_RETRIES", 2),
		HealthInterval:   envMillis("HEALTH_INTERVAL_MS", 2000),
		HealthTimeout:    envMillis("HEALTH_TIMEOUT_MS", 1000),
		CircuitThreshold: envInt("CIRCUIT_FAILURE_THRESHOLD", 3),
		CircuitCooldown:  envMillis("CIRCUIT_COOLDOWN_MS", 5000),
		ShutdownGrace:    envMillis("SHUTDOWN_GRACE_MS", 5000),
		LogRequests:      os.Getenv("LOG_REQUESTS") == "1",
	}

	raw := strings.TrimSpace(os.Getenv("UPSTREAMS"))
	if raw == "" {
		return nil, errors.New("UPSTREAMS is required, for example http://127.0.0.1:9001,http://127.0.0.1:9002")
	}

	for _, value := range strings.Split(raw, ",") {
		cfg.Upstreams = append(cfg.Upstreams, strings.TrimSpace(value))
	}

	return cfg, nil
}

func envString(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func envInt(name string, fallback int) int {
	value := os.Getenv(name)
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func envMillis(name string, fallback int) time.Duration {
	return time.Duration(envInt(name, fallback)) * time.Millisecond
}

func logJSON(level, message string, fields map[string]any) {
	entry := map[string]any{
		"time":    time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		"level":   level,
		"message": message,
	}
	for key, value := range fields {
		entry[key] = value
	}
	encoded, err := json.Marshal(entry)
	if err != nil {
		log.Printf("could not encode log entry: %v", err)
		return
	}
	fmt.Fprintf(os.Stdout, "%s\n", encoded)
}

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("configuration error: %v", err)
	}

	pool, err := newPool(cfg)
	if err != nil {
		log.Fatalf("configuration error: %v", err)
	}

	handler := newProxy(cfg, pool)
	pool.startHealthChecks()

	server := &http.Server{
		Addr:              fmt.Sprintf("%s:%d", cfg.Host, cfg.Port),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		// A reverse proxy streams request and response bodies; never impose a
		// whole-request deadline here. Upstream attempts carry their own.
		IdleTimeout: 90 * time.Second,
	}

	names := make([]string, 0, len(pool.upstreams))
	for _, upstream := range pool.upstreams {
		names = append(names, upstream.name)
	}
	logJSON("info", "listening", map[string]any{
		"host":      cfg.Host,
		"port":      cfg.Port,
		"runtime":   "go",
		"upstreams": names,
	})

	shutdownDone := make(chan struct{})

	go func() {
		signals := make(chan os.Signal, 1)
		signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
		sig := <-signals

		handler.beginShutdown()
		pool.stopHealthChecks()

		logJSON("info", "shutdown started", map[string]any{
			"signal":   sig.String(),
			"inFlight": handler.inFlight.Load(),
		})

		ctx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownGrace)
		defer cancel()

		// Shutdown closes the listener immediately and waits for in-flight
		// handlers. Hijacked connections are not tracked by net/http, so they
		// are closed here (a tunnel cannot be drained like a request).
		handler.closeTunnels()
		if err := server.Shutdown(ctx); err != nil {
			server.Close()
		}

		logJSON("info", "shutdown complete", nil)
		close(shutdownDone)
	}()

	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logJSON("error", "server error", map[string]any{"error": err.Error()})
		os.Exit(1)
	}

	<-shutdownDone
}
