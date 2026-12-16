import { Transform, TransformCallback } from "stream";
import { StringDecoder } from "string_decoder";

// Each transform decodes through a StringDecoder: a multi-byte UTF-8 character
// split across two chunks is held back until it is whole, instead of turning
// into U+FFFD (as chunk.toString() per chunk did, corrupting non-ASCII text).

/**
 * Splits `text` into what can be sent now and the last `keep` characters held
 * back for the next chunk, moving the cut left so it never falls between the
 * two halves of a surrogate pair (an emoji, say), which would send each half
 * alone and corrupt it.
 */
function splitTail(text: string, keep: number): [string, string] {
    let cut = Math.max(0, text.length - keep);
    if (keep <= 0) cut = text.length;
    const code = text.charCodeAt(cut);
    if (cut > 0 && code >= 0xdc00 && code <= 0xdfff) cut--;
    return [text.slice(0, cut), text.slice(cut)];
}

export class StreamingReplaceTransform extends Transform {
    private tail;
    private readonly decoder = new StringDecoder("utf8");

    constructor(
        private search: string,
        private replace: string
    ) {
        super();
        this.tail = ""
    }

    _transform(chunk: Buffer, encoding: BufferEncoding, callback: TransformCallback) {
        const pieces = (this.tail + this.decoder.write(chunk)).split(this.search)
        const [head, tail] = splitTail(pieces[pieces.length - 1] ?? "", this.search.length - 1)
        this.tail = tail
        pieces[pieces.length - 1] = head
        this.push(pieces.join(this.replace))
        callback();
    }

    _flush(callback: TransformCallback) {
        this.push(this.tail + this.decoder.end())
        callback()
    }
}

function escapeRegex(str:string) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// Build a regex fragment that matches a package name as it appears in a tarball
// URL path. For scoped names the "/" between scope and name is written literally
// by some registries (npm: "@types/node") and percent-encoded by others
// (chabokan mirror: "@dnd-kit%2Fcore"), so match either form. "@" is always literal.
function pkgNameToRegexToken(str:string) {
    return escapeRegex(str).replace(/\//g, "(?:/|%2F)")
}

export class StreamingReplaceURLTransform extends Transform {
    private tail;
    private readonly decoder = new StringDecoder("utf8");
    private readonly searchRegex: RegExp
    private readonly searchLength: number
    private readonly replace: string
    private readonly pkgNameToken: string

    constructor(
        private pkgName: string,
        private replaceURL: string = "",
    ) {
        super();
        this.pkgNameToken = pkgNameToRegexToken(this.pkgName);
        this.searchRegex = new RegExp(
            `"tarball":\\s*"https?:\\/\\/[^"]*?\\/(?=${this.pkgNameToken})`,
            "g",
        );
        // tail must cover the max possible regex match length
        // "tarball": " + URL + "/" — npm URLs are usually < 200 chars; 2048 is very safe
        this.searchLength = 2048;
        this.tail = "";
        this.replace = `"tarball": "${this.replaceURL}/`;
    }

    _transform(chunk: Buffer, encoding: BufferEncoding, callback: TransformCallback) {
        const pieces = (this.tail + this.decoder.write(chunk)).split(this.searchRegex)
        const [head, tail] = splitTail(pieces[pieces.length - 1] ?? "", this.searchLength - 1)
        this.tail = tail
        pieces[pieces.length - 1] = head
        this.push(pieces.join(this.replace)) 
        callback();
    }

    _flush(callback: TransformCallback) {
       this.push(this.tail + this.decoder.end())
       callback()
    }
}

