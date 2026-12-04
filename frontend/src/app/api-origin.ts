export function apiOrigin() {
  return (window as Window & { DOCPULSE_API_URL?: string }).DOCPULSE_API_URL?.replace(/\/$/, "") || "";
}
export function apiUrl(path: string) { return `${apiOrigin()}${path}`; }
