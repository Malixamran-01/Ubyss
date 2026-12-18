import * as Icons from "./icons";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { SpeechChoice } from "@ubyss/contract";
import { api } from "../lib/api";
import { useCan, useMe } from "../lib/auth";
import { useKept } from "../lib/kept";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CloseButton, PopoverButton, Select } from "./overlay";
import type { useDictation } from "./use-dictation";

const storageKey = "ubyss:dictation";
const defaults = { device: "", language: "", hold: false };
let settings = defaults;
try { settings = { ...defaults, ...JSON.parse(localStorage.getItem(storageKey) ?? "{}") }; } catch { /* private storage */ }
const listeners = new Set<() => void>();
function subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }
function save(patch: Partial<typeof defaults>) {
  settings = { ...settings, ...patch };
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* session only */ }
  listeners.forEach(f => f());
}

const names: Record<string, string> = {
  "en": "English",
  "zh": "Chinese",
  "de": "German",
  "es": "Spanish",
  "ru": "Russian",
  "ko": "Korean",
  "fr": "French",
  "ja": "Japanese",
  "pt": "Portuguese",
  "tr": "Turkish",
  "pl": "Polish",
  "ca": "Catalan",
  "nl": "Dutch",
  "ar": "Arabic",
  "sv": "Swedish",
  "it": "Italian",
  "id": "Indonesian",
  "hi": "Hindi",
  "fi": "Finnish",
  "vi": "Vietnamese",
  "he": "Hebrew",
  "uk": "Ukrainian",
  "el": "Greek",
  "ms": "Malay",
  "cs": "Czech",
  "ro": "Romanian",
  "da": "Danish",
  "hu": "Hungarian",
  "ta": "Tamil",
  "no": "Norwegian",
  "th": "Thai",
  "ur": "Urdu",
  "hr": "Croatian",
  "bg": "Bulgarian",
  "lt": "Lithuanian",
  "la": "Latin",
  "mi": "Maori",
  "ml": "Malayalam",
  "cy": "Welsh",
  "sk": "Slovak",
  "te": "Telugu",
  "fa": "Persian",
  "lv": "Latvian",
  "bn": "Bengali",
  "sr": "Serbian",
  "az": "Azerbaijani",
  "sl": "Slovenian",
  "kn": "Kannada",
  "et": "Estonian",
  "mk": "Macedonian",
  "br": "Breton",
  "eu": "Basque",
  "is": "Icelandic",
  "hy": "Armenian",
  "ne": "Nepali",
  "mn": "Mongolian",
  "bs": "Bosnian",
  "kk": "Kazakh",
  "sq": "Albanian",
  "sw": "Swahili",
  "gl": "Galician",
  "mr": "Marathi",
  "pa": "Punjabi",
  "si": "Sinhala",
  "km": "Khmer",
  "sn": "Shona",
  "yo": "Yoruba",
  "so": "Somali",
  "af": "Afrikaans",
  "oc": "Occitan",
  "ka": "Georgian",
  "be": "Belarusian",
  "tg": "Tajik",
  "sd": "Sindhi",
  "gu": "Gujarati",
  "am": "Amharic",
  "yi": "Yiddish",
  "lo": "Lao",
  "uz": "Uzbek",
  "fo": "Faroese",
  "ht": "Haitian creole",
  "ps": "Pashto",
  "tk": "Turkmen",
  "nn": "Nynorsk",
  "mt": "Maltese",
  "sa": "Sanskrit",
  "lb": "Luxembourgish",
  "my": "Burmese",
  "bo": "Tibetan",
  "tl": "Tagalog",
  "mg": "Malagasy",
  "as": "Assamese",
  "tt": "Tatar",
  "haw": "Hawaiian",
  "ln": "Lingala",
  "ha": "Hausa",
  "ba": "Bashkir",
  "jw": "Javanese",
  "su": "Sundanese"
};
const languages = Object.entries(names)
  .map(([code, name]) => ({ code, name }))
  .sort((a, b) => a.name.localeCompare(b.name));

