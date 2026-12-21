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
  expect(await withRetry(flaky.fn, noWait)).toBe("ok");
  expect(flaky.calls()).toBe(RETRY_DELAYS_MS.length + 1);

  const dead = failing(network, Infinity);
  await expect(withRetry(dead.fn, noWait)).rejects.toThrow("Network Error");
  expect(dead.calls()).toBe(RETRY_DELAYS_MS.length + 1);

  const server = failing(status(502), 1);
  expect(await withRetry(server.fn, noWait)).toBe("ok");

  const refused = failing(status(403), Infinity);
  await expect(withRetry(refused.fn, noWait)).rejects.toThrow();
  expect(refused.calls()).toBe(1);
});
