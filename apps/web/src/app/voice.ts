// Voice Ask: the browser's own speech recognition (the Web Speech API) turns what the fan says
// into text in the question box. Nothing reaches our server until the fan presses Ask, and the
// fan can correct the text first. The functions here are pure, so tests can check them without
// a browser; voice-button.tsx wires them to the page.

// The parts of the browser's recognition object we use. Chrome, Edge and Safari have it (Chrome
// and Edge send the audio to their own speech service); Firefox does not, so it gets no button.
export type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
export type RecognitionConstructor = new () => Recognition;

// What a result event carries: a list of results, each holding guesses (the best one first) and
// whether the browser has settled on it.
export type RecognitionResultEvent = {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
};

// The standard name first, then the prefixed one Chrome and Safari use. Anything that is not a
// constructor counts as missing.
export function recognitionIn(scope: object): RecognitionConstructor | null {
  const names = scope as Record<string, unknown>;
  const found = names.SpeechRecognition ?? names.webkitSpeechRecognition;
  return typeof found === 'function' ? (found as RecognitionConstructor) : null;
}

// Everything heard so far as one line, and whether it is final. While the fan speaks the text
// grows in the box; it is final when the browser has settled every part.
export function transcriptOf(event: RecognitionResultEvent): { text: string; final: boolean } {
  const results = Array.from(event.results);
  const text = results
    .map((result) => result[0]?.transcript ?? '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, final: results.every((result) => result.isFinal) };
}

// The error codes the browser gives when recognition stops early, in words a fan can act on.
// 'aborted' is the fan (or this page) stopping it, so there is nothing to say.
export function voiceError(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone blocked. Allow it for this site to ask by voice.';
    case 'no-speech':
      return 'Didn’t catch that. Try again.';
    case 'audio-capture':
      return 'No microphone found.';
    case 'network':
      return 'Voice input needs a connection. Type your question instead.';
    case 'aborted':
      return '';
    default:
      return 'Voice input stopped. Type your question instead.';
  }
}
