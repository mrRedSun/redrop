-- Schema version 10. Applied once, in order; never edit a released migration.
--
-- Outbound mail state (DESIGN.md "Email"): the email address an invite's link
-- is sent to, the persisted send queue (so a restart never loses a message),
-- hourly invite-mail charges, the bounce list of permanently refused
-- addresses, and the per-address state of the batched report alerts. Invite
-- rows hold no body and no token: the worker mints the link when it sends. An
-- older server ignores all of it.

ALTER TABLE onetime ADD COLUMN email TEXT NOT NULL DEFAULT '';
CREATE TABLE mail_out (
    id TEXT PRIMARY KEY,
    to_addr TEXT NOT NULL,
    kind TEXT NOT NULL,
    invite_id TEXT UNIQUE REFERENCES onetime(id) ON DELETE CASCADE,
    inviter TEXT NOT NULL DEFAULT '',
    body BLOB NOT NULL DEFAULT X'',
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    next_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX mail_out_due ON mail_out(status, next_at);
CREATE TABLE mail_bounced (address TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE mail_sends (actor TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX mail_sends_at ON mail_sends(at);
CREATE TABLE mail_alerts (
    address TEXT PRIMARY KEY,
    cursor INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    last_attempt INTEGER NOT NULL DEFAULT 0
);
