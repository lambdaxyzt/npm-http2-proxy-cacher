import fs from "node:fs";
import { Readable, Writable } from "node:stream";

/**
 * A file being written that one client can read at the same time, at its own
 * pace: the reader takes bytes from disk rather than from the incoming stream,
 * so a slow or stalled client never slows the write (or anyone waiting for it).
 */
export class GrowingFile extends Writable {
  private file: fs.promises.FileHandle | undefined;
  private readonly opened: Promise<fs.promises.FileHandle>;
  private written = 0;
  private readers = 0;
  private writerClosed = false;

  /**
   * `check` runs once all bytes are written; returning an error fails the file
   * (and its reader) instead of finishing it.
   */
  constructor(
    path: string,
    private readonly check: (bytes: number) => Error | null = () => null,
  ) {
    super();
    // Opened for reading too: the reader shares this handle, so it keeps
    // working after the finished file is renamed.
    this.opened = fs.promises.open(path, "w+");
    this.opened.then(
      (file) => {
        this.file = file;
        this.emit("progress");
      },
      (err) => this.destroy(err),
    );
  }

  /** Bytes from the start of the file, following the write until it finishes. */
  createReader(): Readable {
    this.readers++;
    const reader = Readable.from(this.follow(), { objectMode: false });
    reader.once("close", () => {
      this.readers--;
      this.closeIfUnused();
    });
    return reader;
  }

  private closeIfUnused() {
    if (this.writerClosed && this.readers === 0) {
      this.opened.then((file) => file.close()).catch(() => {});
    }
  }

  private async *follow() {
    let offset = 0;
    for (;;) {
      if (this.destroyed && !this.writableFinished) {
        throw this.errored ?? new Error("the download failed");
      }
      if (this.file && offset < this.written) {
        const size = Math.min(64 * 1024, this.written - offset);
        const { bytesRead, buffer } = await this.file.read(Buffer.allocUnsafe(size), 0, size, offset);
        offset += bytesRead;
        yield buffer.subarray(0, bytesRead);
      } else if (this.writableFinished) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          const wake = () => {
            for (const event of ["progress", "finish", "close"]) this.off(event, wake);
            resolve();
          };
          for (const event of ["progress", "finish", "close"]) this.on(event, wake);
        });
      }
    }
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (err?: Error | null) => void) {
    this.opened
      .then(async (file) => {
        let done = 0;
        while (done < chunk.length) {
          const position = this.written + done;
          done += (await file.write(chunk, done, chunk.length - done, position)).bytesWritten;
        }
        this.written += chunk.length;
        this.emit("progress");
      })
      .then(() => callback(), callback);
  }

  override _final(callback: (err?: Error | null) => void) {
    this.opened.then(() => callback(this.check(this.written)), callback);
  }

  override _destroy(err: Error | null, callback: (err?: Error | null) => void) {
    this.writerClosed = true;
    this.closeIfUnused();
    callback(err);
  }
}
