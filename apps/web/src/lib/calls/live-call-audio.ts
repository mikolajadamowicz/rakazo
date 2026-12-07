/** How often the bot's audio level is read to tell whether it is speaking. */
const LEVEL_POLL_MS = 100;
/** Quieter than this is the room, not the bot. */
const SPEAKING_LEVEL = 0.01;
/** Pauses between words shorter than this are still speech. */
const SPEAKING_HOLD_MS = 500;
/** A call whose audio has not connected by now goes on by turns. */
const CONNECT_TIMEOUT_MS = 15_000;
/** A dropped network gets this long to come back before the call ends. */
const RECONNECT_WAIT_MS = 10_000;

/**
 * A live call's audio: the microphone streamed to the voice provider and its voice played back,
 * over one WebRTC connection the server answers. The provider cuts its reply short when the
 * caller talks over it, so the microphone stays open and relies on echo cancellation.
 */
export async function openLiveCallAudio(options: {
  /** Sends the offer to the server and resolves with the provider's answer. */
  answer: (offerSdp: string) => Promise<string>;
  onSpeaking: (speaking: boolean) => void;
  /** The connection ended on its own: the other side hung up, or it failed. */
  onEnded: () => void;
  /** Aborted to close the call's audio. */
  signal: AbortSignal;
}): Promise<{ setMuted(muted: boolean): void }> {
  const { signal } = options;
  const microphone = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let connection: RTCPeerConnection | undefined;
  const speaker = new Audio();
  speaker.autoplay = true;
  let levelTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(levelTimer);
    clearTimeout(reconnectTimer);
    signal.removeEventListener("abort", close);
    for (const track of microphone.getTracks()) track.stop();
    connection?.close();
    speaker.srcObject = null;
    // Closed while connecting: whoever waits for the connection stops waiting.
    neverConnected?.(new Error("The call's audio was closed"));
  };
  /** Until audio flows, a lost connection is a call that never connected, not one that ended. */
  let neverConnected: ((error: Error) => void) | null = null;
  const lost = () => {
    if (closed) return;
    if (neverConnected) return neverConnected(new Error("The call's audio did not connect"));
    close();
    options.onEnded();
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", close, { once: true });
    const peer = new RTCPeerConnection();
    connection = peer;
    for (const track of microphone.getAudioTracks()) peer.addTrack(track, microphone);
    peer.ontrack = (event) => {
      speaker.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      // Hanging up at the other end closes the transport before the connection notices.
      const transport = event.receiver.transport;
      transport?.addEventListener("statechange", () => {
        if (transport.state === "closed" || transport.state === "failed") lost();
      });
      let speaking = false;
      let lastHeard = 0;
      let lastPacket = 0;
      levelTimer = setInterval(() => {
        // The newest packet's level stays readable after the audio stops, so only a packet
        // that arrived since the last reading counts.
        const [source] = event.receiver.getSynchronizationSources();
        const fresh = source !== undefined && source.timestamp !== lastPacket;
        if (source) lastPacket = source.timestamp;
        if (fresh && (source.audioLevel ?? 0) > SPEAKING_LEVEL) lastHeard = Date.now();
        const now = Date.now() - lastHeard < SPEAKING_HOLD_MS;
        if (now === speaking) return;
        speaking = now;
        options.onSpeaking(speaking);
      }, LEVEL_POLL_MS);
    };
    const connected = new Promise<void>((resolve, reject) => {
      neverConnected = reject;
      peer.onconnectionstatechange = () => {
        const state = peer.connectionState;
        clearTimeout(reconnectTimer);
        if (state === "connected") resolve();
        else if (state === "failed" || state === "closed") lost();
        else if (state === "disconnected") reconnectTimer = setTimeout(lost, RECONNECT_WAIT_MS);
      };
    });
    // It is awaited once the server has answered; failing before then is not left unhandled.
    connected.then(undefined, () => undefined);
    await peer.setLocalDescription(await peer.createOffer());
    const offer = peer.localDescription?.sdp;
    if (!offer) throw new Error("No WebRTC offer");
    const answer = await options.answer(offer);
    signal.throwIfAborted();
    await peer.setRemoteDescription({ type: "answer", sdp: answer });
    const timeout = setTimeout(lost, CONNECT_TIMEOUT_MS);
    await connected.finally(() => clearTimeout(timeout));
    signal.throwIfAborted();
    neverConnected = null;
  } catch (error) {
    close();
    throw error;
  }
  return {
    setMuted(muted) {
      for (const track of microphone.getAudioTracks()) track.enabled = !muted;
    },
  };
}
