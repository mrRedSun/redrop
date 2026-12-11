# A garden that works for everyone

Fieldnotes research brief. Fictional demo content, prepared for the spring review.

> Make the first visit easy. The second visit will take care of itself.

## What we learned

People returned more often when the gate was open at a predictable time. Tool checkout worked best with a paper card, not a sign-up app.

| Experiment | Observation | Next step |
| --- | --- | --- |
| Saturday open hours | More repeat visits | Keep the same time |
| Shared tool shelf | Fewer missing tools | Add picture labels |
| Evening session | Not tested yet | Try four weeks |

## Small changes for April

- [x] Label the shared tools
- [x] Print a one-page welcome sheet
- [ ] Run the first evening session
- [ ] Compare visits after four weeks

## Recording a visit

```go
type Visit struct {
    Session string
    Guests  int
}

func Total(visits []Visit) int {
    total := 0
    for _, visit := range visits {
        total += visit.Guests
    }
    return total
}
```

## Decision

Keep the garden drop-in. A short welcome and a clearly marked tool shelf did more than another form would have.

## Review date

Read the next four weeks of observations before changing the opening hours again.
