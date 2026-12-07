/** What both kinds of realtime call share: a phone line's session and a live call. */
export const OPENAI_REALTIME_MODEL = "gpt-realtime-2.1";
export const OPENAI_REALTIME_TRANSCRIPTION_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_VOICE = "marin";
/** Voices the realtime models speak; the speech endpoint has a few more. */
const REALTIME_VOICES = new Set([
  "alloy",
  "ash",
  "ballad",
  "cedar",
  "coral",
  "echo",
  "marin",
  "sage",
  "shimmer",
  "verse",
]);

export function openAIRealtimeVoice(voiceId: string | undefined): string {
  return voiceId && REALTIME_VOICES.has(voiceId) ? voiceId : DEFAULT_VOICE;
}
