/**
 * Static asset caching policy:
 * - Content-hashed bundles under frontend/dist/assets/ are immutable for 1 year.
 * - Un-hashed .html, .js, and .css files use "no-cache" with ETag revalidation
 *   so security and bug fixes reach users immediately on page reload.
 */
function createStaticOptions() {
  return {
    etag: true,
    setHeaders: (res, filePath) => {
      const normalized = String(filePath || "").replace(/\\/g, "/");
      if (normalized.includes("/frontend/dist/assets/")) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (/\.(html|js|css)$/i.test(normalized)) {
        res.setHeader("Cache-Control", "no-cache");
      } else if (/\.(png|jpg|jpeg|gif|ico|svg|woff2?)$/i.test(normalized)) {
        res.setHeader("Cache-Control", "public, max-age=86400");
      }
    },
  };
}

module.exports = { createStaticOptions };
