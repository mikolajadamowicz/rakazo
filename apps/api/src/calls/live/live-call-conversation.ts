import type { LiveCall } from "@rakazo/adapter-kit";
import { bestEffort, getLogger } from "@rakazo/logging";
import { LIVE_CALL_RESULTS } from "./live-call.prompt.js";
import { ASK_TOOL, END_CALL_TOOL } from "./live-call.tool-definition.js";

/** The call's chat, as the conversation needs it. */
export interface LiveCallChat {
  /** Writes a spoken exchange the bot took no part in into the chat. */
  record(exchange: { caller: string; reply: string }): Promise<void>;
  /** Passes the caller's request to the bot and resolves with what to say back. */
  ask(request: string): Promise<string>;
}

/**
 * Runs one live call's conversation: small talk is written into the chat as it was spoken, and
 * anything the voice model asks the bot becomes the bot's own turn there.
 */
export function converseLiveCall(call: LiveCall, chat: LiveCallChat, onClosed: () => void): void {
  /** What the caller said since the last exchange on record. */
  let heard: string[] = [];
  /** Chat writes happen in the order the call spoke them. */
  let written: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const next = written.then(work);
    // Whoever asked for the work hears its failure; the next write only waits for it to end.
    written = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  call.onEvent((event) => {
    if (event.type === "closed") {
      onClosed();
      return;
    }
    if (event.type === "caller_said") {
      heard.push(event.text);
      return;
    }
    let asked = false;
    for (const tool of event.toolCalls) {
      if (tool.name === END_CALL_TOOL) {
        call.hangUp();
        continue;
      }
      const request = tool.name === ASK_TOOL ? askedRequest(tool.arguments) : "";
      if (!request) {
        call.toolResult(tool.id, LIVE_CALL_RESULTS.failed);
        continue;
      }
      asked = true;
      inOrder(() => chat.ask(request)).then(
        (answer) => call.toolResult(tool.id, answer),
        (error: unknown) => {
          getLogger().warn("live call could not reach the bot", {
            reason: error instanceof Error ? error.name : "unknown",
          });
          call.toolResult(tool.id, LIVE_CALL_RESULTS.failed);
        },
      );
    }
    // The request is the caller's turn in the chat, so what was heard is already on record.
    if (asked) heard = [];
    else if (!event.relay && event.said) {
      const exchange = { caller: heard.join(" "), reply: event.said };
      heard = [];
      void inOrder(() => bestEffort("record a live call exchange", chat.record(exchange)));
    }
  });
}

function askedRequest(json: string): string {
  try {
    const request = (JSON.parse(json) as { request?: unknown }).request;
    return typeof request === "string" ? request.trim() : "";
  } catch {
    return "";
  }
}
