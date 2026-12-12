// The Prime Video channel on Roku (GET http://<roku>:8060/query/apps lists the installed ones).
export const PRIME_VIDEO_CHANNEL_ID = "13";

const CONTENT_ID = new RegExp(
  "^(?:B0[A-Z0-9]{8}" + // ASIN, in amazon.* links
  "|0[A-Z0-9]{25}" + // in primevideo.com/detail links
  "|amzn1\\.dv\\.gti\\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$" // in the app's share links
);
const AMAZON_HOST = /^(?:www\.)?amazon\.(?:com|ca|fr|de|es|it|co\.uk|co\.jp|com\.br|com\.mx|com\.au)$/;

// Amazon has no public catalog API, so the ID comes from a link the user copies from Prime Video.
// Returns null when the text is not a Prime Video link or ID. The link itself is never fetched.
export function parsePrimeVideoId(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length === 0 || text.length > 2000) {
    return null;
  }
  if (CONTENT_ID.test(text)) {
    return text;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const primeHost = url.hostname === "primevideo.com" || url.hostname.endsWith(".primevideo.com");
  if (url.protocol !== "https:" || (!primeHost && !AMAZON_HOST.test(url.hostname))) {
    return null;
  }
  const candidate = url.searchParams.get("gti") ??
    url.pathname.match(/\/(?:detail|dp)\/(?:[^/]+\/)?([A-Z0-9]+)(?:\/|$)/)?.[1] ?? "";
  return CONTENT_ID.test(candidate) ? candidate : null;
}
