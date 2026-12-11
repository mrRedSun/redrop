// Fieldnotes is a fictional community garden visit counter.
package main

import (
	"encoding/json"
	"log"
	"net/http"
	"time"
)

type Summary struct {
	Month  string `json:"month"`
	Visits int    `json:"visits"`
}

func main() {
	visits := []Summary{
		{Month: "January", Visits: 58},
		{Month: "February", Visits: 67},
		{Month: "March", Visits: 76},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /visits", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(visits); err != nil {
			log.Printf("encode summary: %v", err)
		}
	})
	server := &http.Server{
		Addr:              "127.0.0.1:3000",
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Fatal(server.ListenAndServe())
}
