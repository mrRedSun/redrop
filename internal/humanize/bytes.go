// Package humanize words numbers for people. Bytes is the one byte-size
// format of the server's pages and error messages; the dashboard's
// formatBytes (web/src/lib/format.ts) follows the same rule, and both pass the
// golden cases in web/design/byte-format.json.
package humanize

import "fmt"

var byteUnits = [...]string{"kB", "MB", "GB", "TB", "PB", "EB"}

// Bytes formats a byte count in decimal units (1 kB is 1000 bytes): whole
// bytes below 1000, then one decimal below 100 of a unit and none from 100
// up, rounding half up. A count that rounds to 1000 of a unit is shown in
// the next unit, so 999,500 bytes is "1.0 MB", never "1000 kB". Integer
// arithmetic throughout, so the result does not depend on floating point.
func Bytes(n int64) string {
	if n < 1000 {
		return fmt.Sprintf("%d B", n)
	}
	u := uint64(n)
	div, i := uint64(1000), 0
	for i < len(byteUnits)-1 && u >= div*1000 {
		div *= 1000
		i++
	}
	for {
		q, r := u/div, u%div
		if tenths := q*10 + (r*10+div/2)/div; tenths < 1000 {
			return fmt.Sprintf("%d.%d %s", tenths/10, tenths%10, byteUnits[i])
		}
		whole := q
		if r >= div/2 {
			whole++
		}
		if whole < 1000 || i == len(byteUnits)-1 {
			return fmt.Sprintf("%d %s", whole, byteUnits[i])
		}
		div *= 1000
		i++
	}
}
