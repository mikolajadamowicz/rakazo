/** What the page tells the app. */
export type LiveCallPageMessage =
  | { type: "offer"; sdp: string }
  | { type: "connected" }
  | { type: "speaking"; speaking: boolean }
  | { type: "ended" }
  | { type: "failed"; message: string };

/** What the app tells the page. */
export type LiveCallPageCommand =
  | { type: "answer"; sdp: string }
  | { type: "mute"; muted: boolean };

/**
 * A page origin the web view treats as secure, which the microphone requires. Nothing is loaded
 * from it: the page is the string below.
 */
export const LIVE_CALL_PAGE_ORIGIN = "https://localhost";

/**
 * The live call's audio, run in a web view because WebRTC is built into it: the microphone
 * streamed to the voice provider and its voice played back. It mirrors the web app's
 * `live-call-audio.ts`, and says everything else to the app, which holds the call.
 */
const PAGE_SCRIPT = `
(function () {
  var LEVEL_POLL_MS = 100, SPEAKING_LEVEL = 0.01, SPEAKING_HOLD_MS = 500;
  var CONNECT_TIMEOUT_MS = 15000, RECONNECT_WAIT_MS = 10000;
  var microphone = null, connection = null, done = false, muted = false;
  var connectTimer, reconnectTimer;
  function tell(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
  function applyMute() {
    if (!microphone) return;
    microphone.getAudioTracks().forEach(function (track) { track.enabled = !muted; });
  }
  function end(message) {
    if (done) return;
    done = true;
    clearTimeout(connectTimer);
    clearTimeout(reconnectTimer);
    if (microphone) microphone.getTracks().forEach(function (track) { track.stop(); });
    if (connection) connection.close();
    tell(message);
  }
  function fail(error) { end({ type: "failed", message: String((error && error.name) || error) }); }
  window.liveCall = function (command) {
    if (command.type === "mute") { muted = command.muted; applyMute(); return; }
    if (command.type !== "answer" || !connection || done) return;
    connection.setRemoteDescription({ type: "answer", sdp: command.sdp }).then(function () {
      connectTimer = setTimeout(function () { fail("timeout"); }, CONNECT_TIMEOUT_MS);
    }, fail);
  };
  if (!navigator.mediaDevices || !window.RTCPeerConnection) return fail("unsupported");
  navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    .then(function (stream) {
      microphone = stream;
      applyMute();
      connection = new RTCPeerConnection();
      stream.getAudioTracks().forEach(function (track) { connection.addTrack(track, stream); });
      connection.ontrack = function (event) {
        document.getElementById("voice").srcObject = event.streams[0] || new MediaStream([event.track]);
        var transport = event.receiver.transport;
        if (transport) transport.onstatechange = function () {
          if (transport.state === "closed" || transport.state === "failed") end({ type: "ended" });
        };
        var speaking = false, lastHeard = 0, lastPacket = 0;
        setInterval(function () {
          if (done) return;
          var source = event.receiver.getSynchronizationSources()[0];
          var fresh = source !== undefined && source.timestamp !== lastPacket;
          if (source) lastPacket = source.timestamp;
          if (fresh && (source.audioLevel || 0) > SPEAKING_LEVEL) lastHeard = Date.now();
          var now = Date.now() - lastHeard < SPEAKING_HOLD_MS;
          if (now === speaking) return;
          speaking = now;
          tell({ type: "speaking", speaking: speaking });
        }, LEVEL_POLL_MS);
      };
      connection.onconnectionstatechange = function () {
        var state = connection.connectionState;
        clearTimeout(reconnectTimer);
        if (state === "connected") { clearTimeout(connectTimer); tell({ type: "connected" }); }
        else if (state === "failed" || state === "closed") end({ type: "ended" });
        else if (state === "disconnected") {
          reconnectTimer = setTimeout(function () { end({ type: "ended" }); }, RECONNECT_WAIT_MS);
        }
      };
      return connection.createOffer();
    })
    .then(function (offer) { return connection.setLocalDescription(offer); })
    .then(function () { tell({ type: "offer", sdp: connection.localDescription.sdp }); })
    .catch(fail);
})();
`;

export const LIVE_CALL_PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><audio id="voice" autoplay playsinline></audio><script>${PAGE_SCRIPT}</script></body></html>`;

/** The script that hands a command to the page. */
export function liveCallPageCommand(command: LiveCallPageCommand): string {
  return `window.liveCall(${JSON.stringify(command)});true;`;
}
