import { test, expect, beforeEach, afterEach } from "bun:test";
import axios from "axios";
import { encryptChunk, randomBytes, deriveKey, type Meta } from "../src/lib/e2ee";
import { saveTransfer, purgeTempFiles, downloadNeedsMemory, type RemoteTransfer } from "../src/lib/transfer";

// Faux stockage privé du navigateur : fichiers en mémoire, verrous par nom.
const g = globalThis as any;
const id = "a".repeat(22);
const files = new Map<string, Uint8Array[]>();
const locks = new Set<string>();
const saved: { blob: Blob, name: string }[] = [];
const original = { get: axios.get, createObjectURL: URL.createObjectURL };
let quota = 1e9;
let written = 0;

class FakeHandle {
  constructor(private name: string) {}
  async createWritable() {
    const parts: Uint8Array[] = [];
    return {
      write: async (d: Uint8Array) => { parts.push(d); written++; },
      abort: async () => {},
      close: async () => { files.set(this.name, parts); },
    };
  }
  async getFile() { return new Blob(files.get(this.name) as BlobPart[]); }
}
const dir = {
  async *keys() { yield* [...files.keys()]; },
  async getFileHandle(name: string) { files.set(name, []); return new FakeHandle(name); },
  async removeEntry(name: string) { files.delete(name); },
};

beforeEach(() => {
  files.clear(); locks.clear(); saved.length = 0; quota = 1e9; written = 0;
  g.window = {};
  g.FileSystemFileHandle = FakeHandle;
  g.document = { createElement: () => ({ click() { saved.at(-1)!.name = this.download; } }) as any };
  URL.createObjectURL = ((blob: Blob) => { saved.push({ blob, name: "" }); return "blob:x"; }) as any;
  Object.defineProperty(navigator, "storage", { configurable: true, value: {
    getDirectory: async () => dir, estimate: async () => ({ quota, usage: 0 }) } });
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    async request(name: string, a: any, b?: any) {
      if (locks.has(name)) return (b ?? a)(null);
      locks.add(name);
      try { return await (b ?? a)({ name }); } finally { locks.delete(name); }
    } } });
});
afterEach(() => {
  axios.get = original.get;
  URL.createObjectURL = original.createObjectURL;
  for (const k of ["window", "document", "FileSystemFileHandle"]) delete g[k];
});

async function remote(contents: string[], size = contents.join("").length) {
  const key = await deriveKey(randomBytes(32));
  const chunks = await Promise.all(contents.map((c, n) =>
    encryptChunk(key, id, n, n === contents.length - 1, new TextEncoder().encode(c))));
  axios.get = (async (url: string) => ({ data: chunks[Number(url.split("/").at(-1))]!.buffer })) as any;
  const t: RemoteTransfer = { id, chunks: chunks.length, size, meta: "", salt: null, expiresAt: 0 };
  const meta: Meta = { name: "a.txt", size, type: "text/plain", isZip: false, files: 1 };
  return { t, key, meta };
}

test("the decrypted file goes through private storage, chunk by chunk", async () => {
  const { t, key, meta } = await remote(["abc", "def", "g"]);
  await saveTransfer(t, key, meta);
  expect(written).toBe(3);
  expect(await saved[0]!.blob.text()).toBe("abcdefg");
  expect(saved[0]!.name).toBe("a.txt");
  expect(files.size).toBe(1);            // encore lu par le navigateur
  await purgeTempFiles();
  expect(files.size).toBe(1);            // verrouillé par cet onglet
});

test("a corrupted transfer saves nothing and leaves no temporary file", async () => {
  const { t, key, meta } = await remote(["abc", "def"], 99);
  await expect(saveTransfer(t, key, meta)).rejects.toThrow("corrompu");
  expect(saved.length).toBe(0);
  expect(files.size).toBe(0);
  expect(locks.size).toBe(0);
});

test("falls back to memory when private storage is too small or refused", async () => {
  const { t, key, meta } = await remote(["abc", "def"]);
  quota = 3;
  expect(await downloadNeedsMemory(meta.size)).toBe(true);
  await saveTransfer(t, key, meta);
  (navigator.storage as any).getDirectory = async () => { throw new DOMException("private", "SecurityError"); };
  await saveTransfer(t, key, meta);
  expect(written).toBe(0);
  expect(await Promise.all(saved.map(s => s.blob.text()))).toEqual(["abcdef", "abcdef"]);
});

test("temporary files left by a closed tab are purged, others kept", async () => {
  files.set("st-dl-old", []);
  files.set("autre", []);
  await purgeTempFiles();
  expect([...files.keys()]).toEqual(["autre"]);
});
