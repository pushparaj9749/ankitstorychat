/**
 * v2.10.3 — scene presence: who is actually in the scene.
 *
 * Owner bug report: characters close to the reader kept barging into scenes.
 * The reply guard catches characters speaking without an established presence
 * or a visible arrival, while allowing a natural, narrated entrance. The memory
 * pipeline does not mark a character present just because their name is mentioned.
 */
import { norm } from './utils';


const DIALOGUE_SPEAKER_RE = /^\s*\**\s*([A-Z][A-Za-z.'\- ]{0,30}?)\s*(?:\([^)]{0,40}\))?\s*:/;

function firstNameKey(name: string): string {
  return norm(name).split(' ')[0] ?? '';
}

/** Cast members who have a `Name:` dialogue line in `text` (plus `speaker`). */
export function castSpeakersIn(text: string, speaker: string | null, castNames: string[]): string[] {
  const byKey = new Map<string, string>();
  for (const n of castNames) {
    byKey.set(norm(n), n);
    const f = firstNameKey(n);
    if (f.length >= 3 && !byKey.has(f)) byKey.set(f, n);
  }
  const out = new Set<string>();
  const consider = (raw: string | null | undefined) => {
    if (!raw) return;
    const k = norm(raw);
    const hit = byKey.get(k) ?? byKey.get(k.split(' ')[0] ?? '');
    if (hit) out.add(hit);
  };
  consider(speaker);
  for (const line of (text ?? '').split('\n')) {
    const m = line.match(DIALOGUE_SPEAKER_RE);
    if (m) consider(m[1]);
  }
  return [...out];
}

export interface PresenceCheckInput {
  text: string;
  speaker: string | null;
  castNames: string[];
  /** Names of the characters the world state says are in the scene. */
  presentNames: string[];
  /** What the reader just wrote (naming someone = calling them in). */
  readerText?: string;
  /** Characters who spoke in the recent conversation (evidently around). */
  recentSpeakers?: string[];
}

/**
 * A named, affirmative arrival in narration before the speaker's first line
 * establishes how they joined the scene. Mentions in dialogue, hypothetical
 * arrivals and arrivals after the dialogue do not establish presence.
 */
function hasNarratedArrivalBeforeSpeech(text: string, speaker: string | null, name: string): boolean {
  const arrival = /\b(aaya|aayi|aaye|aa gaya|aa gayi|aa gaye|aa pahuncha|aa pahunchi|pahuncha|pahunchi|andar aa gaya|andar aa gayi|walks? in|walked in|enters?|entered|arrives?|arrived|shows? up|showed up)\b/i;
  const uncertain = /\b(nahi|nahin|nhi|not|never|didn['’]t|doesn['’]t|agar|shayad|maybe|if|would|kal|tomorrow|yaad|remember|flashback)\b/i;
  let arrived = false;
  for (const raw of (text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\*[^*]+\*$/.test(line)) {
      if (mentions(line, name) && arrival.test(line) && !uncertain.test(line)) arrived = true;
      continue;
    }
    const match = line.match(DIALOGUE_SPEAKER_RE);
    if ((match && mentions(match[1], name)) || (!match && speaker && mentions(speaker, name))) return arrived;
  }
  return false;
}

/**
 * Flag a character who speaks without being present, called, recently
 * present, or visibly brought into this scene before their dialogue.
 */
export function findUninvitedSpeakers(input: PresenceCheckInput): string[] {
  if (!input.presentNames.length) return [];
  const present = new Set(input.presentNames.map(norm));
  const presentFirst = new Set(input.presentNames.map(firstNameKey));
  const recent = new Set((input.recentSpeakers ?? []).map(norm));
  const recentFirst = new Set((input.recentSpeakers ?? []).map(firstNameKey));
  const reader = ` ${norm((input.readerText ?? '').replace(/[^\p{L}\p{N}]+/gu, ' '))} `;
  return castSpeakersIn(input.text, input.speaker, input.castNames).filter((name) => {
    const k = norm(name);
    const f = firstNameKey(name);
    if (present.has(k) || presentFirst.has(f)) return false;
    if (recent.has(k) || recentFirst.has(f)) return false;
    if (reader.includes(` ${k} `) || (f.length >= 3 && reader.includes(` ${f} `))) return false;
    if (hasNarratedArrivalBeforeSpeech(input.text, input.speaker, name)) return false;
    return true;
  });
}

const ARRIVAL_RE = /\b(aaya|aayi|aaye|aa gaya|aa gayi|aa gaye|aa pahunch\w*|pahuncha|pahunchi|pahunche|andar aa\w*|walks? in|walked in|enters?|entered|arrives?|arrived|shows? up|showed up|darwaze par|darwaza khol\w*)\b/i;
const DEPARTURE_RE = /\b(chala gaya|chali gayi|chale gaye|nikal gaya|nikal gayi|nikal gaye|chala jaata|left|leaves|went away|walks? out|walked out|bahar chala|bahar chali|ghar chala|ghar chali)\b/i;
const REMOTE_DIALOGUE_RE = /\([^)]*\b(phone|call|video|speakerphone|telephone|mobile)\b[^)]*\)\s*:/i;

