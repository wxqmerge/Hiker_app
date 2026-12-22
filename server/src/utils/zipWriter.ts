import zlib from 'zlib';
import type { Writable } from 'stream';

// Minimal streaming ZIP writer (no dependency on adm-zip's all-in-memory model).
// Used by GET /api/data/export-media-zip: ~117 MB of snapshot PNGs would make
// AdmZip's toBuffer() hold several hundred MB of buffers per export, which is
// exactly the OOM class the import-side decompression caps guard against.
// Here each entry is read/deflated one file at a time and written straight to
// the response stream with drain-aware backpressure. Peak memory is roughly
// 2x the largest single file (the read buffer plus its deflated copy, before
// the payload is handed to the stream) - bounded by the per-file cap in the
// export route, not by the whole archive.
//
// Only the subset of ZIP the ecosystem needs is emitted: local file headers,
// central directory, EOCD; no data descriptors (sizes are known up front),
// no zip64 (total stays far below 4 GB), UTF-8 names.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { dtime: number; ddate: number } {
  return {
    dtime: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    ddate: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export interface ZipWriter {
  /** Deflate (if it helps) and stream one entry. `data` is fully buffered by
   *  the caller - keep entries small or read them one file at a time. */
  addEntry(name: string, data: Buffer): Promise<void>;
  /** Write the central directory + EOCD. Call once, then end the stream. */
  finish(): Promise<void>;
}

export function createZipWriter(out: Writable): ZipWriter {
  const { dtime, ddate } = dosDateTime(new Date());
  const cdParts: Buffer[] = [];
  let offset = 0;

  function writeBuf(buf: Buffer): Promise<void> {
    offset += buf.length;
    if (out.write(buf)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        out.off('drain', onDrain);
        out.off('close', onGone);
        out.off('error', onGone);
      };
      const onDrain = () => { cleanup(); resolve(); };
      const onGone = (err?: Error) => { cleanup(); reject(err ?? new Error('output stream closed mid-write')); };
      out.once('drain', onDrain);
      out.once('close', onGone);
      out.once('error', onGone);
    });
  }

  async function addEntry(name: string, data: Buffer): Promise<void> {
    const nameBuf = Buffer.from(name, 'utf-8');
    const crc = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = deflated.length < data.length; // pngs are already compressed
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const headerOffset = offset;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); // local file header signature
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dtime, 10);
    lh.writeUInt16LE(ddate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28); // extra len

    await writeBuf(lh);
    await writeBuf(nameBuf);
    await writeBuf(payload);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); // central directory signature
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0x0800, 8); // flags: UTF-8 names
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(dtime, 12);
    ch.writeUInt16LE(ddate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    // extra/comment lens (30/32), disk (34), internal attrs (36),
    // external attrs (38): all zero
    ch.writeUInt32LE(headerOffset, 42);
    cdParts.push(ch, nameBuf);
  }

  async function finish(): Promise<void> {
    const cd = Buffer.concat(cdParts);
    const cdOffset = offset; // start of the central directory (EOCD field 16)
    await writeBuf(cd);
    const count = cdParts.length / 2;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(count, 8);
    eocd.writeUInt16LE(count, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    await writeBuf(eocd);
  }

  return { addEntry, finish };
}