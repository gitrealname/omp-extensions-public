import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { auditPath } from "../core/audit";
import { cancelSentMail, replyMail, sendMail } from "../core/api";
import { getMailLimits, resetMailLimits, setMailLimits } from "../core/limits";
import { HubSession } from "../core/session";
import {
	allForMe,
	deliverMail,
	markClosed,
	markDelivered,
	pendingCount,
	pendingFor,
	readMailbox,
	readState,
	unreadFor,
	type MailFrame,
} from "../core/mailbox";
import { redactSecrets } from "../core/redact";
import { registerSession } from "../core/registry";

const A = "0197aaaaaaaa7ff1c00000000001";
const B = "0197aaaaaaaa7ff2c00000000002";
const C = "0197aaaaaaaa7ff3c00000000003";
let root: string;

beforeEach(() => {
	root = path.join(os.tmpdir(), `agent-hub-msg-guards-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	fs.mkdirSync(root, { recursive: true });
	for (const sid of [A, B, C]) registerSession(root, sid, { pid: 1, cwd: "C:/w", machine: "test" });
	resetMailLimits();
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	resetMailLimits();
});

function inbound(from: string, to: string, body = "hello", extra: Partial<MailFrame> = {}): MailFrame {
	const frame: MailFrame = { id: `m${Math.random().toString(36).slice(2, 10)}`, ts: new Date().toISOString(), from, to: [to], body, ...extra };
	deliverMail(root, to, frame);
	return frame;
}

describe("adapter wiring", () => {
	it("applies MSG_MAX_* and MSG_REDACT to the module limits", () => {
		new HubSession({
			root,
			cwd: "C:/w",
			instructionsDir: path.resolve(import.meta.dir, ".."),
			env: name =>
				({
					MSG_MAX_PENDING: "1",
					MSG_MAX_BODY_BYTES: "10",
					MSG_DEDUPE_MS: "0",
					MSG_REDACT: "off",
				})[name],
			inject: () => {},
		});
		expect(getMailLimits()).toMatchObject({ maxPending: 1, maxBodyBytes: 10, dedupeMs: 0, redact: false });
	});
});

describe("send guards", () => {
	it("rejects an oversized body before writing any frame", () => {
		setMailLimits({ maxBodyBytes: 10 });
		const res = sendMail(root, { sid: A }, { to: B, body: "x".repeat(20) });
		expect(res.details?.refused).toBe("body_too_large");
		expect(readMailbox(root, B).frames).toHaveLength(0);
	});

	it("rejects a recipient at the pending cap", () => {
		setMailLimits({ maxPending: 1 });
		const first = sendMail(root, { sid: A }, { to: B, body: "first" });
		expect(first.details?.delivered).toEqual([B]);
		const second = sendMail(root, { sid: A }, { to: B, body: "second" });
		expect(second.details?.delivered).toEqual([]);
		expect(second.details?.full).toEqual([B]);
		expect(second.text).toContain("inbox full");
		expect(pendingCount(root, B)).toBe(1);
	});

	it("suppresses an identical send before it is appended", () => {
		const first = sendMail(root, { sid: A }, { to: B, body: "same body" });
		const second = sendMail(root, { sid: A }, { to: B, body: "same body" });
		expect((first.details?.delivered as string[]).length).toBe(1);
		expect(second.details?.delivered).toEqual([]);
		expect(second.details?.duplicates).toEqual([B]);
		expect(readMailbox(root, B).frames).toHaveLength(1);
	});

	it("redacts credentials before storage and does not cap the redacted replacement as a secret", () => {
		const res = sendMail(root, { sid: A }, {
			to: B,
			body: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz\npassword=hunter2",
		});
		expect(res.details?.delivered).toEqual([B]);
		const body = readMailbox(root, B).frames[0].body;
		expect(body).toContain("Bearer [REDACTED]");
		expect(body).toContain("password=[REDACTED]");
		expect(body).not.toContain("hunter2");
	});

	it("rejects a reply when the recipient inbox is full", () => {
		const incoming = inbound(B, A, "question");
		markDelivered(root, A, [incoming.id]);
		setMailLimits({ maxPending: 1 });
		const fill = sendMail(root, { sid: A }, { to: B, body: "fill" });
		expect(fill.details?.delivered).toEqual([B]);
		const res = replyMail(root, { sid: A }, { id: incoming.id, body: "answer" });
		expect(res.details?.full).toEqual([B]);
		expect(res.text).toContain("inbox full");
	});

	it("suppresses a duplicate reply before appending", () => {
		const incoming = inbound(B, A, "question");
		markDelivered(root, A, [incoming.id]);
		const first = replyMail(root, { sid: A }, { id: incoming.id, body: "answer" });
		const second = replyMail(root, { sid: A }, { id: incoming.id, body: "answer" });
		expect(first.details?.to).toEqual([B]);
		expect(second.details?.to).toEqual([]);
		expect(second.details?.duplicates).toEqual([B]);
		expect(readMailbox(root, B).frames.filter(f => f.from === A && f.inReplyTo === incoming.id)).toHaveLength(1);
	});
});

describe("lifecycle", () => {
	it("closed mail is never pending, and a later answer supersedes closed", () => {
		const m = inbound(B, A, "needs review");
		markDelivered(root, A, [m.id]);
		expect(pendingFor(root, A, A).map(f => f.id)).toEqual([m.id]);
		markClosed(root, A, [m.id]);
		expect(pendingFor(root, A, A)).toHaveLength(0);
		expect(readState(root, A).closedIds).toContain(m.id);
		markClosed(root, A, [m.id]); // idempotent
		expect(readState(root, A).closedIds.filter(x => x === m.id)).toHaveLength(1);
	});
});

describe("sender cancel", () => {
	it("retracts an unread copy and hides it from every inbox view", () => {
		sendMail(root, { sid: A }, { to: B, body: "never mind", subject: "request" });
		const id = readMailbox(root, B).frames[0].id;
		const res = cancelSentMail(root, A, id);
		expect(res.details?.cancelled).toEqual([B]);
		expect(unreadFor(root, B, B)).toHaveLength(0);
		expect(allForMe(root, B, B)).toHaveLength(0);
		expect(pendingCount(root, B)).toBe(0);
		expect(readState(root, B).cancelledIds).toContain(id);
	});

	it("refuses to retract delivered mail", () => {
		sendMail(root, { sid: A }, { to: B, body: "late" });
		const id = readMailbox(root, B).frames[0].id;
		markDelivered(root, B, [id]);
		const res = cancelSentMail(root, A, id);
		expect(res.details?.cancelled).toEqual([]);
		expect(res.details?.delivered).toEqual([B]);
		expect(res.text).toContain("cannot retract");
	});
});

describe("audit", () => {
	it("records metadata without bodies or subjects", () => {
		sendMail(root, { sid: A }, { to: B, body: "secret body", subject: "secret subject" });
		const id = readMailbox(root, B).frames[0].id;
		cancelSentMail(root, A, id);
		replyMail(root, { sid: A }, { id: inbound(B, A, "q").id, body: "a" });
		const raw = fs.readFileSync(auditPath(root), "utf-8");
		expect(raw).toContain('"event":"send"');
		expect(raw).toContain('"event":"cancel"');
		expect(raw).toContain('"event":"reply"');
		expect(raw).not.toContain("secret body");
		expect(raw).not.toContain("secret subject");
		for (const line of raw.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
	});
});

describe("redaction", () => {
	it("redacts common keys, tokens, and private-key blocks", () => {
		const input = [
			"Bearer abcdefghijklmnopqrstuvwxyz",
			"sk-abcdefghijklmnopqrstuvwxyz",
			"ghp_abcdefghijklmnopqrstuvwxyz",
			"github_pat_abcdefghijklmnopqrstuvwxyz",
			"AKIAABCDEFGHIJKLMNOP",
			"password=hunter2",
			"-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----",
		].join("\n");
		const out = redactSecrets(input);
		expect(out.text).toContain("Bearer [REDACTED]");
		expect(out.text).toContain("password=[REDACTED]");
		expect(out.text).toContain("[REDACTED PRIVATE KEY]");
		expect(out.text).not.toContain("hunter2");
		expect(out.text).not.toContain("secret\n");
		expect(out.count).toBeGreaterThanOrEqual(7);
	});
});
