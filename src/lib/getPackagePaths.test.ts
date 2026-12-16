import path from "node:path";
import { getPackagePaths, STORAGE } from "@src/lib/getPackagePaths";

const NPM_ROOT = path.resolve(STORAGE, "npm");

describe("getPackagePaths stays inside the npm cache", () => {
  test("a normal package and tarball", () => {
    const p = getPackagePaths({ pkgName: "react", tarball: "react-19.0.0.tgz" });
    expect(p.dir.startsWith(NPM_ROOT + path.sep)).toBe(true);
    expect(path.dirname(p.tarball!)).toBe(p.dir);
  });

  test.each([
    { pkgName: "../../..", tarball: ".env" },
    { pkgName: "react", tarball: "../../../.env" },
    { pkgName: "..", tarball: null },
    { pkgName: "@scope/..", tarball: null },
  ])("refuses %o", (req) => {
    expect(() => getPackagePaths(req)).toThrow(/refusing/);
  });
});
