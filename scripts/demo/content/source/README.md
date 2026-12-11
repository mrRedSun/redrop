# Fieldnotes visit counter

A tiny example service for the community garden pilot. All data is fictional.

## Layout

- `main.go` serves the weekly visit summary.
- `visits.json` is the sample dataset.

## Run locally

```sh
go run main.go
```

The server listens on loopback only. Open `/visits` to read the sample counts.

| Month | Weekly visits |
| --- | ---: |
| January | 58 |
| February | 67 |
| March | 76 |
