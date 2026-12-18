/** Browser and provider boundary: mono, signed 16-bit little-endian PCM at 16 kHz. */
export const speechSampleRate = 16000;
export const speechSeconds = 120;

export interface SpeechModel {
  id: string;
  name: string;
  maxSeconds: number;
  languages?: string[];
}

export interface SpeechChoice extends SpeechModel {
  connectionId: string;
  connectionName: string;
  destination: string;
}

export interface SpeechPortV1 {
  destination: string;
  models: SpeechModel[];
  transcribe(input: { model: string; wav: Uint8Array; language?: string; signal: AbortSignal }): Promise<string>;
}

export const speechProviders = [
  { id: "openai", name: "OpenAI", site: "openai.com", description: "GPT-Transcribe for multilingual recordings." },
  { id: "elevenlabs", name: "ElevenLabs", site: "elevenlabs.io", description: "Scribe v3 and v2 for multilingual recordings." },
  { id: "deepgram", name: "Deepgram", site: "deepgram.com", description: "Nova-3 for speech that switches between languages." },
  { id: "sarvam", name: "Sarvam", site: "sarvam.ai", description: "Saaras v4 for English and Indian languages, up to 30 seconds." },
  { id: "self-hosted", name: "Self-hosted", site: "ubyss", description: "Use the server administrator’s OpenAI-compatible transcription endpoint, including Qwen3-ASR." },
] as const;
