import type { LiveCallEvent, LiveCallRequest } from "@rakazo/adapter-kit";
import { liveCallOpeningInstruction } from "./openai-live-call.prompt.js";

const MODEL = "gpt-realtime";
const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_VOICE = "marin";
/** The voices the realtime model speaks with; speech synthesis has more. */
const LIVE_VOICES = new Set([
  "alloy",
  "ash",
  "ballad",
  "cedar",
  "coral",
  "echo",
  "marin",
  "sage",
  "shimmer",
  "verse",
]);
/** A reply waits this long for the transcript of the turn it answers. */
export const TRANSCRIPT_WAIT_MS = 3_000;
/** A hang-up waits this long for the goodbye to finish playing. */
export const HANG_UP_WAIT_MS = 15_000;

type WireEvent = { type?: string } & Record<string, unknown>;
type ReplyEvent = Extract<LiveCallEvent, { type: "reply" }>;

export function liveCallSession(request: LiveCallRequest) {
  return {
    type: "realtime",
    model: MODEL,
    instructions: request.instructions,
    audio: {
      input: {
        transcription: { model: TRANSCRIBE_MODEL },
        noise_reduction: { type: "near_field" },
        // The provider ends the caller's turn and cuts its own reply short when they talk over it.
        turn_detection: { type: "semantic_vad", create_response: true, interrupt_response: true },
      },
      output: { voice: LIVE_VOICES.has(request.voiceId) ? request.voiceId : DEFAULT_VOICE },
    },
    tools: request.tools.map((tool) => ({ type: "function", ...tool })),
    tool_choice: "auto",
  };
}

/**
 * The call's control conversation: turns the provider's events into the call's own, and decides
 * what to send back. It owns no socket, so `send` and `end` are the transport's.
 */
export function createLiveCallProtocol(io: {
  send: (event: Record<string, unknown>) => void;
  emit: (event: LiveCallEvent) => void;
  /** Ends the call at the provider. */
  end: () => void;
}) {
  /** Caller turns committed to the conversation whose transcript has not arrived. */
  const untranscribed = new Set<string>();
  /** Replies held back until the turns before them are transcribed. */
  let held: ReplyEvent[] = [];
  let heldTimer: ReturnType<typeof setTimeout> | undefined;
  /** A reply is being generated, or was just asked for. */
  let replying = false;
  /** Words the server supplied are waiting for the current reply to end before they are spoken. */
  let replyOwed = false;
  /** The next reply to start is one the server asked for; the current one is. */
  let relayNext = false;
  let relaying = false;
  let playing = false;
  let hangingUp = false;
  let hangUpTimer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;

  const release = () => {
    clearTimeout(heldTimer);
    heldTimer = undefined;
    const replies = held;
    held = [];
    for (const reply of replies) io.emit(reply);
  };
  const requestReply = (response?: Record<string, unknown>) => {
    replying = true;
    replyOwed = false;
    relayNext = true;
    io.send({ type: "response.create", ...(response ? { response } : {}) });
  };
  const speakNext = () => {
    if (replying) replyOwed = true;
    else requestReply();
  };
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(heldTimer);
    clearTimeout(hangUpTimer);
    io.end();
  };

  return {
    open(opening: string | undefined) {
      if (opening) requestReply({ instructions: liveCallOpeningInstruction(opening) });
    },
    receive(event: WireEvent) {
      switch (event.type) {
        case "input_audio_buffer.committed":
          if (typeof event.item_id === "string") untranscribed.add(event.item_id);
          return;
        case "conversation.item.input_audio_transcription.completed":
        case "conversation.item.input_audio_transcription.failed": {
          const text = typeof event.transcript === "string" ? event.transcript.trim() : "";
          if (text) io.emit({ type: "caller_said", text });
          untranscribed.delete(String(event.item_id));
          if (untranscribed.size === 0) release();
          return;
        }
        case "response.created":
          replying = true;
          relaying = relayNext;
          relayNext = false;
          return;
        case "response.done": {
          replying = false;
          held.push(replyOf(event.response, relaying));
          relaying = false;
          if (untranscribed.size === 0) release();
          else heldTimer ??= setTimeout(release, TRANSCRIPT_WAIT_MS);
          if (replyOwed) requestReply();
          return;
        }
        case "output_audio_buffer.started":
          playing = true;
          return;
        case "output_audio_buffer.stopped":
        case "output_audio_buffer.cleared":
          playing = false;
          if (hangingUp) end();
          return;
        case "error": {
          // The reply asked for was refused. One already under way answers the tool result
          // when it ends; anything else leaves the turn to the caller.
          const code = (event.error as { code?: unknown } | undefined)?.code;
          if (code === "conversation_already_has_active_response") replyOwed = true;
          else replying = false;
          relayNext = false;
          return;
        }
      }
    },
    toolResult(id: string, output: string) {
      io.send({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: id, output },
      });
      speakNext();
    },
    tell(text: string) {
      io.send({
        type: "conversation.item.create",
        item: { type: "message", role: "system", content: [{ type: "input_text", text }] },
      });
      speakNext();
    },
    hangUp() {
      if (hangingUp) return;
      hangingUp = true;
      if (!playing) end();
      else hangUpTimer = setTimeout(end, HANG_UP_WAIT_MS);
    },
    /** The transport closed: nothing more is sent or emitted. */
    close() {
      ended = true;
      clearTimeout(heldTimer);
      clearTimeout(hangUpTimer);
    },
  };
}

function replyOf(response: unknown, relay: boolean): ReplyEvent {
  const output = (response as { output?: unknown } | undefined)?.output;
  const items = Array.isArray(output) ? (output as Record<string, unknown>[]) : [];
  const said: string[] = [];
  const toolCalls: ReplyEvent["toolCalls"] = [];
  for (const item of items) {
    if (item.type === "function_call" && typeof item.call_id === "string") {
      toolCalls.push({
        id: item.call_id,
        name: String(item.name ?? ""),
        arguments: typeof item.arguments === "string" ? item.arguments : "",
      });
    }
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content as Record<string, unknown>[]) {
      const text = part.transcript ?? part.text;
      if (typeof text === "string" && text.trim()) said.push(text.trim());
    }
  }
  return { type: "reply", said: said.join(" "), toolCalls, relay };
}
