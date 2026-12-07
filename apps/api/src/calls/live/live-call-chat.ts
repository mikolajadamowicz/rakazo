import { wakeRun } from "@rakazo/adapters";
import type { Actor, ThreadSnapshot } from "@rakazo/contracts";
import {
  callClientNonce,
  callTurn,
  isApprovalAskBlock,
  isRunTerminalEvent,
  isSecretAskBlock,
  speechFromBlocks,
} from "@rakazo/core";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  runAsTenant,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { assertTeachingSendAllowed } from "../../bots/taught-skills.js";
import type { RouterDeps } from "../../router.js";
import { sendAsUser } from "../../threads/thread-send.js";
import { threadSnapshot } from "../../threads/thread-snapshot.js";
import { resolveThreadTarget } from "../../threads/thread-target.js";
import { LIVE_CALL_RESULTS, liveCallUpdate } from "./live-call.prompt.js";
import type { LiveCallChat } from "./live-call-conversation.js";

/** A reply longer than this is cut: the voice model retells it, and a call is not a reading. */
const MAX_RELAYED_CHARS = 4_000;

/**
 * A live call's side of the bot's chat. Every write carries the call's nonce, so the chat groups
 * the call and its hang-up finds the caller's turns, as for a call whose turns the client sends.
 */
export function liveCallChat(
  deps: RouterDeps,
  actor: Actor,
  call: { botId: string; botName: string; callId: string },
  io: {
    /** Gives the voice model news to pass on. */
    tell: (text: string) => void;
    /** Aborted when the call ends. */
    signal: AbortSignal;
  },
): LiveCallChat {
  /** Runs whose next stop someone already waits for. */
  const awaited = new Set<string>();
  const target = () => resolveThreadTarget(deps.prisma, actor, { botId: call.botId });

  /**
   * What the run wrote once it stops working: done, failed, or waiting on the caller. An approval
   * is answered on screen, which sends no turn, so `approvalAt` says where to watch for what the
   * run writes next.
   */
  const answerOf = async (
    runId: string,
    threadId: string,
    cursor: number,
  ): Promise<{ answer: string; approvalAt?: number }> => {
    let failed = false;
    for await (const event of deps.events.follow(threadId, cursor, io.signal)) {
      if (event.runId !== runId) continue;
      failed = event.type === "run.failed";
      if (isRunTerminalEvent(event) || event.type === "run.waiting_input") break;
    }
    io.signal.throwIfAborted();
    if (failed) return { answer: LIVE_CALL_RESULTS.failed };
    const snapshot = await threadSnapshot(deps, await target(), actor.userId);
    const reply = snapshot.messages.findLast(
      (message) =>
        message.role === "bot" && message.runId === runId && !message.id.startsWith("progress:"),
    );
    const said = speechFromBlocks(reply?.blocks ?? [])
      .trim()
      .slice(0, MAX_RELAYED_CHARS);
    const ask = reply?.blocks.find((block) => block.kind === "ask" && block.status !== "answered");
    if (!ask) return { answer: said || LIVE_CALL_RESULTS.nothingToSay };
    if (isSecretAskBlock(ask)) return { answer: `${said}\n${LIVE_CALL_RESULTS.enterCode}` };
    if (!isApprovalAskBlock(ask)) return { answer: `${said}\n${LIVE_CALL_RESULTS.answerAloud}` };
    return { answer: `${said}\n${LIVE_CALL_RESULTS.approveOnScreen}`, approvalAt: snapshot.cursor };
  };

  /** Waits for the run's next stop, one waiter per run, and watches on past an approval. */
  const nextStop = async (runId: string, threadId: string, cursor: number): Promise<string> => {
    awaited.add(runId);
    const stop = await answerOf(runId, threadId, cursor).finally(() => awaited.delete(runId));
    if (stop.approvalAt !== undefined) tellWhenDone(runId, threadId, stop.approvalAt);
    return stop.answer;
  };

  const tellWhenDone = (runId: string, threadId: string, cursor: number) => {
    if (awaited.has(runId)) return;
    void bestEffort(
      "relay a live call's finished work",
      runAsTenant(actor, () => nextStop(runId, threadId, cursor)).then((answer) =>
        io.tell(liveCallUpdate(call.botName, answer)),
      ),
    );
  };

  const pass = async (request: string, snapshot: ThreadSnapshot, threadId: string) => {
    const turn = callTurn(snapshot, request);
    if (turn.kind === "enter_code") return LIVE_CALL_RESULTS.enterCode;
    if (turn.kind === "approve_on_screen") {
      tellWhenDone(turn.runId, threadId, snapshot.cursor);
      return LIVE_CALL_RESULTS.approveOnScreen;
    }
    const clientNonce = callClientNonce(call.callId);
    let runId: string | null | undefined;
    if (turn.kind === "answer") {
      const answered = await deps.events.answerRunInput({
        spaceId: actor.spaceId,
        threadId,
        runId: turn.runId,
        messageId: turn.messageId,
        answeredByUserId: actor.userId,
        answer: turn.answer,
        clientNonce,
      });
      if (!answered) return LIVE_CALL_RESULTS.notStarted;
      await wakeRun(deps.jobs, turn.runId);
      runId = turn.runId;
    } else if (turn.kind === "follow_up") {
      await assertTeachingSendAllowed(deps.prisma, actor.spaceId, call.botId);
      const sent = await deps.events.sendUserMessage({
        spaceId: actor.spaceId,
        threadId,
        botId: call.botId,
        userId: actor.userId,
        authorUserId: actor.userId,
        blocks: [{ kind: "text", text: request }],
        prompt: request,
        trigger: "follow_up",
        clientNonce,
      });
      if (sent.taskId && sent.runId) await wakeRun(deps.jobs, sent.runId);
      runId = sent.runId ?? snapshot.run?.id;
    } else {
      const sent = await sendAsUser(deps, actor, { botId: call.botId, clientNonce, text: request });
      runId = "runId" in sent ? sent.runId : undefined;
    }
    if (!runId) return LIVE_CALL_RESULTS.notStarted;
    // The run is already being waited for: its one answer is said once.
    if (awaited.has(runId)) return LIVE_CALL_RESULTS.passedOn;
    return nextStop(runId, threadId, snapshot.cursor);
  };

  return {
    ask: (request) =>
      runAsTenant(actor, async () => {
        const bot = await target();
        return pass(request, await threadSnapshot(deps, bot, actor.userId), bot.threadId);
      }),
    record: (exchange) =>
      runAsTenant(actor, async () => {
        const { threadId } = await target();
        if (exchange.caller) {
          await deps.events.sendUserMessage({
            spaceId: actor.spaceId,
            threadId,
            botId: call.botId,
            userId: actor.userId,
            authorUserId: actor.userId,
            blocks: [{ kind: "text", text: exchange.caller }],
            prompt: exchange.caller,
            trigger: "user",
            clientNonce: callClientNonce(call.callId),
            createRun: false,
          });
        }
        const blocks = [{ kind: "text" as const, text: exchange.reply }];
        const event = await deps.prisma.$transaction(async (tx) => {
          const message = await createThreadMessageInTransaction(tx, {
            threadId,
            role: "bot",
            botId: call.botId,
            blocks,
            clientNonce: callClientNonce(call.callId),
          });
          return appendEventInTransaction(tx, {
            spaceId: actor.spaceId,
            threadId,
            botId: call.botId,
            type: "thread.message.created",
            payload: { messageId: message.id, role: "bot", blocks, callId: call.callId },
          });
        });
        await deps.events.notify(threadId, event.seq);
      }),
  };
}
