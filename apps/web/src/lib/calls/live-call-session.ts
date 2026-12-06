import type { LiveCallConnect } from "@rakazo/core";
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
  return async (handlers) => {
    const { signal } = handlers;
    await ensureVoiceConsent(selectedSpaceId(), undefined, signal);
    return openLiveCallAudio({
      ...handlers,
      answer: async (offerSdp) => {
        const { botId, callId, opening } = call;
        const input = { botId, callId, offerSdp, ...(opening ? { opening } : {}) };
        return (await rpc.voice.liveCall(input, { signal })).answerSdp;
      },
    });
  };
}
