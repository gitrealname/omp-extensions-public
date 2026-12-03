/**
 * Config tests: a secret is taken exactly as written, whatever YAML would
 * resolve it to.
 *
 * A secret is often a bare number — an unquoted phone number, SSN or account
 * number. YAML turns `5550100` into the number 5550100 and `0042` into 42, and
 * the old loader dropped every non-string, so those values were never mapped
 * and never masked. They leaked while quoted neighbours were covered.
 *
 * Run: bun tests/config.e2e.ts
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config";
import { mask } from "../src/mask";

let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
	if (ok) {
		console.log(`ok   ${name}`);
		return;
	}
	fail += 1;
	console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "so-config-"));
const cfg = path.join(tmp, "secrets.yaml");
process.env.SECRETS_OBFUSCATOR_CONFIG = cfg;

function load(yaml: string) {
	fs.writeFileSync(cfg, yaml, "utf8");
	return loadConfig();
}

// ---- numbers are secrets, not numbers -------------------------------------
{
	const r = load("mappings:\n  PHONE:\n    - 5550100\n    - 555.0100\n");
	check("numeric plain scalars are mapped", r.config.mappings.length === 2, `mappings=${r.config.mappings.length}`);
	check("numeric mapping raises no error", r.errors.length === 0, r.errors.join("; "));
	check("integer keeps its exact text", r.config.mappings[0]?.value === "5550100", String(r.config.mappings[0]?.value));
	check("decimal keeps its exact text", r.config.mappings[1]?.value === "555.0100", String(r.config.mappings[1]?.value));

	const m = r.config.mappings[0]!;
	const surrounds = [
		`x${m.value}y`,
		`user=${m.value} clientId=0`,
		`"${m.value}"`,
		`(${m.value})`,
		`=${m.value},`,
		`[${m.value}]`,
		`${m.value}${m.value}`,
		`-${m.value}-`,
	];
	for (const text of surrounds) {
		const out = mask(text, r.config.mappings);
		check(`masked inside ${text.length}ch context`, !out.includes(m.value) && out.includes(m.alias), out);
	}
}

// ---- leading zeros survive -------------------------------------------------
{
	const r = load("mappings:\n  ACC: 0042\n");
	check("leading zeros preserved", r.config.mappings[0]?.value === "0042", String(r.config.mappings[0]?.value));
}

// ---- quoting changes nothing ----------------------------------------------
{
	const r = load("mappings:\n  ACC:\n    - \"0042\"\n    - 0043\n    - ' sp ace '\n");
	const got = r.config.mappings.map(m => m.value);
	check("double-quoted, plain and single-quoted are equal citizens", got.length === 3, got.length + " mapped");
	check("quoted text is exact", got.includes("0042") && got.includes("0043"), got.map(v => v.length).join(","));
	check("quoted whitespace preserved", got.includes(" sp ace "), got.map(v => v.length).join(","));
}

// ---- non-string scalars that are not numbers -------------------------------
{
	const r = load("mappings:\n  FLAG: true\n  NULLISH: ~\n");
	check("boolean-looking scalar is text", r.config.mappings.some(m => m.value === "true"), r.config.mappings.map(m => m.value).join(","));
	check("explicit null has no value", r.errors.some(e => e.includes("NULLISH")), r.errors.join("; "));
}

// ---- malformed shapes are reported, not swallowed --------------------------
{
	const nested = load("mappings:\n  BAD:\n    a: b\n");
	check("nested map under a label is an error", nested.errors.some(e => e.includes("BAD")), nested.errors.join("; "));

	const mixed = load("mappings:\n  MIX:\n    - goodvalue\n    - a: b\n");
	check("good value kept when a sibling item is a map", mixed.config.mappings.length === 1, `mappings=${mixed.config.mappings.length}`);
	check("map list item is an error", mixed.errors.length === 1, mixed.errors.join("; "));

	const dup = load("mappings:\n  A: samevalue\n  B: samevalue\n");
	check("one value cannot carry two labels", dup.errors.some(e => e.includes("already listed")), dup.errors.join("; "));
}

// ---- a value touching other characters is still a value --------------------
{
	const r = load("mappings:\n  TOKEN: ab12Cd34\n");
	const m = r.config.mappings[0]!;
	for (const text of [`x${m.value}y`, `${m.value}zzz`, `zzz${m.value}`, `/opt/${m.value}/log`]) {
		const out = mask(text, r.config.mappings);
		check(`alphanumeric neighbour handled (${text.length}ch)`, !out.includes(m.value), out);
	}
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
