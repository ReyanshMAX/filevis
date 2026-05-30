import { useState, useEffect, useRef } from 'react';
import type React from 'react';
import Groq from 'groq-sdk';
import { commandBus } from './command-bus';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';

// SpeechRecognition is in the DOM lib but not typed on window.SpeechRecognition directly
// in some TS versions; webkitSpeechRecognition is always vendor-prefixed.
declare global {
  interface Window {
    SpeechRecognition: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition: new () => SpeechRecognitionInstance;
  }
}

interface SpeechRecognitionResultItem {
  readonly transcript: string;
  readonly confidence: number;
}

interface SpeechRecognitionResult {
  readonly [index: number]: SpeechRecognitionResultItem;
  readonly length: number;
  readonly isFinal: boolean;
}

interface SpeechRecognitionResultList {
  readonly [index: number]: SpeechRecognitionResult;
  readonly length: number;
}

interface SpeechRecognitionEvent extends Event {
  readonly results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

let warnedMissingKey = false;

export async function resolveVoiceCommand(
  transcript: string,
  nodes: Node[],
): Promise<void> {
  if (nodes.length === 0) return;

  const apiKey: string | undefined = import.meta.env.VITE_GROQ_API_KEY;
  if (!apiKey) {
    if (!warnedMissingKey) {
      console.warn('[voice-nav] VITE_GROQ_API_KEY is not set — voice matching disabled');
      warnedMissingKey = true;
    }
    return;
  }

  const groq = new Groq({ apiKey, dangerouslyAllowBrowser: true });
  const nodeLabels = nodes.map((n) => n.label).join('\n');

  try {
    const response = await groq.chat.completions.create({
      model: 'llama-3.1-8b-instant',
      messages: [
        {
          role: 'system',
          content:
            'You are a file navigator assistant. The user has spoken a navigation command.\n' +
            "You will be given a list of visible node names and the user's spoken text.\n" +
            'Reply with ONLY the exact node name from the list that best matches what the user said.\n' +
            'If no node is a reasonable match, reply with exactly: NO_MATCH\n' +
            'Do not explain, do not add punctuation, do not wrap in quotes.',
        },
        {
          role: 'user',
          content: `Visible nodes:\n${nodeLabels}\n\nUser said: "${transcript}"\n\nWhich node did the user mean?`,
        },
      ],
    });

    const returned = response.choices[0]?.message?.content?.trim() ?? 'NO_MATCH';
    if (returned === 'NO_MATCH') return;

    const matched = nodes.find((n) => n.label === returned);
    if (!matched) return;

    commandBus.emit({ type: 'select', nodeId: matched.id });
  } catch {
    // Network error or rate limit — degrade silently
  }
}

function startRecognition(
  Ctor: new () => SpeechRecognitionInstance,
  isListeningRef: React.MutableRefObject<boolean>,
  setListening: React.Dispatch<React.SetStateAction<boolean>>,
  recognitionRef: React.MutableRefObject<SpeechRecognitionInstance | null>,
) {
  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = false;
  rec.lang = 'en-US';

  rec.onresult = (event: SpeechRecognitionEvent) => {
    const last = event.results[event.results.length - 1];
    if (!last.isFinal) return;
    const transcript = last[0].transcript;
    const nodes = useAtlasStore.getState().currentNodes;
    void resolveVoiceCommand(transcript, nodes);
  };

  rec.onerror = (event: SpeechRecognitionErrorEvent) => {
    // 'no-speech' and 'aborted' are expected; anything else log once
    if (event.error !== 'no-speech' && event.error !== 'aborted') {
      console.warn('[voice-nav] SpeechRecognition error:', event.error);
    }
  };

  // Some browsers end continuous sessions on silence — restart if still listening
  rec.onend = () => {
    if (isListeningRef.current) {
      startRecognition(Ctor, isListeningRef, setListening, recognitionRef);
    }
  };

  recognitionRef.current = rec;
  rec.start();
}

export function useVoiceNav(): { listening: boolean; supported: boolean } {
  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  const supported = SpeechRecognitionCtor !== null;
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  // Ref tracks intent so onend closure doesn't see stale React state
  const isListeningRef = useRef(false);

  useEffect(() => {
    if (!SpeechRecognitionCtor) return;

    const Ctor = SpeechRecognitionCtor;

    function onKeyDown(e: KeyboardEvent) {
      if (e.repeat) return; // ignore key-repeat; only fire on initial press
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key !== ' ') return;

      e.preventDefault();

      if (isListeningRef.current) {
        // Toggle off
        isListeningRef.current = false;
        setListening(false);
        recognitionRef.current?.stop();
        recognitionRef.current = null;
      } else {
        // Toggle on
        isListeningRef.current = true;
        setListening(true);
        startRecognition(Ctor, isListeningRef, setListening, recognitionRef);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      isListeningRef.current = false;
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, [SpeechRecognitionCtor]);

  return { listening, supported };
}
