import type { LiveCall } from "@rakazo/adapter-kit";
import { NoVoiceConfigured } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { AI_CONSENT_REQUIRED } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { assertTeachingSendAllowed } from "../../bots/taught-skills.js";
import { settleWithTimeout } from "../../messaging/team-chat-startup.js";
import type { RouterDeps } from "../../router.js";
import { resolveThreadTarget } from "../../threads/thread-target.js";
import { hasCredentialVoiceConsent } from "../../voice/credential-consent.js";
import {
  resolveVoiceTarget,
  voiceContext,
  voiceProviderFor,
  withVoiceConnection,
} from "../voice.js";
import { liveCallInstructions } from "./live-call.prompt.js";
import { liveCallTools } from "./live-call.tool-definition.js";
import { liveCallChat } from "./live-call-chat.js";
import { converseLiveCall } from "./live-call-conversation.js";

/** How long a stopping server waits for its calls to say their last words. */
const SHUTDOWN_WAIT_MS = 16_000;

/**
 * The live calls this process holds the control side of, one per person: the caller's audio
 * flows between their device and the provider, so only this process can reach the bot for them.
 */
export function createLiveCalls(deps: RouterDeps) {
  const calls = new Map<string, { call: LiveCall; callId: string; closed: Promise<void> }>();
  let stopping = false;
  const refuseWhenStopping = () => {
    if (stopping) throw new ClientError("SERVICE_UNAVAILABLE", "The server is restarting.");
  };

  return {
    /** Answers the caller's WebRTC offer and starts the call's conversation with the bot. */
    async start(
      actor: Actor,
      input: { botId: string; callId: string; offerSdp: string; opening?: string },
      signal?: AbortSignal,
    ): Promise<{ answerSdp: string }> {
      refuseWhenStopping();
      const target = await resolveThreadTarget(deps.prisma, actor, { botId: input.botId });
      if (target.kind !== "bot") throw new ClientError("BAD_REQUEST", "Live calls are with a bot.");
      await assertTeachingSendAllowed(deps.prisma, actor.spaceId, target.botId);
      const voice = await resolveVoiceTarget(deps, actor, { botId: input.botId, signal }).catch(
        (error: unknown) => {
          if (error instanceof NoVoiceConfigured)
            throw new ClientError("BAD_REQUEST", error.message);
          throw error;
        },
      );
      const provider = await voiceProviderFor(deps, voice.cred.provider);
      // Speech the operator funds is priced per request, which a call's open stream is not.
      if (voice.deployment || !provider.openLiveCall) {
        throw new ClientError("BAD_REQUEST", "This voice connection cannot hold a live call.");
      }
      for (const operation of ["transcribe", "synthesize"] as const) {
        const consented = await hasCredentialVoiceConsent(
          deps.prisma,
          actor,
          voice.cred.provider,
          voice.apiKey,
          operation,
        );
        if (!consented) {
          throw new ClientError("FORBIDDEN", AI_CONSENT_REQUIRED, "AI_CONSENT_REQUIRED");
        }
      }
      const bot = { name: target.bot.name, description: target.bot.description };
      const call = await withVoiceConnection(voice.cred.provider, voice.linked, () =>
        provider.openLiveCall!(
          {
            apiKey: voice.apiKey,
            voiceId: voice.voiceId,
            offerSdp: input.offerSdp,
            instructions: liveCallInstructions(bot),
            tools: liveCallTools(bot.name),
            ...(input.opening ? { opening: input.opening } : {}),
            signal,
          },
          voiceContext(actor, signal),
        ),
      );
      if (stopping) {
        // The server began stopping while the provider answered: nothing here would hold the call.
        call.hangUp();
        refuseWhenStopping();
      }
      // A person is on one call at a time; a new one ends the call it replaces.
      calls.get(actor.userId)?.call.hangUp();
      const ended = new AbortController();
      const closed = new Promise<void>((resolve) => {
        converseLiveCall(
          call,
          liveCallChat(
            deps,
            actor,
            { botId: target.botId, botName: bot.name, callId: input.callId },
            { tell: (text) => call.tell(text), signal: ended.signal },
          ),
          () => {
            ended.abort();
            if (calls.get(actor.userId)?.call === call) calls.delete(actor.userId);
            resolve();
          },
        );
      });
      calls.set(actor.userId, { call, callId: input.callId, closed });
      return { answerSdp: call.answerSdp };
    },
    /** Ends a call its caller gave up on, such as one whose audio never connected. */
    end(actor: Actor, callId: string): void {
      const held = calls.get(actor.userId);
      if (held?.callId === callId) held.call.hangUp();
    },
    /** Ends every call before the process stops, so no caller is left talking to no one. */
    async stop(): Promise<void> {
      stopping = true;
      const open = [...calls.values()];
      for (const { call } of open) call.hangUp();
      await settleWithTimeout(Promise.all(open.map(({ closed }) => closed)), SHUTDOWN_WAIT_MS);
    },
  };
}

export type LiveCalls = ReturnType<typeof createLiveCalls>;
