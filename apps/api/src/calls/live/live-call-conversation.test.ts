import type { LiveCall, LiveCallEvent } from "@rakazo/adapter-kit";
import { deferred, flush } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { LIVE_CALL_RESULTS } from "./live-call.prompt.js";
import { converseLiveCall } from "./live-call-conversation.js";

function conversation(ask: (request: string) => Promise<string> = async () => "Done.") {
  let emit: (event: LiveCallEvent) => void = () => undefined;
  const call = {
    answerSdp: "answer",
    onEvent: (listener: (event: LiveCallEvent) => void) => {
      emit = listener;
    },
    toolResult: vi.fn(),
    tell: vi.fn(),
    hangUp: vi.fn(),
  } satisfies LiveCall;
  const record = vi.fn(async (_exchange: { caller: string; reply: string }) => undefined);
  const closed = vi.fn();
  converseLiveCall(call, { record, ask }, closed);
  const reply = (said: string, tools: Array<[string, string]> = [], relay = false) =>
    emit({
      type: "reply",
      said,
      relay,
      toolCalls: tools.map(([name, args], index) => ({
        id: `call-${index}`,
        name,
        arguments: args,
      })),
    });
  return {
    call,
    record,
    closed,
    reply,
    say: (text: string) => emit({ type: "caller_said", text }),
    emit,
  };
}

describe("live call conversation", () => {
  it("writes small talk into the chat with everything the caller said before it", async () => {
    const { record, reply, say } = conversation();
    say("Hello");
    say("how are you?");
    reply("Doing well.");
    reply("Anything else?");
    await flush();
    expect(record.mock.calls.map(([exchange]) => exchange)).toEqual([
      { caller: "Hello how are you?", reply: "Doing well." },
      { caller: "", reply: "Anything else?" },
    ]);
  });

  it("passes a request to the bot and hands its answer back without recording either twice", async () => {
    const answer = deferred<string>();
    const ask = vi.fn(() => answer.promise);
    const { call, record, reply, say } = conversation(ask);
    say("What is on my calendar?");
    reply("One moment.", [["ask", JSON.stringify({ request: " Check the calendar " })]]);
    await flush();
    expect(ask).toHaveBeenCalledWith("Check the calendar");
    expect(call.toolResult).not.toHaveBeenCalled();
    answer.resolve("Nothing today.");
    await flush();
    expect(call.toolResult).toHaveBeenCalledWith("call-0", "Nothing today.");
    reply("Nothing today.", [], true);
    await flush();
    expect(record).not.toHaveBeenCalled();
  });

  it("tells the voice model when the bot could not be reached or the request was unreadable", async () => {
    const { call, reply } = conversation(async () => {
      throw new Error("offline");
    });
    reply("", [
      ["ask", JSON.stringify({ request: "Do it" })],
      ["ask", "not json"],
    ]);
    await flush();
    expect(call.toolResult.mock.calls).toEqual([
      ["call-1", LIVE_CALL_RESULTS.failed],
      ["call-0", LIVE_CALL_RESULTS.failed],
    ]);
  });

  it("hangs up when asked to and reports the call closing", () => {
    const { call, closed, reply, emit } = conversation();
    reply("Goodbye.", [["end_call", "{}"]]);
    expect(call.hangUp).toHaveBeenCalledTimes(1);
    emit({ type: "closed" });
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
