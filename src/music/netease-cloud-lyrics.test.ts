import { afterEach, describe, expect, it, vi } from "vitest";
import { NeteaseProvider } from "./netease.js";

const lrc = "[00:01.00]第一句\n[00:02.00]最后一句";
function sizeLE(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}
function block(type: number, data: Buffer) {
  const h = Buffer.alloc(4);
  h[0] = type;
  h.writeUIntBE(data.length, 1, 3);
  return Buffer.concat([h, data]);
}
function flac(padding = 0, vendorLength = 0) {
  const field = Buffer.from("LYRICS=" + lrc);
  const comment = Buffer.concat([sizeLE(vendorLength), Buffer.alloc(vendorLength), sizeLE(1), sizeLE(field.length), field]);
  return Buffer.concat([Buffer.from("fLaC"), block(0, Buffer.alloc(34)), block(1, Buffer.alloc(padding)),
    block(4, comment), block(0x86, Buffer.alloc(8192))]);
}
function serve(file: Buffer) {
  const ranges: string[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get("range")!;
    ranges.push(range);
    const [start, end] = range.slice(6).split("-").map(Number);
    const last = Math.min(end, file.length - 1);
    return new Response(new Uint8Array(file.subarray(start, last + 1)), { status: 206, headers: {
      "Content-Range": `bytes ${start}-${last}/${file.length}`, "Content-Type": "audio/mpeg",
    } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { ranges, fetchMock };
}
function account(cookie: string, official = "[00:00.00]暂无歌词", cloud = true) {
  const p = new NeteaseProvider("http://sidecar");
  p.setCookie(cookie);
  p.setQuality("higher");
  const get = vi.fn(async (path: string) => {
    if (path === "/lyric") return { data: { code: 200, lrc: { lyric: official } } };
    if (path === "/song/detail") return { data: { songs: [{ id: 123, pc: cloud ? { privateCloud: {} } : null }] } };
    if (path === "/song/url/v1") return { data: { data: [{ url: "https://cdn.invalid/audio" }] } };
    throw new Error(path);
  });
  (p as any).api = { get };
  return { p, get };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("NetEase cloud FLAC lyrics", () => {
  it("keeps one genuine line and skips audio for ordinary songs", async () => {
    const { ranges } = serve(flac());
    const official = account("MUSIC_U=ordinary", "[00:00.00]一句");
    expect(await official.p.getLyrics("123")).toMatchObject([{ text: "一句" }]);
    expect(official.get).toHaveBeenCalledTimes(1);
    const ordinary = account("MUSIC_U=ordinary", "", false);
    expect(await ordinary.p.getLyrics("123")).toEqual([]);
    expect(ordinary.get).toHaveBeenCalledTimes(2);
    expect(ranges).toEqual([]);
  });
  it("reads one window, requests the configured quality, and isolates cached lyrics", async () => {
    const { ranges } = serve(flac());
    const owner = account("MUSIC_U=cache");
    expect(await owner.p.getLyrics("123")).toMatchObject([{ text: "第一句" }, { text: "最后一句" }]);
    expect(owner.get).toHaveBeenCalledWith("/song/url/v1", expect.objectContaining({
      params: expect.objectContaining({ cookie: "MUSIC_U=cache", level: "higher" }),
    }));
    const again = account("MUSIC_U=cache");
    expect(await again.p.getLyrics("123")).toHaveLength(2);
    expect(again.get).toHaveBeenCalledTimes(1);
    const other = account("MUSIC_U=other", "", false);
    expect(await other.p.getLyrics("123")).toEqual([]);
    expect(ranges).toEqual(["bytes=0-4095"]);
    owner.p.setCookie("");
    await again.p.getLyrics("123");
    expect(ranges).toHaveLength(2);
  });
  it("skips large padding and reads only the missing comment bytes", async () => {
    const file = flac(65536, 6000);
    const { ranges } = serve(file);
    const { p } = account("MUSIC_U=padding");
    expect(await p.getLyrics("123")).toHaveLength(2);
    const header = 46 + 65536;
    const end = header + 3 + file.readUIntBE(header + 1, 3);
    expect(ranges).toEqual(["bytes=0-4095", `bytes=${header}-${header + 4095}`, `bytes=${header + 4096}-${end}`]);
  });
  it("cancels a full-file response and retries on the next visit", async () => {
    const { fetchMock } = serve(flac());
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 200 }));
    const { p } = account("MUSIC_U=retry");
    expect(await p.getLyrics("123")).toMatchObject([{ text: "暂无歌词" }]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await p.getLyrics("123")).toHaveLength(2);
  });
  it("refreshes the idle lifetime and discards an expired entry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { ranges } = serve(flac());
    const { p } = account("MUSIC_U=expiry");
    const hour = 60 * 60 * 1000;
    for (const elapsed of [0, 23, 23, 25]) {
      vi.setSystemTime(Date.now() + elapsed * hour);
      expect(await p.getLyrics("123")).toHaveLength(2);
    }
    expect(ranges).toHaveLength(2);
  });
  it("rejects a short body even when its headers claim a complete range", async () => {
    const file = flac();
    const { fetchMock } = serve(file);
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(file.subarray(0, 2048)), {
      status: 206, headers: { "Content-Range": `bytes 0-4095/${file.length}` },
    }));
    const { p } = account("MUSIC_U=truncated", "");
    expect(await p.getLyrics("123")).toEqual([]);
    expect(await p.getLyrics("123")).toHaveLength(2);
  });
  it("stops before downloading a comment that exceeds the byte budget", async () => {
    const { ranges } = serve(flac(0, 1024 * 1024));
    const { p } = account("MUSIC_U=large", "");
    expect(await p.getLyrics("123")).toEqual([]);
    expect(ranges).toEqual(["bytes=0-4095"]);
  });
});