/** Explicitly labelled remote speech is not evidence of physical arrival. */
function spokeOnlyRemotely(text: string, name: string): boolean {
  const lines = (text ?? '').split('\n').filter((line) => {
    const match = line.match(DIALOGUE_SPEAKER_RE);
    return !!match && mentions(match[1], name);
  });
  return lines.length > 0 && lines.every((line) => REMOTE_DIALOGUE_RE.test(line));
}

function sentencesOf(text: string): string[] {
  return (text || '').split(/(?<=[.!?\u0964])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
}

function mentions(sentence: string, name: string): boolean {
  const s = ` ${norm(sentence.replace(/[^\p{L}\p{N}]+/gu, ' '))} `;
  const full = norm(name);
  const first = full.split(' ')[0] ?? '';
  return s.includes(` ${full} `) || (first.length >= 3 && s.includes(` ${first} `));
}

/**
 * Evidence-based presence after one exchange, starting from who was present.
 * A character becomes present by local speech or an arrival phrase in the
 * same sentence as their name; leaves on a departure phrase. A labelled
 * phone/video call or a mention alone is not evidence of physical presence.
 * Returns ids, or null when nothing changed.
 */
export function inferPresence(
  cast: { id: string; name: string }[],
  currentPresent: string[],
  assistantText: string,
  speaker: string | null = null,
): string[] | null {
  const present = new Set(currentPresent);
  const speakers = castSpeakersIn(assistantText, speaker, cast.map((c) => c.name));
  for (const c of cast) {
    if (speakers.includes(c.name) && !spokeOnlyRemotely(assistantText, c.name)) present.add(c.id);
  }
  for (const sentence of sentencesOf(assistantText)) {
    for (const c of cast) {
      if (!mentions(sentence, c.name)) continue;
      if (DEPARTURE_RE.test(sentence)) present.delete(c.id);
      else if (ARRIVAL_RE.test(sentence)) present.add(c.id);
    }
  }
  const next = [...present];
  const same = next.length === currentPresent.length && next.every((id) => currentPresent.includes(id));
  return same ? null : next;
}

/** Add newly speaking people to the known cast without treating mentions as arrivals. */
export function extendCastFromDialogue(
  cast: { id: string; name: string }[],
  text: string,
  readerName?: string,
): { id: string; name: string }[] {
  const extended = [...cast];
  const reserved = new Set(['player', 'reader', 'user', 'you', 'tum', 'aap', 'narrator', 'narration', 'action', 'memory', 'location', norm(readerName ?? '')]);
  for (const line of (text ?? '').split('\n')) {
    const match = line.match(DIALOGUE_SPEAKER_RE);
    if (!match) continue;
    const name = match[1].trim();
    const key = norm(name);
    if (!key || reserved.has(key)) continue;
    if (extended.some((c) => norm(c.name) === key || norm(c.id) === key || (key.length >= 3 && norm(c.name).split(' ')[0] === key))) continue;
    extended.push({ id: name, name });
  }
  return extended;
}

/** Map record-keeper ids OR names onto real character ids; drop the reader. */
export function normalizeCharacterRefs(refs: string[], cast: { id: string; name: string }[], readerName?: string): string[] {
  const byKey = new Map<string, string>();
  for (const c of cast) {
    byKey.set(norm(c.id), c.id);
    byKey.set(norm(c.name), c.id);
    const first = norm(c.name).split(' ')[0] ?? '';
    if (first.length >= 3 && !byKey.has(first)) byKey.set(first, c.id);
  }
  const reader = norm(readerName ?? '');
  const out: string[] = [];
  for (const r of refs) {
    const k = norm(r);
    if (!k || k === 'player' || k === 'reader' || k === 'user' || (reader && k === reader)) continue;
    const id = byKey.get(k) ?? byKey.get(k.split(' ')[0] ?? '') ?? r.trim();
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** A single promise party: a character id, or "player". */
export function normalizePromiseParty(ref: string, cast: { id: string; name: string }[], readerName?: string): string {
  const k = norm(ref ?? '');
  const reader = norm(readerName ?? '');
  if (!k || k === 'player' || k === 'reader' || k === 'user' || k === 'you' || (reader && k === reader)) return 'player';
  return normalizeCharacterRefs([ref], cast, readerName)[0] ?? ref.trim();
}
