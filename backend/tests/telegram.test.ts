import { afterEach, describe, expect, it, vi } from "vitest";
import { sendTelegramAlert } from "../src/services/telegram.js";

vi.mock("../src/config/index.js", () => ({ logger: { warn: vi.fn() } }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Telegram alerts", () => {
  const time = new Date("2026-11-21T00:15:00Z");

  it("sends the recurring task message with Phnom Penh time", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:example-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "-1001234567890");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response());
    vi.stubGlobal("fetch", fetch);

    await sendTelegramAlert({
      name: "Sophea",
      status: "To do",
      time,
      kind: "Repeat",
      task: { title: "Inventory\ncheck", assignedBy: "Dara" },
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe(
      "https://api.telegram.org/bot123:example-token/sendMessage",
    );
    expect(request?.method).toBe("POST");
    const sent = JSON.parse(String(request?.body));
    expect(sent.chat_id).toBe("-1001234567890");
    expect(sent.text.split("\n")).toEqual([
      "👤 Name: Sophea",
      "📋 Task Status: To do",
      expect.stringMatching(/^🕒 Time: 21 Nov 2026.*07:15:00 \(UTC\+7\)$/),
      "🔁 Alert: Repeat",
      "Task: Inventory check",
      "Assigned by: Dara",
    ]);
  });

  it("skips delivery without a chat and handles unavailable Telegram", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:example-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error());
    vi.stubGlobal("fetch", fetch);
    const alert = {
      name: "Sophea",
      status: "Logged in",
      time,
      kind: "New",
    } as const;

    await sendTelegramAlert(alert);
    expect(fetch).not.toHaveBeenCalled();

    vi.stubEnv("TELEGRAM_CHAT_ID", "12345");
    await expect(sendTelegramAlert(alert)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
