import { expect, it } from 'vitest';
import { recognitionIn, transcriptOf, voiceError, type RecognitionResultEvent } from './voice';

// A results list as the browser builds it: each result holds its best guess at index 0.
function event(...parts: [transcript: string, isFinal: boolean][]): RecognitionResultEvent {
  return {
    results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
  };
}

it('finds the standard or the webkit-prefixed constructor, and nothing where neither exists', () => {
  class Standard {}
  class Prefixed {}

  expect(recognitionIn({ SpeechRecognition: Standard })).toBe(Standard);
  expect(recognitionIn({ webkitSpeechRecognition: Prefixed })).toBe(Prefixed);
  expect(recognitionIn({ SpeechRecognition: Standard, webkitSpeechRecognition: Prefixed })).toBe(
    Standard,
  );
  // Firefox: neither, so the microphone button is never shown.
  expect(recognitionIn({})).toBeNull();
  expect(recognitionIn({ SpeechRecognition: 'not a constructor' })).toBeNull();
});

it('joins everything heard so far, and is final only when every part is', () => {
  expect(transcriptOf(event(['who has', false]))).toEqual({ text: 'who has', final: false });
  expect(transcriptOf(event(['Who has bowled best', true]))).toEqual({
    text: 'Who has bowled best',
    final: true,
  });
  expect(transcriptOf(event(['What is ', true], ['the score ', false]))).toEqual({
    text: 'What is the score',
    final: false,
  });
  expect(transcriptOf(event())).toEqual({ text: '', final: true });
});

it('explains each way recognition can stop, and says nothing when the fan stopped it', () => {
  expect(voiceError('not-allowed')).toBe(
    'Microphone blocked. Allow it for this site to ask by voice.',
  );
  expect(voiceError('service-not-allowed')).toBe(voiceError('not-allowed'));
  expect(voiceError('no-speech')).toBe('Didn’t catch that. Try again.');
  expect(voiceError('audio-capture')).toBe('No microphone found.');
  expect(voiceError('network')).toBe('Voice input needs a connection. Type your question instead.');
  expect(voiceError('aborted')).toBe('');
  expect(voiceError('something-new')).toBe('Voice input stopped. Type your question instead.');
});
