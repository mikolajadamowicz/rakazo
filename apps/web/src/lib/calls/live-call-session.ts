import type { LiveCallConnect } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { rpc, selectedSpaceId } from "../query/rpc.js";
import { openLiveCallAudio } from "./live-call-audio.js";
import { ensureVoiceConsent } from "./voice-consent.js";

/** Connects a live call's audio from this browser, once voice data sharing is allowed. */
export function liveCallConnection(call: {
  botId: string;
  callId: string;
  /** The line the bot opens with, when it placed the call. */
  opening: string;
}): LiveCallConnect {
  // The call keeps the Space it started in, whatever is selected by the time it connects.
  const context = { spaceId: selectedSpaceId() };
  return async (handlers) => {
    const { signal } = handlers;
    await ensureVoiceConsent(context.spaceId, undefined, signal);
    let asked = false;
    try {
      return await openLiveCallAudio({
        ...handlers,
        answer: async (offerSdp) => {
          const { botId, callId, opening } = call;
          const input = { botId, callId, offerSdp, ...(opening ? { opening } : {}) };
          // The server may hold the call even if its answer never arrives.
          asked = true;
          return (await rpc.voice.liveCall(input, { signal, context })).answerSdp;
        },
      });
    } catch (error) {
      // The server may hold a call this browser never joined: end it before the call goes on.
      if (asked) {
        void bestEffort(
          "end a live call that did not connect",
          rpc.voice.endLiveCall({ callId: call.callId }, { context }),
        );
      }
      throw error;
    }
  };
}
