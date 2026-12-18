import { speechSampleRate, speechSeconds, type SpeechChoice } from "@ubyss/contract";
import { api, ApiError } from "../lib/api";
import { useEffect, useRef, useState, type RefObject } from "react";

function pcm16(samples: Float32Array) {
  const bytes = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, i) => bytes.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true));
  return new Blob([bytes.buffer], { type: "audio/pcm" });
}
const stopTracks = (stream?: MediaStream) => stream?.getTracks().forEach(track => track.stop());
type Session = {
  choice?: SpeechChoice;
  abort?: AbortController;
  recorder?: MediaRecorder;
  context?: AudioContext;
  interval?: number;
  timeout?: number;
  start: number;
  end: number;
  draft: string;
};

function release(s: Session) {
  clearInterval(s.interval);
  clearTimeout(s.timeout);
  if (s.recorder?.state === "recording") s.recorder.stop();
  stopTracks(s.recorder?.stream);
  if (s.context?.state !== "closed") void s.context?.close();
}

export function useDictation(input: RefObject<HTMLTextAreaElement | null>, change: (value: string) => void, disabled: boolean) {
  const current = useRef<Session | null>(null);
  const worker = useRef<Worker | null>(null);
  const idle = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);

  function dispose() {
    clearTimeout(idle.current);
    worker.current?.terminate();
    worker.current = null;
  }
  function prepare() {
    clearTimeout(idle.current);
    if (!worker.current) {
      const w = new Worker(new URL("./dictation.worker.ts", import.meta.url), { type: "module" });
      worker.current = w;
      w.onerror = dispose;
      w.postMessage({});
    }
    if (!current.current) idle.current = window.setTimeout(dispose, 120000);
  }
  function cancel(message = "") {
    const s = current.current;
    current.current = null;
    s?.abort?.abort();
    if (s) release(s);
    dispose();
    setStatus("");
    setError(message);
  }
  useEffect(() => {
    const leave = () => { if (current.current) cancel(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") leave(); };
    const hide = () => { if (document.hidden && current.current?.recorder?.state !== "inactive") leave(); };
    window.addEventListener("pagehide", leave);
    window.addEventListener("keydown", key);
    document.addEventListener("visibilitychange", hide);
    if (disabled) leave();
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("keydown", key);
      document.removeEventListener("visibilitychange", hide);
      leave();
      dispose();
    };
  }, [disabled]);

  async function transcribe(s: Session, blob: Blob, language: string) {
    if (current.current !== s) return;
    try {
      const audio = await new OfflineAudioContext(1, 1, speechSampleRate).decodeAudioData(await blob.arrayBuffer());
      if (current.current !== s) return;
      const samples = audio.getChannelData(0);
      if (audio.duration < 0.35 || !samples.some(v => Math.abs(v) > 0.008)) {
        return cancel("No speech detected. Check your microphone and try again.");
      }
      const insert = (text: string) => {
        if (current.current !== s) return;
        if (!text) return cancel("No speech detected. Try again.");
        const el = input.current;
        if (!el || el.value !== s.draft) return cancel("The draft changed. Please dictate again.");
        const before = s.draft.slice(0, s.start);
        const after = s.draft.slice(s.end);
        const prefix = before + (/\S$/.test(before) ? " " : "") + text;
        const suffix = (/^[\p{L}\p{N}]/u.test(after) ? " " : "") + after;
        current.current = null;
        clearTimeout(s.timeout);
        if (worker.current) {
          worker.current.onmessage = worker.current.onerror = null;
          idle.current = window.setTimeout(dispose, 60000);
        }
        setStatus("");
        change(prefix + suffix);
        requestAnimationFrame(() => {
          if (el.isConnected) {
            el.focus({ preventScroll: true });
            el.setSelectionRange(prefix.length, prefix.length);
          }
        });
      };
      if (s.choice) {
        s.abort = new AbortController();
        const pcm = pcm16(samples.subarray(0, s.choice.maxSeconds * speechSampleRate));
        try {
          const result = await api.transcribe(s.choice, language, pcm, s.abort.signal);
          insert(result.text);
        } catch (error) {
          if (current.current === s) cancel(error instanceof ApiError ? error.errors[0] ?? error.message : "Couldn’t reach the transcription service.");
        }
        return;
      }
      prepare();
      const w = worker.current!;
      w.onerror = () => { if (current.current === s) cancel("Speech recognition couldn’t start in this browser."); };
      w.onmessage = ({ data }) => {
        if (current.current !== s) return;
        if (data.status) return setStatus(data.status);
        if (data.error) return cancel(data.error);
        insert(data.text);
      };
      s.timeout = window.setTimeout(() => cancel("Transcription timed out. Try again."), 180000);
      w.postMessage({ audio: samples, language }, [samples.buffer]);
    } catch {
      if (current.current === s) cancel("Couldn’t read the recording. Try a longer message.");
    }
  }

  function finish() {
    const s = current.current;
    if (!s) return;
    if (!s.recorder) return cancel("Release after recording starts.");
    if (s.recorder.state !== "recording") return;
    setStatus("Transcribing…");
    release(s);
  }

  async function begin(device: string, language: string, choice?: SpeechChoice) {
    const el = input.current;
    if (!el || disabled || current.current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      return cancel("Dictation needs HTTPS or localhost and a browser with microphone support.");
    const s: Session = { choice, draft: el.value, start: el.selectionStart, end: el.selectionEnd };
    current.current = s;
    setError("");
    setSeconds(0);
    setLevel(0);
    setStatus("Waiting for microphone…");
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(device ? { deviceId: { exact: device } } : {}), channelCount: 1, noiseSuppression: true,
      } });
      if (current.current !== s) return stopTracks(stream);
      const recorder = s.recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => void transcribe(s, new Blob(chunks, { type: recorder.mimeType }), language);
      const lost = () => { if (current.current === s) cancel("Microphone disconnected. Choose another input."); };
      recorder.onerror = lost;
      stream.getAudioTracks()[0]!.onended = lost;
      const ctx = s.context = new AudioContext();
      const meter = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(meter);
      const buffer = new Float32Array(meter.fftSize);
      const started = performance.now();
      recorder.start();
      if (!choice) prepare();
      setStatus("Recording");
      s.interval = window.setInterval(() => {
        meter.getFloatTimeDomainData(buffer);
        setLevel(Math.min(1, Math.max(...buffer) * 5));
        setSeconds(Math.floor((performance.now() - started) / 1000));
      }, 100);
      s.timeout = window.setTimeout(finish, (choice?.maxSeconds ?? speechSeconds) * 1000);
    } catch (err) {
      stopTracks(stream);
      if (current.current !== s) return;
      const name = err instanceof DOMException ? err.name : "";
      cancel(name === "NotAllowedError" ? "Allow microphone access in your browser to dictate."
        : name === "NotFoundError" || name === "OverconstrainedError" ? "Microphone unavailable. Select another microphone."
        : "Couldn’t open the microphone. Check whether another app is using it.");
    }
  }
  return { begin, cancel, finish, prepare, status, error, level, seconds };
}
