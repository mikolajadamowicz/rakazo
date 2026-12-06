import { flush } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { attachLiveCallPage, liveCallBridge, useLiveCallPage } from "./live-call-bridge";
import type { LiveCallPageCommand } from "./live-call-page";

vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));

/** The store read without React, which the mock makes a plain function. */
const openPage = useLiveCallPage;

function open() {
  const abort = new AbortController();
  const onSpeaking = vi.fn();
  const onEnded = vi.fn();
  const answer = vi.fn(async (offer: string) => `answer to ${offer}`);
  const audio = liveCallBridge(answer)({ onSpeaking, onEnded, signal: abort.signal });
  const page = openPage();
  if (!page) throw new Error("no page opened");
  const commands: LiveCallPageCommand[] = [];
  attachLiveCallPage(page.key, (command) => commands.push(command));
  return { abort, audio, page, commands, onSpeaking, onEnded, answer };
}

describe("mobile live call bridge", () => {
  it("answers the page's offer, then relays mute, the bot's voice and the hang-up", async () => {
    const call = open();
    call.page.onMessage({ type: "offer", sdp: "offer" });
    await flush();
    expect(call.commands).toEqual([{ type: "answer", sdp: "answer to offer" }]);
    call.page.onMessage({ type: "connected" });
    const audio = await call.audio;
    audio.setMuted(true);
    expect(call.commands.slice(1)).toEqual([
      { type: "mute", muted: false },
      { type: "mute", muted: true },
    ]);
    call.page.onMessage({ type: "speaking", speaking: true });
    expect(call.onSpeaking).toHaveBeenCalledWith(true);
    call.page.onMessage({ type: "ended" });
    expect(call.onEnded).toHaveBeenCalledTimes(1);
    expect(openPage()).toBeNull();
  });

  it("fails a call the page could not connect and closes the page when the call is dropped", async () => {
    const failing = open();
    failing.page.onMessage({ type: "failed", message: "No microphone" });
    await expect(failing.audio).rejects.toThrow("No microphone");
    expect(openPage()).toBeNull();

    const dropped = open();
    dropped.abort.abort();
    expect(openPage()).toBeNull();
    dropped.page.onMessage({ type: "connected" });
    expect(dropped.commands).toEqual([]);
  });
});
