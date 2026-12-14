package review

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/textsafe"
)

// Side is the side of a change a line number counts on.
type Side string

const (
	SideOld Side = "old"
	SideNew Side = "new"
)

// Attention kinds: the call a stop asks a maintainer to make.
var attentionKinds = []string{"tradeoff", "contract", "product", "risk", "accessibility"}

// Guide is a decoded guide.json. Optional labels are "" when absent.
type Guide struct {
	Format      string `json:"format"`
	Version     int    `json:"version"`
	Title       string `json:"title"`
	TLDR        string `json:"tldr"`
	Overview    string `json:"overview"`
	Repository  string `json:"repository,omitempty"`
	Author      string `json:"author,omitempty"`
	Base        Ref    `json:"base"`
	Head        Ref    `json:"head"`
	GeneratedAt string `json:"generatedAt"`
	DiffSHA256  string `json:"diffSha256"`
	Stops       []Stop `json:"stops"`
}

// Ref is a branch, tag or commit the change is between. SHA is a full
// commit ID, or "" when the guide gives only a label (a snapshot whose
// provenance redrop cannot check).
type Ref struct {
	Label string `json:"label"`
	SHA   string `json:"sha,omitempty"`
}

// Stop is one step of the tour.
type Stop struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Headline  string     `json:"headline"`
	Summary   string     `json:"summary"`
	Attention *Attention `json:"attention"`
	Excerpts  []Excerpt  `json:"excerpts"`
	Files     []StopFile `json:"files"`
	Notes     []Note     `json:"notes"`
	Questions []Question `json:"questions"`
}

type Attention struct {
	Kind string `json:"kind"`
	Note string `json:"note"`
}

// Excerpt is lines start..end of one side of one file.
type Excerpt struct {
	Path    string `json:"path"`
	Side    Side   `json:"side"`
	Start   int    `json:"start"`
	End     int    `json:"end"`
	Caption string `json:"caption,omitempty"`
}

type StopFile struct {
	Path string `json:"path"`
	Note string `json:"note,omitempty"`
}

// Note is a remark on one line.
type Note struct {
	Path  string `json:"path"`
	Side  Side   `json:"side"`
	Line  int    `json:"line"`
	Title string `json:"title"`
	Body  string `json:"body"`
}

// Question is a call the guide asks the reviewer to make, written for
// someone who has never read this code: one self-contained sentence, the
// context a newcomer needs, and, for a discrete choice, up to four options
// with their consequences and the one the writer recommends.
type Question struct {
	ID          string   `json:"id"`
	Text        string   `json:"text"`
	Context     string   `json:"context"`
	Options     []Option `json:"options"`
	Recommended *string  `json:"recommended"`
}

// Option is one answer a question offers.
type Option struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Consequence string `json:"consequence"`
}

// Option returns the question's option with id, or nil.
func (q *Question) Option(id string) *Option {
	for i := range q.Options {
		if q.Options[i].ID == id {
			return &q.Options[i]
		}
	}
	return nil
}

// Stop returns the stop with id, or nil.
func (g *Guide) Stop(id string) *Stop {
	for i := range g.Stops {
		if g.Stops[i].ID == id {
			return &g.Stops[i]
		}
	}
	return nil
}

// Question returns the stop's question with id, or nil.
func (s *Stop) Question(id string) *Question {
	for i := range s.Questions {
		if s.Questions[i].ID == id {
			return &s.Questions[i]
		}
	}
	return nil
}

// Lists reports whether the stop lists path among its files.
func (s *Stop) Lists(path string) bool {
	for _, f := range s.Files {
		if f.Path == path {
			return true
		}
	}
	return false
}

