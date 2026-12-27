import { test, expect, beforeEach } from "bun:test";
import { AxiosError, type AxiosResponse } from "axios";
import { loadPass, savePass, captchaErrorMessage } from "../src/lib/captcha";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  } as Storage;
});
const refusal = (code: string) => new AxiosError("HTTP", undefined, undefined, undefined, { status: 403, data: { code } } as AxiosResponse);

test("a pass is kept until it expires", () => {
  const valid = `id.${Date.now() + 60_000}.sig`;
  savePass(valid);
  expect(loadPass()).toBe(valid);
  savePass(`id.${Date.now() - 1}.sig`);
  expect(loadPass()).toBeUndefined();
  savePass("n'importe quoi");
  expect(loadPass()).toBeUndefined();
  expect(store.size).toBe(0);
});

test("blocked storage behaves like no pass", () => {
  globalThis.localStorage = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("SecurityError"); } } as unknown as Storage;
  savePass("x");
  expect(loadPass()).toBeUndefined();
});

test("a pass refused by the API is dropped, an unreachable Cap keeps it", () => {
  savePass(`id.${Date.now() + 60_000}.sig`);
  expect(captchaErrorMessage(refusal("captcha_unavailable"), "x")).toContain("indisponible");
  expect(captchaErrorMessage(new Error("autre"), "x")).toBeUndefined();
  expect(loadPass()).toBeDefined();
  expect(captchaErrorMessage(refusal("captcha_required"), "x")).toContain("Refaites");
  expect(loadPass()).toBeUndefined();
  // onglet ouvert sur une version sans captcha
  expect(captchaErrorMessage(refusal("captcha_required"), "")).toContain("Rechargez la page");
});
