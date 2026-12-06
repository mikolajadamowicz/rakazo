import type { LiveCallEvent } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { createLiveCallProtocol, liveCallSession } from "./openai-live-call-protocol.js";

function protocol() {
  const sent: Record<string, unknown>[] = [];
  const events: LiveCallEvent[] = [];
  const end = vi.fn();
  const call = createLiveCallProtocol({
    send: (event) => sent.push(event),
    emit: (event) => events.push(event),
    end,
  });
  const replyDone = (output: unknown[]) => {
    call.receive({ type: "response.created" });
    call.receive({ type: "response.done", response: { output } });
  };
  return { call, sent, events, end, replyDone };
}

const spoken = (transcript: string) => ({
  type: "message",
  content: [{ type: "output_audio", transcript }],
});

describe("OpenAI live call protocol", () => {
  it("lets the caller interrupt and falls back to a voice the live model has", () => {
    const session = liveCallSession({
      apiKey: "key",
      voiceId: "onyx",
      offerSdp: "offer",
      instructions: "Be brief.",
      tools: [{ name: "ask", description: "Ask the bot.", parameters: { type: "object" } }],
    });
    expect(session.audio.input.turn_detection).toMatchObject({ interrupt_response: true });
    expect(session.audio.output.voice).toBe("marin");
    expect(session.tools).toEqual([
      {
        type: "function",
        name: "ask",
        description: "Ask the bot.",
        parameters: { type: "object" },
      },
    ]);
  });

  it("reports what the caller said before the reply that answered it", () => {
    const { call, events, replyDone } = protocol();
    call.receive({ type: "input_audio_buffer.committed", item_id: "item-1" });
    replyDone([spoken("Hi there.")]);
    expect(events).toEqual([]);
    call.receive({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item-1",
      transcript: " Hello ",
    });
    expect(events).toEqual([
      { type: "caller_said", text: "Hello" },
      { type: "reply", said: "Hi there.", toolCalls: [], relay: false },
    ]);
  });

  it("speaks a tool result after the reply under way, and marks that reply as relayed", () => {
    const { call, sent, events, replyDone } = protocol();
    call.receive({ type: "response.created" });
    call.toolResult("call-1", "It is sunny.");
    expect(sent.map((event) => event.type)).toEqual(["conversation.item.create"]);
    call.receive({
      type: "response.done",
      response: {
        output: [{ type: "function_call", call_id: "call-1", name: "ask", arguments: "{}" }],
      },
    });
    expect(sent.map((event) => event.type)).toEqual([
      "conversation.item.create",
      "response.create",
    ]);
    replyDone([spoken("It is sunny.")]);
    expect(events).toEqual([
      {
        type: "reply",
        said: "",
        toolCalls: [{ id: "call-1", name: "ask", arguments: "{}" }],
        relay: false,
      },
      { type: "reply", said: "It is sunny.", toolCalls: [], relay: true },
    ]);
  });

  it("hangs up only once the goodbye has played", () => {
    const { call, end } = protocol();
    call.receive({ type: "output_audio_buffer.started" });
    call.hangUp();
    expect(end).not.toHaveBeenCalled();
    call.receive({ type: "output_audio_buffer.stopped" });
    expect(end).toHaveBeenCalledTimes(1);
    call.close();
  });
});
