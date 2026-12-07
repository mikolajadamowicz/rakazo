import { isRunWorking } from "../runs/run-state.js";
import type { CallExchange, CallThread } from "./call-session.js";
import { callTurn } from "./call-session.js";
import { speechFromBlocks } from "./speech-text.js";
import type { VoiceChatMessage } from "./voice-chat-groups.js";
import { groupVoiceChats } from "./voice-chat-groups.js";

/** Per-device opt-in to live calls where the voice connection can hold one. */
export const liveCallPreference = {
  key: "rakazo.live-call",
  parse: (value: string | null) => value === "1",
  serialize: (enabled: boolean) => (enabled ? "1" : null),
};

/** What a live call shows and whether it may listen, read from its audio and its chat. */
export function liveCallView(
  thread: (CallThread & { messages: readonly VoiceChatMessage[] }) | null,
  call: { callId: string; speaking: boolean },
): {
  phase: "listening" | "thinking" | "speaking";
  exchanges: CallExchange[];
  /** What the bot waits for on screen. A code is never said aloud, so the microphone shuts. */
  onScreen: "code" | "approval" | null;
} {
  const turn = callTurn(thread, "");
  const working = [thread?.run, ...(thread?.activeRuns ?? [])].some((run) =>
    isRunWorking(run?.status),
  );
  return {
    phase: call.speaking ? "speaking" : working ? "thinking" : "listening",
    exchanges: liveCallExchanges(thread?.messages ?? [], call.callId),
    onScreen:
      turn.kind === "enter_code" ? "code" : turn.kind === "approve_on_screen" ? "approval" : null,
  };
}

/** The call's transcript, as the server wrote it into the chat. */
function liveCallExchanges(messages: readonly VoiceChatMessage[], callId: string): CallExchange[] {
  const exchanges: CallExchange[] = [];
  for (const item of groupVoiceChats([...messages])) {
    if (item.kind !== "voiceChat" || item.callId !== callId) continue;
    for (const message of item.messages) {
      if (message === item.marker || message.id.startsWith("progress:")) continue;
      const first = message.blocks[0];
      // The bot's opening line lives on its call request, not in a message of its own.
      const text =
        first?.kind === "call_request" ? first.opening : speechFromBlocks(message.blocks);
      if (text.trim()) {
        exchanges.push({ role: message.role === "user" ? "user" : "bot", text: text.trim() });
      }
    }
  }
  return exchanges;
}

export type LiveCallView = ReturnType<typeof liveCallView>;

/** The device's end of a live call's audio, however the platform connects it. */
export type LiveCallConnect = (handlers: {
  onSpeaking: (speaking: boolean) => void;
  /** The other side hung up, or the connection was lost. */
  onEnded: () => void;
  /** Aborted when the call closes; the audio closes with it. */
  signal: AbortSignal;
}) => Promise<{ setMuted(muted: boolean): void }>;

/**
 * A call that streams audio both ways. The server writes what was said into the chat and reaches
 * the bot, so the device only connects the audio and shows what the audio and the chat say.
 */
export function startLiveCallSession(host: {
  callId: string;
  connect: LiveCallConnect;
  thread: () => Parameters<typeof liveCallView>[0];
  muted: () => boolean;
  /** Called whenever the call's audio or chat changes what it shows. */
  show: (view: LiveCallView) => void;
  /** The bot went quiet. True ends the call there, after its goodbye. */
  quiet: () => boolean;
  ended: () => void;
  /** The call never connected; nothing of it is left running. */
  failed: (error: unknown) => void;
}): { sync(): void; close(): void } {
  const abort = new AbortController();
  const { signal } = abort;
  let audio: Awaited<ReturnType<LiveCallConnect>> | null = null;
  let speaking = false;
  const sync = () => {
    if (signal.aborted) return;
    const view = liveCallView(host.thread(), { callId: host.callId, speaking });
    audio?.setMuted(host.muted() || view.onScreen === "code");
    host.show(view);
  };
  host
    .connect({
      onSpeaking: (next) => {
        speaking = next;
        if (!speaking && host.quiet()) return;
        sync();
      },
      onEnded: () => {
        if (!signal.aborted) host.ended();
      },
      signal,
    })
    .then(
      (connected) => {
        audio = connected;
        sync();
      },
      (error: unknown) => {
        if (signal.aborted) return;
        abort.abort();
        host.failed(error);
      },
    );
  return { sync, close: () => abort.abort() };
}