const choiceKey = (c: SpeechChoice) => JSON.stringify([c.connectionId, c.id, c.destination]);
function useSpeechChoice() {
  const me = useMe();
  const [selected, select] = useKept("dictation:provider", "");
  const models = useQuery({
    queryKey: ["connections", "speech", me.user.id], queryFn: api.speechModels,
    enabled: !!selected, staleTime: 30000, retry: false,
  });
  const choice = models.data?.find(c => choiceKey(c) === selected);
  return { selected, select, choice, models };
}

function Options({ prepare, selection }: { prepare: () => void; selection: ReturnType<typeof useSpeechChoice> }) {
  const { choice, selected, select, models } = selection;
  const canManage = useCan("connection:manage");
  const { device, language, hold } = useSyncExternalStore(subscribe, () => settings);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [message, setMessage] = useState("");
  const [asking, setAsking] = useState(false);
  async function list() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter(d => d.kind === "audioinput" && d.deviceId));
    } catch { setMessage("Microphone access needs HTTPS or localhost."); }
  }
  useEffect(() => {
    if (!selected) prepare();
    void models.refetch();
    void list();
    navigator.mediaDevices?.addEventListener("devicechange", list);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", list);
  }, []);
  async function unlock() {
    setAsking(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      try { await list(); } finally { stream.getTracks().forEach(t => t.stop()); }
      setMessage("");
    } catch { setMessage("Allow microphone access in your browser settings."); }
    finally { setAsking(false); }
  }
  return <div className="space-y-3 text-[13px]">
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium text-muted">Microphone</legend>
      <div className="max-h-[min(12rem,30dvh)] overflow-y-auto overscroll-contain">
        {[{ deviceId: "", label: devices.find(d => d.deviceId === "default")?.label || "System default" },
          ...devices.filter(d => d.deviceId !== "default")].map((d, i) =>
          <label key={d.deviceId} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-lg px-2 py-1 hover:bg-raised-2 has-focus-visible:ring-2">
            <input type="radio" className="peer sr-only" name="dictation-input" checked={device === d.deviceId}
              onChange={() => save({ device: d.deviceId })} />
            <span className="flex-1 break-words">{d.label || "Microphone " + i}</span>
            <Icons.CheckIcon size={16} className="invisible shrink-0 text-accent-ink peer-checked:visible" />
          </label>)}
      </div>
      {device && !devices.some(d => d.deviceId === device) && <p role="status">Saved microphone unavailable</p>}
      {!devices.length && <button type="button" className="min-h-8 px-2 text-accent-ink hover:underline" disabled={asking} onClick={unlock}>
        {asking ? "Waiting for permission…" : "Allow access to list microphones"}
      </button>}
      {message && <p role="alert">{message}</p>}
    </fieldset>
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <span>Voice model</span>
      <Select aria-label="Voice model" className="w-full" value={selected} onChange={e => {
        const key = e.target.value;
        const next = models.data?.find(c => choiceKey(c) === key);
        if (language && next?.languages && !next.languages.includes(language)) save({ language: "" });
        select(key);
        if (!key) prepare();
      }}>
        <option value="">Whisper Small · local</option>
        {selected && !choice && <option value={selected} disabled>Unavailable</option>}
        {models.data?.map(c => <option key={choiceKey(c)} value={choiceKey(c)}>{c.name + " · " + c.connectionName}</option>)}
      </Select>
    </div>
    {choice && <p className="text-xs leading-5 text-ink-2">Audio goes to {choice.destination}. Provider charges may apply.{choice.maxSeconds < 120 && " Limit: " + choice.maxSeconds + " seconds."}</p>}
    {models.isError && <p role="alert">Couldn’t load speech connections.</p>}
    {canManage ? <Link className="inline-flex min-h-8 items-center rounded-lg border border-line-strong px-3 text-[13px] font-medium text-ink no-underline hover:bg-raised-2" to="/connections" search={{ dictation: true }}>
      {models.data?.length ? "Connect another provider" : "Connect a speech provider"}
    </Link> : !models.data?.length && <p className="text-xs text-muted">Adding a provider requires permission to manage connections.</p>}
    <div className="flex items-center justify-between gap-2">
      <span>Language</span>
      <Select aria-label="Language" className="w-40" value={language} onChange={e => save({ language: e.target.value })}>
        <option value="">Auto</option>
        {languages.filter(l => !choice?.languages || choice.languages.includes(l.code)).map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
      </Select>
    </div>
    <label className="flex min-h-8 cursor-pointer items-center justify-between gap-2">
      Hold to record
      <input type="checkbox" role="switch" checked={hold} onChange={e => save({ hold: e.target.checked })} />
    </label>
  </div>;
}

