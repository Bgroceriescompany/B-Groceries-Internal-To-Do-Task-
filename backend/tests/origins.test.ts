import { describe, expect, it } from "vitest";
import { createOriginPolicy } from "../src/config/origins.js";

const host = "frontend-b-groceries.vercel.app";
const origin = `https://${host}`;
describe("Vercel origin policy", () => {
  it("accepts the current HTTPS alias even when Vercel URL variables are missing or different", () => {
    for (const vercelHosts of [
      [],
      ["deployment-hash.vercel.app", "another-production-domain.example"],
    ]) {
      const policy = createOriginPolicy({
        corsOrigins: "http://localhost:5173",
        onVercel: true,
        vercelHosts,
      });
      expect(policy.isAllowedOrigin(origin, host)).toBe(true);
      expect(
        policy.isAllowedOrigin("https://custom.example", "custom.example"),
      ).toBe(true);
      expect(
        policy.isAllowedOrigin(
          "https://preview-git-main.vercel.app",
          "preview-git-main.vercel.app",
        ),
      ).toBe(true);
    }
  });
  it("normalizes explicit origins and includes branch deployment URLs", () => {
    const policy = createOriginPolicy({
      corsOrigins: ` ${origin}/,http://localhost:5173/, ,`,
      onVercel: true,
      vercelHosts: [
        "deployment.vercel.app",
        "https://production.example/",
        "branch.vercel.app",
      ],
    });
    expect(policy.isAllowedOrigin(origin, "api.example")).toBe(true);
    expect(
      policy.isAllowedOrigin("http://localhost:5173", "localhost:4000"),
    ).toBe(true);
    for (const value of [
      "https://deployment.vercel.app",
      "https://production.example",
      "https://branch.vercel.app",
    ])
      expect(policy.isAllowedOrigin(value)).toBe(true);
  });
  it("rejects cross-site, opaque, malformed, downgraded, and lookalike origins", () => {
    const policy = createOriginPolicy({ corsOrigins: "", onVercel: true });
    for (const value of [
      "https://evil.example",
      "https://another-project.vercel.app",
      `http://${host}`,
      `https://${host}.evil.example`,
      `${origin}:444`,
      `${origin}/login`,
      `${origin}?x=1`,
      `https://user:password@${host}`,
      "null",
      "file:///",
    ])
      expect(policy.isAllowedOrigin(value, host)).toBe(false);
    expect(policy.isAllowedOrigin(origin, `${host},evil.example`)).toBe(false);
    expect(policy.isAllowedOrigin(origin)).toBe(false);
    expect(policy.isAllowedOrigin(undefined, host)).toBe(true);
  });
  it("keeps local and Docker deployments restricted to their configured origins", () => {
    const policy = createOriginPolicy({
      corsOrigins: "http://localhost:5173",
      onVercel: false,
      vercelHosts: [host],
    });
    expect(
      policy.isAllowedOrigin("http://localhost:5173", "localhost:4000"),
    ).toBe(true);
    expect(policy.isAllowedOrigin(origin, host)).toBe(false);
    expect(policy.isAllowedOrigin("https://evil.example", "evil.example")).toBe(
      false,
    );
  });
});
