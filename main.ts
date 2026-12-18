// Fastest Log Secret Redactor: Mask PII & Keys.
//
// The brief is three regex replacements in order: API keys, then
// emails, then 16-digit cards. Applied literally, the email pattern
// is the bottleneck: on a long run of local-part characters with no
// usable "@" after it, the engine retries at every position and
// rescans the run each time, which is quadratic in the run length.
// Log files are full of such runs (hex ids, dotted paths, URLs).
//
// So the key and email passes jump straight to their trigger
// character with indexOf (a native memchr scan) and validate only
// there, reproducing the regex semantics exactly:
//
// - Keys: every match contains "_", with "sk", "pk" or "mfk" right
//   before it and a maximal run of at least 12 key characters after
//   it. A too-short tail run cannot contain a later key either (any
//   later "_" inside it has an even shorter tail), so scanning
//   resumes after the run.
// - Emails: every match contains exactly one "@". The local part is
//   the maximal run of local characters ending at the "@" (truncated
//   at the end of the previous match, where the regex search would
//   resume); if the domain fails for that "@", every shorter local
//   part fails the same way. The domain match ends at the rightmost
//   dot that leaves at least one domain character before it and at
//   least two letters after it, which is where the greedy domain
//   pattern's backtracking stops.
// - Cards keep a regex, unrolled to \d\d\d\d groups, which measured
//   faster than \d{4} and than a hand scanner.
//
// The text is read as latin1, so each character is one input byte.
// Every character the patterns name is ASCII and non-ASCII bytes are
// never word characters, local/domain characters or digits, so the
// result written back as latin1 is byte-for-byte the UTF-8 answer,
// while the string stays one-byte and scans faster.

import { readFileSync, writeFileSync, readdirSync } from "node:fs";

// Character-class tables indexed by byte value.
const keyTail = new Uint8Array(256);
const emailLocal = new Uint8Array(256);
const emailDomain = new Uint8Array(256);
for (let c = 0; c < 256; c++) {
  const word =
    (c >= 48 && c <= 57) || (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) || c === 95;
  const alpha = (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  keyTail[c] = word || c === 45 ? 1 : 0; // [\w-]
  emailLocal[c] = word || c === 46 || c === 37 || c === 43 || c === 45 ? 1 : 0;
  emailDomain[c] = (c >= 48 && c <= 57) || alpha || c === 46 || c === 45 ? 1 : 0;
}

function redactKeys(s: string): string {
  const n = s.length;
  let out: string | null = null;
  let last = 0; // start of the not-yet-copied span
  let i = 0; // indexOf cursor
  let floor = 0; // end of the previous match; matches start at/after it
  for (;;) {
    const u = s.indexOf("_", i);
    if (u < 0) break;
    let start = -1;
    if (s.charCodeAt(u - 1) === 107) { // "k" right before "_"
      const p = s.charCodeAt(u - 2);
      if (p === 115 || p === 112) start = u - 2; // sk_ or pk_
      else if (p === 102 && s.charCodeAt(u - 3) === 109) start = u - 3; // mfk_
    }
    if (start < floor) {
      i = u + 1;
      continue;
    }
    let j = u + 1;
    while (j < n && keyTail[s.charCodeAt(j)]) j++;
    if (j - u - 1 >= 12) {
      out = (out === null ? "" : out) + s.slice(last, start) + "[KEY]";
      last = j;
      floor = j;
      i = j;
    } else {
      i = j; // no key starts inside a too-short tail run
    }
  }
  if (out === null) return s;
  return out + s.slice(last);
}

function redactEmails(s: string): string {
  const n = s.length;
  let out: string | null = null;
  let last = 0;
  let i = 0;
  let floor = 0;
  for (;;) {
    const at = s.indexOf("@", i);
    if (at < 0) break;
    let a = at;
    while (a > 0 && emailLocal[s.charCodeAt(a - 1)]) a--;
    if (a < floor) a = floor; // the resumed search truncates the run
    if (a === at) {
      i = at + 1;
      continue;
    }
    let k = at + 1;
    while (k < n && emailDomain[s.charCodeAt(k)]) k++;
    // Rightmost dot in [at + 2, k) with at least two letters after it;
    // run counts the consecutive letters starting just right of d.
    let end = -1;
    let run = 0;
    for (let d = k - 1; d >= at + 2; d--) {
      const c = s.charCodeAt(d);
      if (c === 46 && run >= 2) {
        end = d + 1 + run;
        break;
      }
      run = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ? run + 1 : 0;
    }
    if (end > 0) {
      out = (out === null ? "" : out) + s.slice(last, a) + "[EMAIL]";
      last = end;
      floor = end;
      i = end;
    } else {
      i = at + 1;
    }
  }
  if (out === null) return s;
  return out + s.slice(last);
}

const CARD = /\b\d\d\d\d(?:[- ]?\d\d\d\d){3}\b/g;

const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const name = readdirSync(inputDir)[0];
const text = readFileSync(inputDir + "/" + name, "latin1");
const redacted = redactEmails(redactKeys(text)).replace(CARD, "[CARD]");
writeFileSync(outputDir + "/" + name.slice(0, -2) + "out", redacted, "latin1");
