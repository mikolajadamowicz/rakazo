import { describe, expect, it, vi } from "vitest";
import { deferred, flush } from "../primitives/async.test-support.js";
import type { LiveCallConnect, LiveCallView } from "./live-call.js";
import { startLiveCallSession } from "./live-call.js";

function session(connect: LiveCallConnect, options: { quiet?: boolean; muted?: boolean } = {}) {
  const views: LiveCallView[] = [];
  const ended = vi.fn();
  const failed = vi.fn();
  const live = startLiveCallSession({
    callId: "call-1",
    connect,
    thread: () => null,
    muted: () => Boolean(options.muted),
    show: (view) => views.push(view),
    quiet: () => Boolean(options.quiet),
    ended,
    failed,
  });
  return { live, views, ended, failed };
}

describe("live call session", () => {
  it("shows the bot speaking from its audio and applies mute once connected", async () => {
    const setMuted = vi.fn();
    let handlers: Parameters<LiveCallConnect>[0] | undefined;
    const { views } = session(
      async (next) => {
        handlers = next;
        return { setMuted };
      },
      { muted: true },
    );
    await flush();
    expect(setMuted).toHaveBeenLastCalledWith(true);
    handlers?.onSpeaking(true);
    handlers?.onSpeaking(false);
    expect(views.map((view) => view.phase)).toEqual(["listening", "speaking", "listening"]);
  });

  it("reports a call that never connected, but not one closed first", async () => {
    const failing = session(async () => {
      throw new Error("no microphone");
    });
    await flush();
    expect(failing.failed).toHaveBeenCalledTimes(1);

    const pending = deferred<{ setMuted(muted: boolean): void }>();
    let signal: AbortSignal | undefined;
    const closed = session((handlers) => {
      signal = handlers.signal;
      return pending.promise;
    });
    closed.live.close();
    expect(signal?.aborted).toBe(true);
    pending.reject(new Error("aborted"));
    await flush();
    expect(closed.failed).not.toHaveBeenCalled();
    expect(closed.views).toEqual([]);
  });

  it("leaves the screen alone when the bot goes quiet after its goodbye", async () => {
    let handlers: Parameters<LiveCallConnect>[0] | undefined;
    const { views } = session(
      async (next) => {
        handlers = next;
        return { setMuted: () => undefined };
      },
      { quiet: true },
    );
    await flush();
    handlers?.onSpeaking(true);
    handlers?.onSpeaking(false);
    expect(views.map((view) => view.phase)).toEqual(["listening", "speaking"]);
  });
});
