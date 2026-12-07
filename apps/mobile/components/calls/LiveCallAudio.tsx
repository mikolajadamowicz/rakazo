import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { attachLiveCallPage, useLiveCallPage } from "../../lib/calls/live-call-bridge";
import type { LiveCallPageMessage } from "../../lib/calls/live-call-page";
import {
  LIVE_CALL_PAGE,
  LIVE_CALL_PAGE_ORIGIN,
  liveCallPageCommand,
} from "../../lib/calls/live-call-page";

/**
 * Carries a live call's audio. It shows nothing: the call card is the call's interface, and this
 * web view only exists because WebRTC is built into it.
 */
export function LiveCallAudio() {
  const page = useLiveCallPage();
  return page ? <LiveCallPage key={page.key} page={page} /> : null;
}

function LiveCallPage({ page }: { page: NonNullable<ReturnType<typeof useLiveCallPage>> }) {
  const view = useRef<WebView<object>>(null);
  useEffect(
    () =>
      attachLiveCallPage(page.key, (command) =>
        view.current?.injectJavaScript(liveCallPageCommand(command)),
      ),
    [page.key],
  );
  const lost = () => page.onMessage({ type: "ended" });
  return (
    <View
      style={styles.hidden}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        ref={view}
        source={{ html: LIVE_CALL_PAGE, baseUrl: LIVE_CALL_PAGE_ORIGIN }}
        originWhitelist={[LIVE_CALL_PAGE_ORIGIN]}
        // Nothing is ever loaded from the page's origin, and it never navigates.
        onShouldStartLoadWithRequest={({ url }) => url.startsWith(LIVE_CALL_PAGE_ORIGIN)}
        onMessage={(event) => {
          const message = parseMessage(event.nativeEvent.data);
          if (message) page.onMessage(message);
        }}
        onError={lost}
        onRenderProcessGone={lost}
        onContentProcessDidTerminate={lost}
        javaScriptEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        // The app already holds the microphone permission the call asked for.
        mediaCapturePermissionGrantType="grant"
      />
    </View>
  );
}

function parseMessage(data: string): LiveCallPageMessage | null {
  try {
    const message = JSON.parse(data) as LiveCallPageMessage;
    return typeof message?.type === "string" ? message : null;
  } catch {
    return null;
  }
}

const styles = StyleSheet.create({
  // Laid out, so the system keeps the page running, but never seen or touched.
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0 },
});
