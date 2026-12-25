import { useEffect, useState, useSyncExternalStore } from 'react';
import { recognitionIn, transcriptOf, voiceError, type Recognition } from './voice';

// Whether this browser can listen. That cannot change while the page is open, so there is
// nothing to subscribe to. The server answers no: the page arrives without the microphone and
// the browser adds it once the page runs, so the first render matches the server's HTML.
const noSubscription = () => () => undefined;

export function useVoiceSupported(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => recognitionIn(window) !== null,
    () => false,
  );
}

type VoiceButtonProps = {
  // True while a question is being asked or the fan must wait; it also stops the microphone.
  disabled: boolean;
  // The words heard so far, called again as they grow; `final` once the browser has settled.
  onText: (text: string, final: boolean) => void;
  // A message for the panel's notice line, or '' to clear it.
  onProblem: (message: string) => void;
};

export function VoiceButton({ disabled, onText, onProblem }: VoiceButtonProps) {
  const supported = useVoiceSupported();
  // The recognition that is listening now, or null. One press starts it, the next stops it.
  const [listening, setListening] = useState<Recognition | null>(null);

  // Asking or a rate-limit wait (`disabled` changes) or leaving the Ask tab runs this cleanup,
  // which stops the microphone. After a recognition has ended it does nothing: its handlers are
  // gone by then (onend below), so a late event can't clear the notice.
  useEffect(() => {
    if (!listening) return;
    return () => listening.abort();
  }, [listening, disabled]);

  if (!supported) return null;

  function toggle() {
    if (listening) {
      // The words so far stay in the box.
      listening.stop();
      return;
    }
    const Recognizer = recognitionIn(window);
    if (!Recognizer) return;
    const recognition = new Recognizer();
    recognition.lang = 'en-IN';
    // Show the words while the fan speaks, and stop after one question.
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const { text, final } = transcriptOf(event);
      onText(text, final);
    };
    recognition.onerror = (event) => onProblem(voiceError(event.error));
    recognition.onend = () => {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      setListening(null);
    };
    onProblem('');
    try {
      recognition.start();
      setListening(recognition);
    } catch {
      onProblem(voiceError('start-failed'));
    }
  }

  return (
    <button
      type="button"
      className="voice-button"
      aria-label="Ask by voice"
      aria-pressed={listening !== null}
      disabled={disabled}
      onClick={toggle}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    </button>
  );
}