export function Dictation({ voice }: { voice: ReturnType<typeof useDictation> }) {
  const { device, language, hold } = useSyncExternalStore(subscribe, () => settings);
  const selection = useSpeechChoice();
  const pressed = useRef(false);
  const { begin, finish, cancel, status, level, seconds } = voice;
  const recording = status === "Recording";
  const label = recording ? "Finish dictation" : hold ? "Hold to record" : "Dictate";
  function start() {
    if (selection.selected && !selection.choice) {
      pressed.current = false;
      return cancel("Speech provider unavailable. Choose a voice model in dictation settings.");
    }
    void begin(device, language, selection.choice);
  }
  function release() {
    if (!pressed.current) return;
    pressed.current = false;
    finish();
  }
  return <>
    {status && <div className="flex h-8 min-w-0 flex-1 items-center gap-3 px-2 text-[13px]">
      <span role="status" className="truncate">{status}</span>
      {recording && <>
        <span className="font-mono text-xs tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-line-strong" aria-hidden>
          <span className="block h-full origin-left bg-accent-ink" style={{ transform: "scaleX(" + level + ")" }} />
        </span>
      </>}
      <CloseButton label="Cancel dictation" onClick={() => cancel()} />
    </div>}
    <div className="flex shrink-0 items-center">
      <button type="button" aria-label={label} title={selection.choice ? label + " · " + selection.choice.name + " via " + selection.choice.destination : label} hidden={!!status && !recording && !pressed.current}
        className={"size-8 touch-none select-none place-items-center rounded-lg transition-colors " +
          (recording ? "grid bg-accent text-on-accent hover:bg-accent-fill-hover" :
          status && !pressed.current ? "hidden" : "grid text-ink-2 hover:bg-raised-2 hover:text-ink")}
        onPointerDown={e => {
          if (!hold || status || e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pressed.current = true;
          start();
        }}
        onPointerUp={release} onLostPointerCapture={release}
        onPointerCancel={() => { if (pressed.current) { pressed.current = false; cancel(); } }}
        onContextMenu={e => { if (hold) e.preventDefault(); }}
        onKeyDown={e => {
          if (!hold || ![" ", "Enter"].includes(e.key)) return;
          e.preventDefault();
          if (!status && !e.repeat) { pressed.current = true; start(); }
        }}
        onKeyUp={e => { if (hold && [" ", "Enter"].includes(e.key)) { e.preventDefault(); release(); } }}
        onBlur={e => { if (!e.currentTarget.matches(":active")) release(); }}
        onClick={e => {
          if (hold && e.detail !== 0) return;
          if (recording) finish();
          else if (!status) start();
        }}>
        {recording ? <Icons.CheckIcon size={18} /> : <Icons.MicIcon size={18} />}
      </button>
      {!status && <PopoverButton label="Dictation settings" width={304} className="flex h-8 w-6 items-center justify-center rounded-lg text-muted hover:bg-raised-2 hover:text-ink" card={<Options prepare={voice.prepare} selection={selection} />}>
        <Icons.DownIcon size={14} />
      </PopoverButton>}
    </div>
  </>;
}
