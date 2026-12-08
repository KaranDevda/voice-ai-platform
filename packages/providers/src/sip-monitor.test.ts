import { describe, expect, it } from "vitest";
import { computeEndpointHealth, monitorSipEndpoints } from "./sip-monitor";

describe("SIP address monitor", () => {
  it("is ok when every address answers, degraded when some do not, down when none do", () => {
    expect(computeEndpointHealth([{ sipUrl: "sip:a.example.com", reachable: true }]).status).toBe("ok");
    expect(computeEndpointHealth([{ sipUrl: "sip:a.example.com", reachable: true }, { sipUrl: "sip:b.example.com", reachable: false }]).status).toBe("degraded");
    expect(computeEndpointHealth([{ sipUrl: "sip:a.example.com", reachable: false }]).status).toBe("down");
    expect(computeEndpointHealth([]).status).toBe("degraded");
  });
  it("tests each address with the probe, and a probe that throws counts as not answering", async () => {
    const h = await monitorSipEndpoints(["sip:up.example.com", "sip:bad.example.com"], { probe: async (u) => { if (u.includes("bad")) throw new Error("boom"); return true; }, now: new Date("2026-12-07T10:00:00Z") });
    expect(h.status).toBe("degraded");
    expect(h.checkedAt).toBe("2026-12-07T10:00:00.000Z");
    expect(h.checks[0]!.detail).toContain("sip:bad.example.com");
  });
});
