const MAX_INDEX_BYTES = 24 * 1024 * 1024;

/** Fixed-width offsets into the actual input projections, never a second text corpus. */
export class EvidenceIndexWriter {
  private readonly buckets: Array<{ data: Buffer; used: number }>;
  private bytes = 0;

  constructor(count: number, private readonly width: number) {
    this.buckets = Array.from({ length: count }, () => ({ data: Buffer.allocUnsafe(256), used: 0 }));
  }

  append(bucket: number, ...values: number[]) {
    if (values.length !== this.width) throw new Error("Invalid evidence index record");
    const size = this.width * 4;
    this.bytes += size;
    if (this.bytes > MAX_INDEX_BYTES) throw new Error("Research evidence index exceeds its byte budget");
    const target = this.buckets[bucket];
    if (target.used + size > target.data.length) {
      const grown = Buffer.allocUnsafe(Math.max(target.data.length * 2, target.used + size));
      target.data.copy(grown, 0, 0, target.used);
      target.data = grown;
    }
    for (const value of values) {
      target.data.writeUInt32LE(value, target.used);
      target.used += 4;
    }
  }

  encode(): string[] {
    return this.buckets.map(({ data, used }) => data.toString("base64", 0, used));
  }
}

export function evidenceRecords(data: Buffer, width: number, offset: number, limit: number): number[][] {
  const bytes = width * 4;
  if (data.length % bytes !== 0) throw new Error("Invalid research evidence index");
  const records: number[][] = [];
  for (let at = offset * bytes; at < data.length && records.length < limit; at += bytes) {
    records.push(Array.from({ length: width }, (_, index) => data.readUInt32LE(at + index * 4)));
  }
  return records;
}

export function evidenceForDocument(data: Buffer, width: number, documentIndex: number | undefined): number[] | undefined {
  if (documentIndex === undefined) return undefined;
  const bytes = width * 4;
  if (data.length % bytes !== 0) throw new Error("Invalid research evidence index");
  for (let at = 0; at < data.length; at += bytes) {
    if (data.readUInt32LE(at) === documentIndex) {
      return Array.from({ length: width }, (_, index) => data.readUInt32LE(at + index * 4));
    }
  }
  return undefined;
}
