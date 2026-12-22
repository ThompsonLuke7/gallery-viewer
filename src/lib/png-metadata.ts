// Reads tEXt / zTXt / iTXt chunks from a PNG. AI image tools commonly store generation data
// there (Automatic1111 "parameters", ComfyUI "prompt" / "workflow", etc.).

export interface PngTextEntry {
  keyword: string;
  text: string;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** Text chunks almost always precede the image data, so the first couple of MB is enough. */
const MAX_BYTES = 2 * 1024 * 1024;

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

async function readUpTo(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(Math.min(total, limit));
  let offset = 0;
  for (const chunk of chunks) {
    const n = Math.min(chunk.byteLength, out.length - offset);
    out.set(chunk.subarray(0, n), offset);
    offset += n;
    if (offset >= out.length) break;
  }
  return out;
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data); // detach from the larger buffer for Blob
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function parseTextChunk(type: string, data: Uint8Array): Promise<PngTextEntry | null> {
  const nul = data.indexOf(0);
  if (nul <= 0) return null;
  const keyword = latin1.decode(data.subarray(0, nul));

  if (type === 'tEXt') {
    return { keyword, text: latin1.decode(data.subarray(nul + 1)) };
  }
  if (type === 'zTXt') {
    // keyword \0 compression-method compressed-text
    return { keyword, text: latin1.decode(await inflate(data.subarray(nul + 2))) };
  }
  if (type === 'iTXt') {
    // keyword \0 compression-flag compression-method language \0 translated-keyword \0 text
    const compressed = data[nul + 1] === 1;
    const languageEnd = data.indexOf(0, nul + 3);
    if (languageEnd === -1) return null;
    const translatedEnd = data.indexOf(0, languageEnd + 1);
    if (translatedEnd === -1) return null;
    const raw = data.subarray(translatedEnd + 1);
    return { keyword, text: utf8.decode(compressed ? await inflate(raw) : raw) };
  }
  return null;
}

export async function parsePngText(bytes: Uint8Array): Promise<PngTextEntry[]> {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: PngTextEntry[] = [];

  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length || type === 'IEND') break;

    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      try {
        const entry = await parseTextChunk(type, bytes.subarray(start, end));
        if (entry && entry.text.trim()) entries.push(entry);
      } catch {
        // Ignore malformed chunks.
      }
    }
    offset = end + 4; // skip CRC
  }
  return entries;
}

export async function fetchPngTextChunks(url: string, signal?: AbortSignal): Promise<PngTextEntry[]> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${MAX_BYTES - 1}` }, signal });
  if (!res.ok || !res.body) throw new Error(`Could not read the image (${res.status}).`);
  return parsePngText(await readUpTo(res.body, MAX_BYTES));
}
