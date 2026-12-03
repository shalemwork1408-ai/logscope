const NUMERIC = /^\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID = /^[0-9a-f]{16,}$/i;

/**
 * Collapses identifier-like path segments into placeholders so requests to
 * the same route are grouped together:
 *
 *   /api/orders/9917                                  -> /api/orders/:id
 *   /users/3f2b8c1e-9d4a-4b6e-8f1a-2c3d4e5f6a7b/avatar -> /users/:uuid/avatar
 *   /blobs/5f1d7a9c2b3e4f60a1b2c3d4                    -> /blobs/:hash
 *
 * Only whole segments are replaced, so `/v2/items` and `/page-2` are kept.
 */
export function templatePath(path: string): string {
  return path
    .split("/")
    .map((segment) => {
      if (NUMERIC.test(segment)) return ":id";
      if (UUID.test(segment)) return ":uuid";
      if (HEX_ID.test(segment)) return ":hash";
      return segment;
    })
    .join("/");
}

/**
 * Keeps only the first `depth` segments of a path so a whole section of a
 * site can be counted as one entry:
 *
 *   truncatePath("/api/products/42/reviews", 2) -> /api/products
 *
 * Paths that are already short enough, and values that are not paths (such
 * as "-" for non-HTTP noise), are returned unchanged.
 */
export function truncatePath(path: string, depth: number): string {
  if (!path.startsWith("/")) return path;
  const segments = path.slice(1).split("/");
  if (segments.length <= depth) return path;
  return "/" + segments.slice(0, depth).join("/");
}