var (
	idRE        = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	shaRE       = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)
	digestRE    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	timestampRE = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$`)
)

// ValidID reports a stop or question ID.
func ValidID(s string) bool { return idRE.MatchString(s) }

// ValidTimestamp reports an RFC 3339 date-time with a UTC "Z" or an offset,
// naming a real date and time (no leap seconds).
func ValidTimestamp(s string) bool {
	m := timestampRE.FindStringSubmatch(s)
	if m == nil {
		return false
	}
	n := func(i int) int {
		v := 0
		for _, c := range m[i] {
			v = v*10 + int(c-'0')
		}
		return v
	}
	year, month, day := n(1), n(2), n(3)
	if month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || n(4) > 23 || n(5) > 59 || n(6) > 59 {
		return false
	}
	return m[7] == "" || (n(8) <= 23 && n(9) <= 59)
}

func daysIn(year, month int) int {
	switch month {
	case 2:
		if year%4 == 0 && (year%100 != 0 || year%400 == 0) {
			return 29
		}
		return 28
	case 4, 6, 9, 11:
		return 30
	}
	return 31
}

// ValidPath reports a repository-relative path that is safe to show and to
// compare: relative, slash-separated, no empty, "." or ".." segment, no
// backslash, and no control, line-break, invisible or bidirectional
// character. Distinct names stay distinct: nothing is normalized.
func ValidPath(p string) bool {
	if p == "" || utf8.RuneCountInString(p) > PathChars || !utf8.ValidString(p) || strings.ContainsRune(p, '\\') {
		return false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return strings.IndexFunc(p, textsafe.Unsafe) < 0
}

// singleLine reports text without controls, line breaks, invisible or
// bidirectional characters: titles and labels.
func singleLine(s string) bool { return strings.IndexFunc(s, textsafe.Unsafe) < 0 }

// multiline reports text whose only controls are \n and \t, with no
// invisible or bidirectional characters: Markdown, notes and questions.
func multiline(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return r != '\n' && r != '\t' && textsafe.Unsafe(r) }) < 0
}

func blank(s string) bool { return strings.TrimFunc(s, unicode.IsSpace) == "" }

// guideReader reads guide.json's members.
type guideReader struct{ reader }

// text reads a string member: required (nonblank when nonblank is set) or
// optional, single-line or multiline, at most max characters.
func (gr *guideReader) text(m map[string]*jsonValue, key, at string, max int, single, nonblank bool) string {
	path := joinPath(at, key)
	s, ok := gr.str(m[key], path, max)
	if !ok {
		return ""
	}
	switch {
	case single && !singleLine(s):
		gr.bad(path, CodeValue, "one line without control, invisible or bidirectional characters")
	case !single && !multiline(s):
		gr.bad(path, CodeValue, "no control characters other than line feeds and tabs, and no invisible or bidirectional characters")
	case nonblank && blank(s):
		gr.bad(path, CodeValue, "must not be blank")
	}
	return s
}

func (gr *guideReader) path(m map[string]*jsonValue, key, at string) string {
	at = joinPath(at, key)
	s, ok := gr.str(m[key], at, PathChars)
	if ok && !ValidPath(s) {
		gr.bad(at, CodePath, "a repository-relative path such as internal/app/app.go, without a/ or b/, ./, ../, backslashes or control characters")
		return ""
	}
	return s
}

func (gr *guideReader) side(m map[string]*jsonValue, key, at string) Side {
	at = joinPath(at, key)
	s, ok := gr.str(m[key], at, 3)
	if ok && s != string(SideOld) && s != string(SideNew) {
		gr.bad(at, CodeValue, `expected "old" or "new"`)
	}
	return Side(s)
}

func (gr *guideReader) line(m map[string]*jsonValue, key, at string) int {
	n, _ := gr.integer(m[key], joinPath(at, key), 1, MaxLine)
	return n
}

func (gr *guideReader) id(m map[string]*jsonValue, key, at string) string {
	at = joinPath(at, key)
	s, ok := gr.str(m[key], at, 64)
	if ok && !ValidID(s) {
		gr.bad(at, CodeID, "an id of lowercase letters, digits and dashes, starting with a letter or digit, at most 64")
	}
	return s
}

// ParseGuide decodes guide.json. Every problem is listed with its JSON
// path; the guide is nil when there was any.
func ParseGuide(data []byte) (*Guide, error) {
	ps := &Problems{}
	g := parseGuide(data, ps)
	if err := ps.err(); err != nil {
		return nil, err
	}
	return g, nil
}

func parseGuide(data []byte, ps *Problems) *Guide {
	if len(data) > GuideBytes {
		ps.add(GuideMember, "", CodeTooLarge, "guide.json is larger than %d bytes", GuideBytes)
		return nil
	}
	v, err := parseJSON(data, JSONDepth)
	if err != nil {
		syntaxProblem(ps, GuideMember, err)
		return nil
	}
	gr := &guideReader{reader{file: GuideMember, problems: ps}}
	before := ps.Len()
	m := gr.fields(v, "", []string{"format", "version", "title", "tldr", "overview", "base", "head", "generatedAt", "diffSha256", "stops"}, []string{"repository", "author"})
	if m == nil {
		return nil
	}
	g := &Guide{}
	if s, ok := gr.str(m["format"], "format", 64); ok && s != Format {
		gr.bad("format", CodeValue, "expected %q", Format)
	} else {
		g.Format = s
	}
	if n, ok := gr.integer(m["version"], "version", FormatVer, FormatVer); ok {
		g.Version = n
	}
	g.Title = gr.text(m, "title", "", TitleChars, true, true)
	g.TLDR = gr.text(m, "tldr", "", TLDRChars, true, true)
	g.Overview = gr.text(m, "overview", "", OverviewChars, false, true)
	if _, ok := m["repository"]; ok {
		g.Repository = gr.text(m, "repository", "", LabelChars, true, true)
	}
	if _, ok := m["author"]; ok {
		g.Author = gr.text(m, "author", "", LabelChars, true, true)
	}
	g.Base = gr.ref(m["base"], "base")
	g.Head = gr.ref(m["head"], "head")
	if s, ok := gr.str(m["generatedAt"], "generatedAt", 64); ok {
		if !ValidTimestamp(s) {
			gr.bad("generatedAt", CodeDate, "an RFC 3339 date and time with Z or an offset, such as 2026-12-14T09:30:00Z")
		}
		g.GeneratedAt = s
	}
	if s, ok := gr.str(m["diffSha256"], "diffSha256", 64); ok {
		if !digestRE.MatchString(s) {
			gr.bad("diffSha256", CodeDigest, "the SHA-256 of change.diff's exact bytes, 64 lowercase hex digits")
		}
		g.DiffSHA256 = s
	}
	items, _ := gr.array(m["stops"], "stops", 1, Stops)
	for i, item := range items {
		g.Stops = append(g.Stops, gr.stop(item, indexPath("stops", i)))
	}
	gr.uniqueIDs(g)
	if ps.Len() > before {
		return nil
	}
	return g
}

func (gr *guideReader) ref(v *jsonValue, at string) Ref {
	m := gr.fields(v, at, []string{"label"}, []string{"sha"})
	if m == nil {
		return Ref{}
	}
	r := Ref{Label: gr.text(m, "label", at, LabelChars, true, true)}
	if _, ok := m["sha"]; ok {
		path := joinPath(at, "sha")
		if s, ok := gr.str(m["sha"], path, 64); ok {
			if !shaRE.MatchString(s) {
				gr.bad(path, CodeValue, "a full lowercase commit ID (40 or 64 hex digits); leave sha out for a label only")
			}
			r.SHA = s
		}
	}
	return r
}

func (gr *guideReader) stop(v *jsonValue, at string) Stop {
	m := gr.fields(v, at, []string{"id", "title", "headline", "summary", "attention", "excerpts", "files", "notes", "questions"}, nil)
	if m == nil {
		return Stop{}
	}
	s := Stop{
		ID:       gr.id(m, "id", at),
		Title:    gr.text(m, "title", at, TitleChars, true, true),
		Headline: gr.text(m, "headline", at, HeadlineChars, true, true),
		Summary:  gr.text(m, "summary", at, SummaryChars, false, true),
	}
	if a := m["attention"]; a != nil && a.kind != jsonNull {
		s.Attention = gr.attention(a, joinPath(at, "attention"))
	}
	excerpts, _ := gr.array(m["excerpts"], joinPath(at, "excerpts"), 0, ExcerptsPerStop)
	for i, item := range excerpts {
		s.Excerpts = append(s.Excerpts, gr.excerpt(item, indexPath(joinPath(at, "excerpts"), i)))
	}
	files, _ := gr.array(m["files"], joinPath(at, "files"), 0, FilesPerStop)
	seen := map[string]bool{}
	for i, item := range files {
		fat := indexPath(joinPath(at, "files"), i)
		fm := gr.fields(item, fat, []string{"path"}, []string{"note"})
		if fm == nil {
			continue
		}
		f := StopFile{Path: gr.path(fm, "path", fat)}
		if _, ok := fm["note"]; ok {
			f.Note = gr.text(fm, "note", fat, FileNoteChars, false, false)
		}
		if f.Path != "" && seen[f.Path] {
			gr.bad(joinPath(fat, "path"), CodeDuplicateListed, "the stop lists this file twice")
		}
		seen[f.Path] = true
		s.Files = append(s.Files, f)
	}
	notes, _ := gr.array(m["notes"], joinPath(at, "notes"), 0, NotesPerStop)
	for i, item := range notes {
		nat := indexPath(joinPath(at, "notes"), i)
		nm := gr.fields(item, nat, []string{"path", "side", "line", "title", "body"}, nil)
		if nm == nil {
			continue
		}
		s.Notes = append(s.Notes, Note{
			Path: gr.path(nm, "path", nat), Side: gr.side(nm, "side", nat), Line: gr.line(nm, "line", nat),
			Title: gr.text(nm, "title", nat, NoteTitleChars, true, true), Body: gr.text(nm, "body", nat, NoteBodyChars, false, false),
		})
	}
	questions, _ := gr.array(m["questions"], joinPath(at, "questions"), 0, QuestionsPerStop)
	for i, item := range questions {
		s.Questions = append(s.Questions, gr.question(item, indexPath(joinPath(at, "questions"), i)))
	}
	if len(excerpts) == 0 && len(files) == 0 && m["excerpts"] != nil && m["files"] != nil {
		gr.bad(at, CodeEmptyStop, "a stop needs at least one excerpt or changed file")
	}
	return s
}

func (gr *guideReader) question(v *jsonValue, at string) Question {
	m := gr.fields(v, at, []string{"id", "text", "context", "options", "recommended"}, nil)
	if m == nil {
		return Question{}
	}
	q := Question{
		ID:      gr.id(m, "id", at),
		Text:    gr.text(m, "text", at, QuestionChars, true, true),
		Context: gr.text(m, "context", at, ContextChars, false, true),
		Options: []Option{},
	}
	options, _ := gr.array(m["options"], joinPath(at, "options"), 0, OptionsPerQuestion)
	seen := map[string]bool{}
	for i, item := range options {
		oat := indexPath(joinPath(at, "options"), i)
		om := gr.fields(item, oat, []string{"id", "label", "consequence"}, nil)
		if om == nil {
			continue
		}
		o := Option{ID: gr.id(om, "id", oat), Label: gr.text(om, "label", oat, OptionLabelChars, true, true),
			Consequence: gr.text(om, "consequence", oat, OptionConsequenceChars, true, true)}
		if o.ID != "" && seen[o.ID] {
			gr.bad(joinPath(oat, "id"), CodeDuplicateID, "option id %q is used twice in this question", o.ID)
		}
		seen[o.ID] = true
		q.Options = append(q.Options, o)
	}
	if r := m["recommended"]; r != nil && r.kind != jsonNull {
		rat := joinPath(at, "recommended")
		if id, ok := gr.str(r, rat, 64); ok {
			switch {
			case len(options) == 0:
				gr.bad(rat, CodeValue, "must be null when the question offers no options")
			case !seen[id]:
				gr.bad(rat, CodeValue, "must be the id of one of this question's options, or null")
			}
			q.Recommended = &id
		}
	}
	return q
}

func (gr *guideReader) attention(v *jsonValue, at string) *Attention {
	m := gr.fields(v, at, []string{"kind", "note"}, nil)
	if m == nil {
		return nil
	}
	a := &Attention{Note: gr.text(m, "note", at, AttentionChars, false, true)}
	if s, ok := gr.str(m["kind"], joinPath(at, "kind"), 32); ok {
		valid := false
		for _, k := range attentionKinds {
			valid = valid || s == k
		}
		if !valid {
			gr.bad(joinPath(at, "kind"), CodeValue, "expected one of %s", strings.Join(attentionKinds, ", "))
		}
		a.Kind = s
	}
	return a
}

func (gr *guideReader) excerpt(v *jsonValue, at string) Excerpt {
	m := gr.fields(v, at, []string{"path", "side", "start", "end"}, []string{"caption"})
	if m == nil {
		return Excerpt{}
	}
	e := Excerpt{Path: gr.path(m, "path", at), Side: gr.side(m, "side", at), Start: gr.line(m, "start", at), End: gr.line(m, "end", at)}
	if _, ok := m["caption"]; ok {
		e.Caption = gr.text(m, "caption", at, CaptionChars, false, false)
	}
	if e.Start > 0 && e.End > 0 {
		switch {
		case e.End < e.Start:
			gr.bad(joinPath(at, "end"), CodeRange, "end must be at least start")
		case e.End-e.Start >= ExcerptLines:
			gr.bad(joinPath(at, "end"), CodeRange, "an excerpt spans at most %d lines; split it", ExcerptLines)
		}
	}
	return e
}

// uniqueIDs reports stop IDs used twice, and question IDs used twice across
// the whole guide.
func (gr *guideReader) uniqueIDs(g *Guide) {
	stops, questions := map[string]bool{}, map[string]bool{}
	for i, s := range g.Stops {
		if s.ID != "" && stops[s.ID] {
			gr.bad(joinPath(indexPath("stops", i), "id"), CodeDuplicateID, "stop id %q is used twice", s.ID)
		}
		stops[s.ID] = true
		for j, q := range s.Questions {
			if q.ID != "" && questions[q.ID] {
				gr.bad(joinPath(indexPath(joinPath(indexPath("stops", i), "questions"), j), "id"), CodeDuplicateID, "question id %q is used twice", q.ID)
			}
			questions[q.ID] = true
		}
	}
}
