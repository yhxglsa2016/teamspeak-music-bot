const WINDOW = 4096;
const BYTE_LIMIT = 1024 * 1024;
const REQUEST_LIMIT = 3;

function vorbisLyrics(block: Buffer): string {
  // Vendor and comment strings each start with their byte length, little-endian.
  let offset = 4 + block.readUInt32LE(0);
  const count = block.readUInt32LE(offset);
  offset += 4;
  let lyrics = "";
  for (let i = 0; i < count; i++) {
    const length = block.readUInt32LE(offset);
    offset += 4;
    if (length > block.length - offset) throw new Error("Truncated FLAC comment");
    const field = block.toString("utf8", offset, offset + length);
    const match = /^(?:LYRICS|UNSYNCEDLYRICS)=/i.exec(field);
    if (match && !lyrics) lyrics = field.slice(match[0].length);
    offset += length;
  }
  return lyrics;
}

export async function readFlacLyrics(url: string, signal: AbortSignal): Promise<string> {
  let remaining = BYTE_LIMIT;
  let requests = 0;
  let fileSize: number | undefined;

  async function read(start: number, length: number): Promise<Buffer> {
    if (++requests > REQUEST_LIMIT || length > remaining) throw new Error("FLAC read budget exceeded");
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${start + length - 1}`, "Accept-Encoding": "identity" },
      signal,
    });
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get("content-range") ?? "");
    const total = Number(range?.[3]);
    const end = Math.min(start + length, total);
    if (response.status !== 206 || !response.body || !range || Number(range[1]) !== start ||
        !Number.isSafeInteger(total) || end <= start || Number(range[2]) !== end - 1 ||
        (fileSize !== undefined && total !== fileSize)) {
      await response.body?.cancel();
      throw new Error("Invalid FLAC byte range");
    }
    fileSize = total;
    const result = Buffer.alloc(end - start);
    const reader = response.body.getReader();
    let received = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.length > result.length - received) {
          await reader.cancel();
          throw new Error("Oversized FLAC range");
        }
        result.set(value, received);
        received += value.length;
      }
    } finally {
      reader.releaseLock();
    }
    if (received !== result.length) throw new Error("Incomplete FLAC range");
    remaining -= received;
    return result;
  }

  let start = 0;
  let window = await read(start, WINDOW);
  if (window.toString("latin1", 0, 4) !== "fLaC") return "";
  let header = 4;
  while (header + 4 <= fileSize!) {
    if (header + 4 > start + window.length) {
      // Jump over padding or artwork even when it extends beyond the first window.
      start = header;
      window = await read(start, WINDOW);
    }
    const pos = header - start;
    const type = window[pos];
    const end = header + 4 + window.readUIntBE(pos + 1, 3);
    if (end > fileSize!) throw new Error("Invalid FLAC block length");
    if ((type & 0x7f) === 4) {
      const prefix = window.subarray(pos + 4, end - start);
      const missing = end - (start + window.length);
      if (missing <= 0) return vorbisLyrics(prefix);
      const tail = await read(start + window.length, missing);
      return vorbisLyrics(Buffer.concat([prefix, tail]));
    }
    if (type & 0x80) break;
    header = end;
  }
  return "";
}
