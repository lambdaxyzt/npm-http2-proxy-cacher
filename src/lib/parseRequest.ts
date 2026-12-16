/**
 * One path segment of a package name or tarball file name. Anything that could
 * move a cache path outside its package directory is refused: "." and "..",
 * either slash, a drive letter's ":" (Windows) and control characters.
 */
function isSafeSegment(segment: string): boolean {
    return segment !== "." && segment !== ".." && !/[\\/:\x00-\x1f]/.test(segment);
}

/**
 * Splits an npm registry path (NPM_PATH stripped) into the package name and,
 * for a download, the tarball file name. Returns null when the path is not a
 * valid package path: a malformed escape, a name of the wrong shape (`name` or
 * `@scope/name`), or a segment that could escape the cache (see isSafeSegment).
 */
export function parseRequest(url: string): { pkgName: string; tarball: string | null } | null {
    let clean: string;
    try {
        clean = decodeURIComponent(url.split("?")[0]);
    } catch {
        return null;
    }
    const parts = clean.split("/").filter(Boolean);

    const dashIndex = parts.indexOf("-");
    const nameParts = dashIndex === -1 ? parts : parts.slice(0, dashIndex);
    const tarball = dashIndex === -1 ? null : (parts[dashIndex + 1] ?? null);

    // `name`, or `@scope/name` (a bare `@scope` still parses, as before).
    const scoped = nameParts[0]?.startsWith("@");
    if (nameParts.length > (scoped ? 2 : 1)) return null;
    if (!nameParts.every(isSafeSegment)) return null;
    // Exactly one file name after "/-/".
    if (tarball !== null && (!isSafeSegment(tarball) || parts.length > dashIndex + 2)) return null;

    return {
        pkgName: nameParts.join("/"),
        tarball,
    };
}
