import { test, expect } from "bun:test";
import { saveTransfer, type RemoteTransfer } from "../src/lib/transfer";
import type { Meta } from "../src/lib/e2ee";

// Un serveur compromis ne doit pas pouvoir faire accepter un fichier tronqué (F2).
test("a non-integer or zero chunk count from the server is refused", async () => {
  const meta: Meta = { name: "a.bin", size: 24, type: "application/octet-stream", isZip: false, files: 1 };
  const key = {} as CryptoKey;
  for (const chunks of [1.5, 0, NaN, -1]) {
    const t: RemoteTransfer = { id: "x".repeat(22), chunks, size: 0, meta: "", salt: null, expiresAt: 0 };
    await expect(saveTransfer(t, key, meta)).rejects.toThrow("Transfert corrompu");
  }
});

// Dossier glissé : parcours récursif, lecture par lots, chemin conservé.
test("filesFromEntry walks a dropped folder and keeps relative paths", async () => {
  const { filesFromEntry } = await import("../src/utils/file");
  const { entryName } = await import("../src/lib/transfer");
  const file = (fullPath: string) => ({ isFile: true, fullPath, file: (ok: (f: File) => void) => ok(new File(["x"], fullPath.split("/").pop()!)) });
  // readEntries rend un lot à la fois, puis un lot vide
  const dir = (fullPath: string, children: object[], batch = 2) => ({
    isFile: false, fullPath,
    createReader: () => { let i = 0; return { readEntries: (ok: (e: object[]) => void) => ok(children.slice(i, i += batch)) }; },
  });
  const tree = dir("/photos", [file("/photos/a.jpg"), file("/photos/b.jpg"), dir("/photos/2025", [file("/photos/2025/c.jpg")])]);
  const files = await filesFromEntry(tree as unknown as FileSystemEntry);
  expect(files.map(entryName)).toEqual(["photos/a.jpg", "photos/b.jpg", "photos/2025/c.jpg"]);
  // Un fichier glissé seul garde son nom simple
  const [single] = await filesFromEntry(file("/notes.txt") as unknown as FileSystemEntry);
  expect(entryName(single!)).toBe("notes.txt");
});

test("a folder is zipped even with a single file", async () => {
  const { plainSize } = await import("../src/lib/transfer");
  const loose = new File(["hello"], "a.txt");
  const inFolder = new File(["hello"], "a.txt");
  Object.defineProperty(inFolder, "webkitRelativePath", { value: "docs/a.txt" });
  expect(plainSize([loose])).toBe(5);
  expect(plainSize([inFolder])).toBeGreaterThan(5);
});

// Coupures réseau en rafale (streams HTTP/2 coupés) : réessayer sans annuler le transfert.
test("withRetry retries network errors and 5xx, not 4xx", async () => {
  const { withRetry, RETRY_DELAYS_MS } = await import("../src/lib/transfer");
  const { AxiosError } = await import("axios");
  const noWait = RETRY_DELAYS_MS.map(() => 0);
  const failing = (err: () => Error, failures: number) => {
    let calls = 0;
    return { fn: async () => { if (++calls <= failures) throw err(); return "ok"; }, calls: () => calls };
  };
  const network = () => new AxiosError("Network Error", AxiosError.ERR_NETWORK);
  const status = (s: number) => () => new AxiosError("HTTP", AxiosError.ERR_BAD_RESPONSE, undefined, undefined,
    { status: s } as import("axios").AxiosResponse);

  // Les attentes couvrent la rafale de ~5 s observée en prod.
  expect(RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(5000);

  const flaky = failing(network, RETRY_DELAYS_MS.length);
  expect(await withRetry(flaky.fn, undefined, noWait)).toBe("ok");
  expect(flaky.calls()).toBe(RETRY_DELAYS_MS.length + 1);

  const dead = failing(network, Infinity);
  await expect(withRetry(dead.fn, undefined, noWait)).rejects.toThrow("Network Error");
  expect(dead.calls()).toBe(RETRY_DELAYS_MS.length + 1);

  const server = failing(status(502), 1);
  expect(await withRetry(server.fn, undefined, noWait)).toBe("ok");

  const refused = failing(status(403), Infinity);
  await expect(withRetry(refused.fn, undefined, noWait)).rejects.toThrow();
  expect(refused.calls()).toBe(1);
});

// Annuler pendant l'attente entre deux tentatives ne doit pas attendre la fin du délai.
test("withRetry stops waiting as soon as the upload is cancelled", async () => {
  const { withRetry } = await import("../src/lib/transfer");
  const { AxiosError, CanceledError } = await import("axios");
  const ctrl = new AbortController();
  // Comme axios : erreur réseau, puis annulation immédiate une fois le signal coupé
  const fn = async () => { throw ctrl.signal.aborted ? new CanceledError() : new AxiosError("Network Error", AxiosError.ERR_NETWORK); };
  const start = Date.now();
  setTimeout(() => ctrl.abort(), 20);
  await expect(withRetry(fn, ctrl.signal, [10_000])).rejects.toBeInstanceOf(CanceledError);
  expect(Date.now() - start).toBeLessThan(1000);
});

test("Firefox sends one chunk at a time, other browsers several", async () => {
  const { uploadTransfer } = await import("../src/lib/transfer");
  const { default: axios } = await import("axios");
  const original = { post: axios.post, put: axios.put, ua: navigator.userAgent };
  const setUA = (value: string) => Object.defineProperty(navigator, "userAgent", { value, configurable: true });

  const maxInflight = async (ua: string) => {
    let current = 0, max = 0, sent = 0;
    axios.post = (async () => ({ data: { id: "a".repeat(22), uploadToken: "t" } })) as any;
    axios.put = (async () => {
      sent++;
      max = Math.max(max, ++current);
      await new Promise(r => setTimeout(r, 100));
      current--;
    }) as any;
    setUA(ua);
    await uploadTransfer([new File([new Uint8Array(3 * 8 * 1024 * 1024 + 1)], "a.bin")]);
    expect(sent).toBe(4);
    return max;
  };

  try {
    expect(await maxInflight("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:163.0) Gecko/20100101 Firefox/163.0")).toBe(1);
    expect(await maxInflight("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36")).toBeGreaterThan(1);
  } finally {
    axios.post = original.post;
    axios.put = original.put;
    setUA(original.ua);
  }
});
