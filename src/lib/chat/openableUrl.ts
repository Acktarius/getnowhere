/** http(s) chat links. Userinfo and non-http schemes stay plain text. */

const MAX_URL_LENGTH = 8192;
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT = /[.,;:!?]+$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export type LinkPart =
  | { kind: "text"; value: string }
  | { kind: "link"; url: string; label: string };

/** Normalized href, or null when the string must not be opened. */
export function parseOpenableHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  if (hasControlChar(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  return parsed.href;
}

function countChar(value: string, ch: string): number {
  let n = 0;
  for (const c of value) if (c === ch) n += 1;
  return n;
}

function peelTrailing(
  raw: string,
): { href: string; label: string; tail: string } | null {
  let label = raw;
  let tail = "";
  const punct = label.match(TRAILING_PUNCT);
  if (punct?.[0]) {
    tail = punct[0];
    label = label.slice(0, -punct[0].length);
  }
  while (label.endsWith(")") && countChar(label, "(") < countChar(label, ")")) {
    tail = `)${tail}`;
    label = label.slice(0, -1);
  }
  while (label.endsWith("]") && countChar(label, "[") < countChar(label, "]")) {
    tail = `]${tail}`;
    label = label.slice(0, -1);
  }
  const href = parseOpenableHttpUrl(label);
  if (!href) return null;
  return { href, label, tail };
}

/** Split bare http(s) URLs out of chat text. Invalid matches stay text. */
export function splitOpenableLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const index = match.index ?? 0;
    const raw = match[0];
    const peeled = peelTrailing(raw);
    if (!peeled) continue;
    if (index > last) {
      parts.push({ kind: "text", value: text.slice(last, index) });
    }
    parts.push({ kind: "link", url: peeled.href, label: peeled.label });
    if (peeled.tail) {
      parts.push({ kind: "text", value: peeled.tail });
    }
    last = index + raw.length;
  }
  if (last < text.length) {
    parts.push({ kind: "text", value: text.slice(last) });
  }
  return parts.length > 0 ? parts : [{ kind: "text", value: text }];
}
