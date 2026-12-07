import type { LiveCallConnect } from "@rakazo/core";
import { useSyncExternalStore } from "react";
import type { LiveCallPageCommand, LiveCallPageMessage } from "./live-call-page";

/** The page the call's web view runs, while a live call's audio is open. */
type OpenPage = {
  /** Remounts the web view for each call. */
  key: number;
  onMessage: (message: LiveCallPageMessage) => void;
};

let page: OpenPage | null = null;
let send: ((command: LiveCallPageCommand) => void) | null = null;
let serial = 0;
const watchers = new Set<() => void>();

function show(next: OpenPage | null) {
  page = next;
  if (!next) send = null;
  for (const watcher of [...watchers]) watcher();
}

function subscribe(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

const openPage = () => page;

/** The page to run, for the one component that hosts the web view. */
export function useLiveCallPage(): OpenPage | null {
  return useSyncExternalStore(subscribe, openPage, openPage);
}

/** The mounted web view registers how to reach its page, and forgets it on unmount. */
export function attachLiveCallPage(key: number, post: (command: LiveCallPageCommand) => void) {
  if (page?.key === key) send = post;
  return () => {
    if (send === post) send = null;
  };
}

/**
 * Connects a live call's audio through the web view: the page makes the WebRTC offer, the
 * server answers it, and the page reports the bot's voice and the end of the call.
 */
export function liveCallBridge(
  answer: (offerSdp: string, signal: AbortSignal) => Promise<string>,
  /** The server answered a call whose audio then never connected. */
  abandon: () => void,
): LiveCallConnect {
  return ({ onSpeaking, onEnded, signal }) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const key = ++serial;
      let muted = false;
      let connected = false;
      /** The server was asked for the call, so it may hold one. */
      let asked = false;
      const close = () => {
        signal.removeEventListener("abort", close);
        if (page?.key === key) show(null);
        if (asked && !connected) abandon();
      };
      const fail = (error: unknown) => {
        close();
        reject(error);
      };
      signal.addEventListener("abort", close, { once: true });
      show({
        key,
        onMessage: (message) => {
          if (page?.key !== key) return;
          if (message.type === "offer") {
            asked = true;
            answer(message.sdp, signal).then((sdp) => {
              if (page?.key === key) send?.({ type: "answer", sdp });
              // The call was dropped meanwhile, perhaps before the server held it: end it now.
              else abandon();
            }, fail);
          } else if (message.type === "connected") {
            connected = true;
            send?.({ type: "mute", muted });
            resolve({
              setMuted(next) {
                muted = next;
                if (page?.key === key) send?.({ type: "mute", muted });
              },
            });
          } else if (message.type === "speaking") onSpeaking(message.speaking);
          else if (!connected) {
            fail(new Error(message.type === "failed" ? message.message : "The call ended"));
          } else {
            close();
            onEnded();
          }
        },
      });
    });
}
