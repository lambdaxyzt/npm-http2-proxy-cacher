import path from "node:path";
import { hash } from "@src/util";

export const STORAGE = process.env.STORAGE || "./storage";
const NPM_ROOT = path.resolve(STORAGE, "npm");

/** Throws unless `p` lies strictly inside the npm cache, whatever name produced it. */
function insideNpmRoot(p: string): string {
    if (!p.startsWith(NPM_ROOT + path.sep)) {
        throw new Error(`refusing cache path outside ${NPM_ROOT}: ${p}`);
    }
    return p;
}

export function getPackagePaths({ pkgName, tarball }: { pkgName: string; tarball: string | null }) {
    let pkgDir: string;
    if (pkgName.startsWith("@")) {
        const [scope, name] = pkgName.split("/");
        const id = hash(scope).slice(-2).toLocaleLowerCase();
        pkgDir = path.resolve(NPM_ROOT, id, scope, name);
    } else {
        const id = hash(pkgName).slice(-2).toLocaleLowerCase();
        pkgDir = path.resolve(NPM_ROOT, id, pkgName);
    }
    // parseRequest already refuses names that could escape; this is the last line:
    // the package folder sits at <shard>/<name> or <shard>/<scope>/<name>, exactly.
    const depth = path.relative(NPM_ROOT, insideNpmRoot(pkgDir)).split(path.sep).length;
    if (depth !== (pkgName.startsWith("@") ? 3 : 2)) {
        throw new Error(`refusing package path ${pkgDir} for ${pkgName}`);
    }
    const tarballPath = tarball ? insideNpmRoot(path.resolve(pkgDir, tarball)) : null;
    if (tarballPath && path.dirname(tarballPath) !== pkgDir) {
        throw new Error(`refusing tarball path outside ${pkgDir}: ${tarballPath}`);
    }
    return {
        dir: pkgDir,
        packageJSON: path.resolve(pkgDir, "package.json.gzip"),
        packageMetaData: path.resolve(pkgDir, "package.meta.json"),
        tarball: tarballPath,
    };
}
