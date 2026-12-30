"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike | undefined;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex?: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike {
  readonly error?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

const subscribeNoop = () => () => {};
const getClientSpeechSupported = () => Boolean(getSpeechRecognitionCtor());
const getServerSpeechSupported = () => false;

function mapSpeechError(code: string | undefined): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission was blocked. Allow microphone access in your browser settings and try again.";
    case "no-speech":
      return "No speech was detected. Try speaking again.";
    case "audio-capture":
      return "No microphone was found. Check your audio input device and try again.";
    case "network":
      return "Speech recognition failed due to a network error. Check your connection and try again.";
    default:
      return "Speech recognition stopped unexpectedly. You can type your question or try again.";
  }
}

export interface UseSpeechInputResult {
  supported: boolean;
  listening: boolean;
  error: string | null;
  clearError: () => void;
  start: (baseText: string, onTranscript: (nextText: string) => void) => void;
  stop: () => void;
  toggle: (baseText: string, onTranscript: (nextText: string) => void) => void;
}

export function useSpeechInput(): UseSpeechInputResult {
  const supported = useSyncExternalStore(
    subscribeNoop,
    getClientSpeechSupported,
    getServerSpeechSupported
  );
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const activeRunIdRef = useRef(0);

  useEffect(() => {
    return () => {
      activeRunIdRef.current += 1;
      try {
        recognitionRef.current?.abort?.();
        recognitionRef.current?.stop();
      } catch {
        // Ignore teardown errors from already-stopped recognition instances
      }
      recognitionRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    activeRunIdRef.current += 1;
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    setListening(false);
    if (rec) {
      try {
        rec.stop();
      } catch {
        // Ignore errors if already ended
      }
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const start = useCallback(
    (baseText: string, onTranscript: (nextText: string) => void) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        return;
      }

      if (recognitionRef.current) {
        stop();
      }

      const runId = ++activeRunIdRef.current;
      const trimmedBase = baseText.trimEnd();
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang =
        typeof navigator !== "undefined" && navigator.language
          ? navigator.language
          : "en-US";

      rec.onresult = (event) => {
        if (activeRunIdRef.current !== runId) return;
        const parts: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const piece = event.results[i]?.[0]?.transcript?.trim();
          if (piece) parts.push(piece);
        }
        const spoken = parts.join(" ").replace(/\s+/g, " ").trim();
        if (!spoken) return;
        onTranscript(trimmedBase ? `${trimmedBase} ${spoken}` : spoken);
      };

      rec.onerror = (event) => {
        if (activeRunIdRef.current !== runId) return;
        if (event.error !== "aborted") {
          setError(mapSpeechError(event.error));
        }
        recognitionRef.current = null;
        setListening(false);
      };

      rec.onend = () => {
        if (activeRunIdRef.current !== runId) return;
        recognitionRef.current = null;
        setListening(false);
      };

      recognitionRef.current = rec;
      setError(null);
      setListening(true);

      try {
        rec.start();
      } catch {
        recognitionRef.current = null;
        setListening(false);
        setError(
          "Could not start speech recognition. Try again or type your question."
        );
      }
    },
    [stop]
  );

  const toggle = useCallback(
    (baseText: string, onTranscript: (nextText: string) => void) => {
      if (listening) {
        stop();
      } else {
        start(baseText, onTranscript);
      }
    },
    [listening, start, stop]
  );

  return {
    supported,
    listening,
    error,
    clearError,
    start,
    stop,
    toggle,
  };
}
