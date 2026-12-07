import type { LiveCall, LiveCallEvent, LiveCallRequest } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import WebSocket from "ws";
import { requireOk } from "../../../voice/voice-http.js";
import { createLiveCallProtocol, liveCallSession } from "./openai-live-call-protocol.js";

const API = "https://api.openai.com/v1";
const CONTROL_URL = "wss://api.openai.com/v1/realtime";
const CONNECT_TIMEOUT_MS = 20_000;

/**
 * Starts the call with the caller's offer, then joins it over the provider's control socket.
 * The caller's audio goes straight to the provider; only events pass through here.
 */
export async function openOpenAiLiveCall(
  request: LiveCallRequest,
  contextSignal: AbortSignal,
): Promise<LiveCall> {
  const signal = deadlineSignal(CONNECT_TIMEOUT_MS, request.signal ?? contextSignal);
  const headers = { authorization: `Bearer ${request.apiKey}` };
  const form = new FormData();
  form.set("sdp", request.offerSdp);
  form.set("session", JSON.stringify(liveCallSession(request)));
  const res = await fetch(`${API}/realtime/calls`, { method: "POST", headers, body: form, signal });
  await requireOk(res, "OpenAI", "starting the call");
  const answerSdp = await res.text();
  const callId = res.headers.get("location")?.split("/").pop();
  if (!callId) throw new Error("The live call started without an id");
  const endAtProvider = () =>
    bestEffort(
      "end a live call",
      fetch(`${API}/realtime/calls/${encodeURIComponent(callId)}/hangup`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      }),
    );

  const socket = new WebSocket(`${CONTROL_URL}?call_id=${encodeURIComponent(callId)}`, {
    headers,
    handshakeTimeout: CONNECT_TIMEOUT_MS,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
  } catch (error) {
    // Without control the call could never reach the bot: do not leave the caller on it.
    await endAtProvider();
    throw error;
  }

  let listener: ((event: LiveCallEvent) => void) | undefined;
  let closed = false;
  let hungUp = false;
  const protocol = createLiveCallProtocol({
    send: (event) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    },
    emit: (event) => listener?.(event),
    end: () => {
      hungUp = true;
      void endAtProvider().then(() => socket.close());
    },
  });
  socket.on("message", (data) => {
    let event: unknown;
    try {
      event = JSON.parse(String(data));
    } catch {
      return;
    }
    if (event && typeof event === "object") protocol.receive(event as Record<string, unknown>);
  });
  // The socket's own failures end in a close; the listener keeps them from being unhandled.
  socket.on("error", () => undefined);
  socket.on("close", () => {
    if (closed) return;
    closed = true;
    protocol.close();
    // Control was lost while the caller may still be talking: without it the bot is out of reach.
    if (!hungUp) void endAtProvider();
    listener?.({ type: "closed" });
  });
  protocol.open(request.opening);

  return {
    answerSdp,
    onEvent: (next) => {
      listener = next;
    },
    toolResult: (id, output) => protocol.toolResult(id, output),
    tell: (text) => protocol.tell(text),
    hangUp: () => protocol.hangUp(),
  };
}
