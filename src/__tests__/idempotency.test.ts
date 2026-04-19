import { markEventProcessed, isEventProcessed } from "../idempotency";
import type { Redis } from "ioredis";

function makeRedisMock(
  setResult: "OK" | null = "OK",
  getResult: string | null = null,
) {
  return {
    set: jest.fn().mockResolvedValue(setResult),
    get: jest.fn().mockResolvedValue(getResult),
  } as unknown as Redis;
}

describe("markEventProcessed", () => {
  it('returns "new" on first call (SETNX succeeds)', async () => {
    const redis = makeRedisMock("OK");
    const result = await markEventProcessed(redis, "evt_123");
    expect(result).toBe("new");
    expect(redis.set).toHaveBeenCalledWith(
      "stripe:event:evt_123",
      "1",
      "EX",
      86400,
      "NX",
    );
  });

  it('returns "duplicate" when key already exists (SETNX returns null)', async () => {
    const redis = makeRedisMock(null);
    const result = await markEventProcessed(redis, "evt_123");
    expect(result).toBe("duplicate");
  });

  it("namespaces the key with stripe:event: prefix", async () => {
    const redis = makeRedisMock("OK");
    await markEventProcessed(redis, "evt_abc_xyz");
    const [key] = (redis.set as jest.Mock).mock.calls[0] as unknown[];
    expect(key).toBe("stripe:event:evt_abc_xyz");
  });

  it("sets 24-hour TTL", async () => {
    const redis = makeRedisMock("OK");
    await markEventProcessed(redis, "evt_ttl");
    const call = (redis.set as jest.Mock).mock.calls[0] as unknown[];
    // call = [key, value, 'EX', ttl, 'NX']
    const ttl = call[3] as number;
    expect(ttl).toBe(86400);
  });
});

describe("isEventProcessed", () => {
  it("returns false when key is absent", async () => {
    const redis = makeRedisMock("OK", null);
    expect(await isEventProcessed(redis, "evt_new")).toBe(false);
  });

  it("returns true when key exists", async () => {
    const redis = makeRedisMock("OK", "1");
    expect(await isEventProcessed(redis, "evt_seen")).toBe(true);
  });
});
