/** How often the bot's audio level is read to tell whether it is speaking. */
const LEVEL_POLL_MS = 100;
/** Quieter than this is the room, not the bot. */
const SPEAKING_LEVEL = 0.01;
/** Pauses between words shorter than this are still speech. */
const SPEAKING_HOLD_MS = 500;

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
  const connection = new RTCPeerConnection();
  const speaker = new Audio();
  speaker.autoplay = true;
  let levelTimer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(levelTimer);
    signal.removeEventListener("abort", close);
    for (const track of microphone.getTracks()) track.stop();
    connection.close();
    speaker.srcObject = null;
  };
  const ended = () => {
    if (closed) return;
    close();
    options.onEnded();
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", close, { once: true });
    for (const track of microphone.getAudioTracks()) connection.addTrack(track, microphone);
    connection.ontrack = (event) => {
      speaker.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      // Hanging up at the other end closes the transport before the connection notices.
      const transport = event.receiver.transport;
      transport?.addEventListener("statechange", () => {
        if (transport.state === "closed" || transport.state === "failed") ended();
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
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed" || connection.connectionState === "closed") {
        ended();
      }
    };
    await connection.setLocalDescription(await connection.createOffer());
    const offer = connection.localDescription?.sdp;
    if (!offer) throw new Error("No WebRTC offer");
    const answer = await options.answer(offer);
    signal.throwIfAborted();
    await connection.setRemoteDescription({ type: "answer", sdp: answer });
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
