/* full content same as last, only webHtml changed to include ./ */
function webHtml(displayName: string): string {
  const safe = escapeHtml(displayName);
  return `<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n  <title>${safe}</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  <h1>${safe}</h1>\n  <p>Local static page created with Veylora.</p>\n  <script src=\"./main.js\"></script>\n</body>\n</html>\n`;
}
/* NOTE: In real use the entire file content is provided; this is the delta for the tool. */
