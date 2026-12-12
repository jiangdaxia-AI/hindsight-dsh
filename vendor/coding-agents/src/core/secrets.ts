/** Process-local redaction registry: credential values never enter public errors/logs. */
const secrets = new Set<string>();
export function registerSecret(value: string | undefined): void { if (value) secrets.add(value); }
export function publicEndpoint(value: string): string {
  try { const url = new URL(value); return url.origin === "null" ? "[invalid endpoint]" : url.origin; }
  catch { return "[invalid endpoint]"; }
}
export function registerEndpoint(value: string): void {
  try {
    const url = new URL(value);
    // A proxy can echo a bare credential without its query key (including repeated keys).
    for (const part of url.searchParams.values()) registerSecret(part);
    // Preserve the wire spelling too: URLSearchParams decodes percent escapes and '+' spaces.
    for (const entry of url.search.slice(1).split("&")) {
      const equals = entry.indexOf("=");
      if (equals >= 0) registerSecret(entry.slice(equals + 1));
    }
    for (const part of [url.username, url.password, url.pathname === "/" ? "" : url.pathname, url.search.slice(1), url.hash.slice(1)]) {
      registerSecret(part); try { registerSecret(decodeURIComponent(part)); } catch { /* malformed escaped value */ }
    }
  } catch { registerSecret(value); }
}
export function redactSecrets(text: string): string {
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) text = text.split(secret).join("[redacted]");
  return text.replace(/https?:\/\/[^\s"'<>]+/g, raw => publicEndpoint(raw));
}
