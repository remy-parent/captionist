// Captions hold full links; on screen, only their site is shown.

/** Splits a text: the links are the odd parts. */
export const URLS = /(https?:\/\/\S+)/;

/** "https://fr.wikipedia.org/wiki/…" → "wikipedia.org", "https://www.google.com/maps/…" → "google.com/maps". */
export function shortUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    const host = hostname.replace(/^www\./, "").replace(/^[a-z-]+\.(?:m\.)?(wikipedia\.org)$/, "$1");
    return host === "google.com" && pathname.startsWith("/maps") ? "google.com/maps" : host;
  } catch {
    return "link";
  }
}

export const ShortLink = ({ url }: { url: string }) => (
  <a href={url} title={url} target="_blank" rel="noreferrer">
    {shortUrl(url)}
  </a>
);

/** A caption or a line with short links: "📍 Alfama : https://…" → "📍 Alfama · google.com/maps". */
export const ShortLinks = ({ text }: { text: string }) => (
  <>{text.split(URLS).map((part, i) => (i % 2 === 1 ? <ShortLink key={i} url={part} /> : part.replace(/\s*:\s*$/, " · ")))}</>
);
