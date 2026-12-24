import { test, expect } from "bun:test";
import { speedMeter } from "../src/utils/speed";

test("speed follows the last 10 seconds, not the average since the start", () => {
  const speed = speedMeter();
  let sent = 0, now = 0;
  const run = (seconds: number, perSecond: number) => {
    let v = 0;
    for (let i = 0; i < seconds; i++) v = speed(now += 1000, sent += perSecond);
    return v;
  };
  expect(speed(0, 0)).toBe(0);
  expect(run(3, 100)).toBe(100);      // dès les premières secondes
  expect(run(600, 100)).toBe(100);
  expect(run(10, 2000)).toBe(2000);   // moyenne depuis le début : environ 130
  expect(run(10, 0)).toBe(0);         // envoi bloqué
});

test("a retried chunk never gives a negative speed", () => {
  const speed = speedMeter();
  speed(0, 0);
  speed(1000, 500);
  expect(speed(2000, -100)).toBe(0);
});

test("sparse samples (background tab) still give the right speed", () => {
  const speed = speedMeter();
  speed(0, 0);
  speed(60_000, 60_000);
  expect(speed(120_000, 180_000)).toBe(2000);
});
