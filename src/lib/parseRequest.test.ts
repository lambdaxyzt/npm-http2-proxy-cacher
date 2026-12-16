import {parseRequest} from "@src/lib/parseRequest";

describe('test parse request function', () => {
  test('handle "/react" path', () => {
    expect(parseRequest("/react")).deep.equal({
      pkgName:"react",
      tarball:null
    })
  })
  test('handle "/@react/subpackage" path', () => {
    expect(parseRequest("/@react/subpackage")).deep.equal({
      pkgName:"@react/subpackage",
      tarball:null
    })
  })
  test('handle "/@tybys%2Fwasm-util" path (url encoded)', () => {
    expect(parseRequest("/@tybys%2Fwasm-util")).deep.equal({
      pkgName:"@tybys/wasm-util",
      tarball:null
    })
  })
  test('handle "/undici-types/-/undici-types-7.24.7.tgz" path (url encoded)', () => {
    expect(parseRequest("/undici-types/-/undici-types-7.24.7.tgz")).deep.equal({
      pkgName:"undici-types",
      tarball:"undici-types-7.24.7.tgz"
    })
  })
  test('handle "/@undici-types/-/undici-types-7.24.7.tgz" path (url encoded)', () => {
    expect(parseRequest("/@undici-types/-/undici-types-7.24.7.tgz")).deep.equal({
      pkgName:"@undici-types",
      tarball:"undici-types-7.24.7.tgz"
    })
  })
})

describe('refuses paths that are not a package', () => {
  test.each([
    "/..%2F..%2F..%2F/-/.env",
    "/../../../-/package.json",
    "/..%2F..%2F..%2F..%2FWindows/-/win.ini",
    "/..",
    "/react/-/..",
    "/react/-/..%2F..%2F.env",
    "/react/-/a/b.tgz",
    "/a/b",
    "/@scope/name/extra",
    "/@scope/..",
    "/C:%5CWindows/-/win.ini",
    "/react/-/x%00.tgz",
    "/%E0%A4%A",
  ])('%s', (url) => {
    expect(parseRequest(url)).toBeNull()
  })
})
