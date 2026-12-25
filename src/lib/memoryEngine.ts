/**
 * KISSA GOD-LEVEL MEMORY ENGINE — WRITE/READ PIPELINES
 *
 * Implements:
 * - Layer 1 Immediate Context (short-term window)
 * - Layer 3 Episodic Memory
 * - Layer 4 Semantic / Fact Memory
 * - Layer 5 Character Memory
 * - Layer 10 Importance + confidence
 * - Write pipeline: USER INPUT -> MEMORY+WORLD -> AI -> RESPONSE -> EXTRACTION -> VALIDATION -> UPDATE -> PERSISTENCE
 * - Read pipeline: builds compact context package with relevance selection
 * - Recall: relevance-based, character/location/thread aware
 * - Contradiction protection delegates to worldState
 */

import type { MemoryEntry } from '../types';
import { hashText, sanitize, looksTooPrivate, MEMORY_MAX_CHARS, episodeLine } from './memoryCore';
import { insertMemory, kvGet, kvSet, reinforceMemories, restoreMemory } from './db';
import { nowIso, uid } from './utils';
import { extendCastFromDialogue, inferPresence, normalizeCharacterRefs, normalizePromiseParty } from './scenePresence';
import {
  getWorldState,
  ensureWorldState,
  applyWorldStateUpdate,
  setWorldState,
  type WorldState,
  type Confidence,
  type StateUpdate,
} from './worldState';
import type { StoryBundle, Playthrough, ChatMessage } from '../types';
import { selectRelevant, buildQuery, overlapScore } from './memoryCore';
import { clampStoryTimePatch, readerAskedForTimeSkip } from './storyClock';

// ------------------------------------------------------------------
// Confidence helpers
// ------------------------------------------------------------------

export function inferConfidence(text: string, evidence: string | null): Confidence {
  if (!text) return 'low';
  const t = text.toLowerCase();
  // L9: Generic confidence — no hardcoded character names
  // High: explicit statements with evidence and action verbs
  if (evidence && evidence.length > 20 && /\b(hai|gaya|gayi|tha|thi|hua|hui|kiya|kaha)\b/i.test(text)) return 'high';
  if (evidence && evidence.length > 10) return 'high';
  // Low: hedging language
  if (/\b(lagta hai|shayad|maybe|perhaps|lagta|hosakta)\b/i.test(t)) return 'low';
  if (t.length < 10) return 'low';
  return 'medium';
}

// ------------------------------------------------------------------
// Importance detection (deterministic signals)
// ------------------------------------------------------------------

export type ImportanceLevel = 1 | 2 | 3 | 4; // 1 trivial, 4 critical

export function deterministicImportance(text: string, meta: { isPromise?: boolean; isLocationChange?: boolean; isDiscovery?: boolean; isRelationshipShift?: boolean; isConflict?: boolean; hasNamedObject?: boolean; hasRecurringToken?: boolean }): ImportanceLevel {
  let score = 1;
  if (meta.isPromise) score = Math.max(score, 4);
  if (meta.isLocationChange) score = Math.max(score, 3);
  if (meta.isRelationshipShift) score = Math.max(score, 3);
  if (meta.isConflict) score = Math.max(score, 3);
  if (meta.isDiscovery) score = Math.max(score, 3);
  if (meta.hasNamedObject) score = Math.max(score, 3);
  if (meta.hasRecurringToken) score = Math.max(score, 2);
  // Heuristics from text
  const lower = text.toLowerCase();
  if (/\b(waada|promise|vow|kasam)\b/.test(lower)) score = Math.max(score, 4);
  if (/\b(photograph|tasveer|photo|scarf|ring|key|diary|letter)\b/.test(lower)) score = Math.max(score, 3);
  if (/\b(maafi|apolog|dhokha|betray|secret|raaz)\b/.test(lower)) score = Math.max(score, 3);
  if (/\b(pyaar|love|nafrat|hate)\b/.test(lower)) score = Math.max(score, 3);
  // Short trivial text caps to 2, but important signals are exempt
  if (text.length < 20 && score < 3) score = Math.min(score, 2);
  return score as ImportanceLevel;
}

/**
 * Simple trivial filter: short greetings, chit-chat, emoji-only.
 * L3 FIX: Do NOT reject short facts that name a character/location/object
 * or carry an importance signal (promise/discovery/conflict/relationship).
 */
export function isTrivial(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length < 4) return true;
  // Pure emoji / single-word greetings
  if (/^(hi|hello|hey|namaste|hmm|ok|okay|haan|nahi|acha|arre|kya|kyu|hello ji)$/i.test(t)) return true;
  if (/^(lol|haha|😂|❤️|😊|👍)$/.test(t)) return true;
  // Short questions without substance
  if (t.length < 15 && t.endsWith('?')) return true;
  return false;
}

/**
 * L3: Check if a short fact carries enough signal to be stored.
 * Named entities (character/location/object names) and importance keywords
 * (promise/discovery/conflict/relationship) are exempt from length filters.
 */
export function hasSignal(fact: string, bundle?: StoryBundle): boolean {
  const lower = fact.toLowerCase();
  // Importance keyword signals
  if (/\b(waada|promise|kasam|vow|raaz|secret|dhokha|betray|mila|mili|found|discovered|pyaar|love|nafrat|hate|maafi|apology|photograph|tasveer|scarf|ring|key|diary|letter)\b/i.test(lower)) return true;
  // Named character/location/object from bundle
  if (bundle) {
    for (const ch of bundle.characters.characters) {
      if (lower.includes(ch.name.toLowerCase())) return true;
    }
    for (const loc of bundle.world.locations) {
      if (lower.includes(loc.name.toLowerCase())) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------
// Extraction: structured output from AI response
// ------------------------------------------------------------------

export interface RawExtraction {
  location?: string;
  activity?: string;
  scene?: string;
  presentCharacters?: string[];
  characterActions?: Record<string, string>;
  characterMoods?: Record<string, string>;
  playerAction?: string;
  storyTime?: { clockTime?: string; timeOfDay?: string; dayDelta?: number };
  relationships?: Record<string, number>; // legacy delta
  relationshipDetails?: Record<string, { trust?: number; affection?: number; tension?: number; summary?: string }>;
  importantObjects?: { name: string; holder?: string; location?: string; significance?: string }[];
  activeEvents?: string[];
  completedEvents?: string[];
  threads?: { title: string; status?: string; involvedCharacters?: string[]; relatedLocation?: string; importance?: number }[];
  threadsResolved?: string[];
  facts?: string[]; // semantic facts
  episodicFacts?: string[]; // alternative
  /** v2.10.3 promise ledger */
  promises?: { by: string; to: string; what: string }[];
  promisesKept?: string[];
  promisesBroken?: string[];
  /** v2.11.0 character hearts */
  hearts?: Record<string, { feeling?: string; wants?: string; moment?: string }>;
  /** v2.13.0 direct cause and current effect; no guessed future plot. */
  logic?: { cause?: string; event: string; consequence?: string };
  importance?: number;
  confidence?: Confidence;
}

export function validateExtraction(raw: unknown): RawExtraction | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  // Sanitize each field, drop malformed
  const out: RawExtraction = {};

  if (typeof o.location === 'string' && o.location.trim().length && o.location.trim().length < 120) {
    out.location = sanitize(o.location.trim(), 120);
  }
  if (typeof o.activity === 'string' && o.activity.trim().length < 200) {
    out.activity = sanitize(o.activity.trim(), 200);
  }
  if (typeof o.scene === 'string' && o.scene.trim().length < 120) {
    out.scene = sanitize(o.scene.trim(), 120);
  }
  if (Array.isArray(o.presentCharacters)) {
    const arr = o.presentCharacters.filter((x): x is string => typeof x === 'string' && x.trim().length > 0 && x.trim().length < 40).map((s) => s.trim());
    if (arr.length) out.presentCharacters = arr;
  }
  if (o.characterActions && typeof o.characterActions === 'object' && !Array.isArray(o.characterActions)) {
    out.characterActions = {};
    for (const [k, v] of Object.entries(o.characterActions as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length < 200) out.characterActions[k] = sanitize(v, 200);
    }
    if (!Object.keys(out.characterActions).length) delete out.characterActions;
  }
  if (o.characterMoods && typeof o.characterMoods === 'object' && !Array.isArray(o.characterMoods)) {
    out.characterMoods = {};
    for (const [k, v] of Object.entries(o.characterMoods as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length < 100) out.characterMoods[k] = sanitize(v, 100);
    }
    if (!Object.keys(out.characterMoods).length) delete out.characterMoods;
  }
  if (typeof o.playerAction === 'string' && o.playerAction.trim().length < 200) {
    out.playerAction = sanitize(o.playerAction.trim(), 200);
  }
  if (o.storyTime && typeof o.storyTime === 'object' && !Array.isArray(o.storyTime)) {
    const st = o.storyTime as Record<string, unknown>;
    const patch: NonNullable<RawExtraction['storyTime']> = {};
    if (typeof st.clockTime === 'string' && st.clockTime.trim().length < 20) patch.clockTime = st.clockTime.trim();
    if (typeof st.timeOfDay === 'string' && ['dawn','morning','afternoon','evening','night','late-night'].includes(st.timeOfDay.trim().toLowerCase())) {
      patch.timeOfDay = st.timeOfDay.trim().toLowerCase();
    }
    if (typeof st.dayDelta === 'number' && Number.isFinite(st.dayDelta) && Math.abs(st.dayDelta) <= 10) {
      patch.dayDelta = Math.trunc(st.dayDelta);
    }
    if (Object.keys(patch).length) out.storyTime = patch;
  }
  if (o.relationships && typeof o.relationships === 'object' && !Array.isArray(o.relationships)) {
    out.relationships = {};
    for (const [k, v] of Object.entries(o.relationships as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100) out.relationships[k] = v;
    }
    if (!Object.keys(out.relationships).length) delete out.relationships;
  }
  if (o.importantObjects && Array.isArray(o.importantObjects)) {
    const arr: NonNullable<RawExtraction['importantObjects']> = [];
    for (const rawObj of o.importantObjects.slice(0, 6)) {
      if (!rawObj || typeof rawObj !== 'object') continue;
      const ro = rawObj as Record<string, unknown>;
      if (typeof ro.name === 'string' && ro.name.trim().length && ro.name.trim().length < 80) {
        const entry: { name: string; holder?: string; location?: string; significance?: string } = { name: sanitize(ro.name.trim(), 80) };
        if (typeof ro.holder === 'string' && ro.holder.length < 40) entry.holder = sanitize(ro.holder, 40);
        if (typeof ro.location === 'string' && ro.location.length < 80) entry.location = sanitize(ro.location, 80);
        if (typeof ro.significance === 'string' && ro.significance.length < 120) entry.significance = sanitize(ro.significance, 120);
        arr.push(entry);
      }
    }
    if (arr.length) out.importantObjects = arr;
  }
  if (o.activeEvents && Array.isArray(o.activeEvents)) {
    const arr = o.activeEvents.filter((x): x is string => typeof x === 'string' && x.trim().length > 2 && x.trim().length < 100).map((s) => sanitize(s.trim(), 100));
    if (arr.length) out.activeEvents = arr.slice(0, 5);
  }
  if (o.completedEvents && Array.isArray(o.completedEvents)) {
    const arr = o.completedEvents.filter((x): x is string => typeof x === 'string' && x.trim().length > 2 && x.trim().length < 100).map((s) => sanitize(s.trim(), 100));
    if (arr.length) out.completedEvents = arr.slice(0, 5);
  }
  if (o.threads && Array.isArray(o.threads)) {
    const arr: NonNullable<RawExtraction['threads']> = [];
    for (const rawTh of o.threads.slice(0, 6)) {
      if (!rawTh || typeof rawTh !== 'object') continue;
      const rt = rawTh as Record<string, unknown>;
      if (typeof rt.title === 'string' && rt.title.trim().length && rt.title.trim().length < 120) {
        const th: NonNullable<RawExtraction['threads']>[number] = { title: sanitize(rt.title.trim(), 120) };
        if (typeof rt.status === 'string' && ['active','unresolved','resolved'].includes(rt.status)) th.status = rt.status;
        if (Array.isArray(rt.involvedCharacters)) {
          const chars = rt.involvedCharacters.filter((x): x is string => typeof x === 'string' && x.trim().length < 40).map((s) => s.trim()).slice(0, 5);
          if (chars.length) th.involvedCharacters = chars;
        }
        if (typeof rt.relatedLocation === 'string' && rt.relatedLocation.trim().length < 80) th.relatedLocation = sanitize(rt.relatedLocation.trim(), 80);
        if (typeof rt.importance === 'number' && Number.isFinite(rt.importance)) th.importance = Math.max(1, Math.min(4, Math.trunc(rt.importance)));
        arr.push(th);
      }
    }
    if (arr.length) out.threads = arr;
  }
  if (o.threadsResolved && Array.isArray(o.threadsResolved)) {
    const arr = o.threadsResolved.filter((x): x is string => typeof x === 'string' && x.trim().length > 2).map((s) => sanitize(s.trim(), 120));
    if (arr.length) out.threadsResolved = arr.slice(0, 5);
  }
  if (o.facts && Array.isArray(o.facts)) {
    const arr = o.facts.filter((x): x is string => typeof x === 'string' && x.trim().length > 4 && x.trim().length < MEMORY_MAX_CHARS).map((s) => sanitize(s.trim(), MEMORY_MAX_CHARS));
    if (arr.length) out.facts = arr.slice(0, 8);
  }
  if (o.episodicFacts && Array.isArray(o.episodicFacts)) {
    const arr = o.episodicFacts.filter((x): x is string => typeof x === 'string' && x.trim().length > 4).map((s) => sanitize(s.trim(), MEMORY_MAX_CHARS));
    if (arr.length) {
      out.facts = [...(out.facts ?? []), ...arr].slice(0, 8);
    }
  }
  if (Array.isArray(o.promises)) {
    const arr: NonNullable<RawExtraction['promises']> = [];
    for (const rp of o.promises.slice(0, 4)) {
      if (!rp || typeof rp !== 'object') continue;
      const r = rp as Record<string, unknown>;
      const what = typeof r.what === 'string' ? r.what : typeof r.text === 'string' ? r.text : '';
      if (what.trim().length < 4 || what.trim().length > 200) continue;
      arr.push({
        by: typeof r.by === 'string' ? sanitize(r.by.trim(), 40) : 'unknown',
        to: typeof r.to === 'string' ? sanitize(r.to.trim(), 40) : 'player',
        what: sanitize(what.trim(), 160),
      });
    }
    if (arr.length) out.promises = arr;
  }
  for (const key of ['promisesKept', 'promisesBroken'] as const) {
    const v = o[key];
    if (Array.isArray(v)) {
      const arr = v.filter((x): x is string => typeof x === 'string' && x.trim().length >= 4).map((x) => sanitize(x.trim(), 160)).slice(0, 4);
      if (arr.length) out[key] = arr;
    }
  }
  if (o.hearts && typeof o.hearts === 'object' && !Array.isArray(o.hearts)) {
    const hearts: NonNullable<RawExtraction['hearts']> = {};
    for (const [k, v] of Object.entries(o.hearts as Record<string, unknown>).slice(0, 6)) {
      if (!k.trim() || !v || typeof v !== 'object') continue;
      const r = v as Record<string, unknown>;
      const pick = (x: unknown, max: number) => (typeof x === 'string' && x.trim().length >= 3 && !looksTooPrivate(x) ? sanitize(x.trim(), max) : undefined);
      const h = { feeling: pick(r.feeling, 140), wants: pick(r.wants, 140), moment: pick(r.moment, 160) };
      if (h.feeling || h.wants || h.moment) hearts[sanitize(k.trim(), 40)] = h;
    }
    if (Object.keys(hearts).length) out.hearts = hearts;
  }
  if (o.logic && typeof o.logic === 'object' && !Array.isArray(o.logic)) {
    const rawLogic = o.logic as Record<string, unknown>;
    const event = typeof rawLogic.event === 'string' ? rawLogic.event.trim() : '';
    const cause = typeof rawLogic.cause === 'string' ? rawLogic.cause.trim() : '';
    const consequence = typeof rawLogic.consequence === 'string' ? rawLogic.consequence.trim() : '';
    if (event.length >= 6 && event.length <= 240 && !looksTooPrivate(`${cause} ${event} ${consequence}`)) {
      out.logic = {
        event: sanitize(event, 180),
        ...(cause.length >= 4 ? { cause: sanitize(cause, 160) } : {}),
        ...(consequence.length >= 4 ? { consequence: sanitize(consequence, 180) } : {}),
      };
    }
  }
  // Some providers emit one string instead of the documented `memory` array.
  // Accept both forms here so a slightly malformed response still contributes
  // durable facts; engine.ts remains responsible for hiding the block.
  if (typeof o.memory === 'string') {
    const arr = o.memory.split(/[.!?\u0964]+/).map((s) => sanitize(s, MEMORY_MAX_CHARS)).filter((s) => s.length > 4);
    out.facts = [...(out.facts ?? []), ...arr].slice(0, 8);
  } else if (Array.isArray(o.memory)) {
    const arr = o.memory.filter((x): x is string => typeof x === 'string' && x.trim().length > 4).map((s) => sanitize(s.trim(), MEMORY_MAX_CHARS));
    out.facts = [...(out.facts ?? []), ...arr].slice(0, 8);
  }
  // Filter out private data
  if (out.facts) {
    out.facts = out.facts.filter((f) => !looksTooPrivate(f));
    if (!out.facts.length) delete out.facts;
  }
  if (typeof o.confidence === 'string' && ['high','medium','low'].includes(o.confidence)) {
    out.confidence = o.confidence as Confidence;
  } else {
    out.confidence = 'medium';
  }

  // If nothing meaningful, return null to skip update
  const hasSomething = !!(out.location || out.activity || out.presentCharacters || out.playerAction || out.facts || out.threads || out.importantObjects || out.relationships || out.activeEvents || out.completedEvents || out.promises || out.promisesKept || out.promisesBroken || out.hearts || out.logic);
  if (!hasSomething) return null;
  return out;
}

// Extract deterministic signals from user+assistant text when AI didn't emit structured block
export function heuristicExtraction(userText: string, assistantText: string, bundle: StoryBundle, currentWorld: WorldState, readerName?: string): RawExtraction | null {
  const combined = `${userText} ${assistantText}`.toLowerCase();
  const out: RawExtraction = { confidence: 'low' };
  let has = false;

  // Location heuristics: look for known location names mentioned
  for (const loc of bundle.world.locations) {
    const name = loc.name.toLowerCase();
    if (combined.includes(name) || combined.includes(name.split(' ')[0].toLowerCase())) {
      // Check for movement verbs near location
      if (/\b(gaya|gayi|ja raha|ja rahi|enter|entered|walked|pahucha|aaya|aayi|chala|chali)\b/.test(combined)) {
        out.location = loc.name;
        has = true;
        break;
      }
    }
  }

  // Character arrival/departure — v2.10.3: EVIDENCE ONLY. A character joins
  // the scene by speaking in the reply or by an arrival phrase next to their
  // name, and leaves on a departure phrase. Merely being MENTIONED ("Ajay
  // bhaiya ko pata chala to…") no longer drags them into the scene — that
  // was what made close characters barge into every scene.
  const knownCast: { id: string; name: string }[] = [...bundle.characters.characters];
  for (const c of Object.values(currentWorld.characterStates ?? {})) {
    if (!knownCast.some((known) => known.id === c.id)) knownCast.push({ id: c.id, name: c.name });
  }
  const inferred = inferPresence(extendCastFromDialogue(knownCast, assistantText, readerName), currentWorld.presentCharacters ?? [], assistantText);
  const present: string[] = inferred ?? [...(currentWorld.presentCharacters ?? [])];
  if (inferred) {
    out.presentCharacters = inferred;
    has = true;
  }

  // Object discovery: look for important objects
  for (const obj of bundle.world.importantObjects) {
    const name = obj.name.toLowerCase();
    if (combined.includes(name)) {
      out.importantObjects = out.importantObjects ?? [];
      out.importantObjects.push({ name: obj.name, location: currentWorld.currentLocation ?? undefined });
      has = true;
    }
  }

  // Threads: if photograph etc. mentioned
  if (/\b(photograph|tasveer|photo|picture)\b/.test(combined)) {
    out.threads = [{ title: 'Unknown photograph', status: 'unresolved', involvedCharacters: present.slice(0, 2), relatedLocation: currentWorld.currentLocation ?? undefined, importance: 3 }];
    has = true;
  }

  // L4: Derive deterministic facts from detected signals
  const derivedFacts: string[] = [];

  // Location change → fact
  if (out.location && out.location !== currentWorld.currentLocation) {
    const verb = /\b(pahucha|pahunchi|entered|walked|aaya|aayi)\b/.test(combined) ? 'pahucha' : 'gaya';
    const subject = present.length ? (bundle.characters.characters.find(c => c.id === present[0])?.name ?? 'Player') : 'Player';
    derivedFacts.push(`${subject} ${verb} ${out.location}`);
  }

  // Named object mention → fact
  if (out.importantObjects?.length) {
    for (const obj of out.importantObjects.slice(0, 2)) {
      derivedFacts.push(`${obj.name} ka zikr hua`);
    }
  }

  // Promise/conflict keywords in user text → fact
  if (/\b(waada|promise|kasam)\b/.test(userText.toLowerCase())) {
    derivedFacts.push(`User ne koi waada kiya`);
  }
  if (/\b(ladai|jhadga|conflict|argument|gussa)\b/.test(combined)) {
    derivedFacts.push(`Ladai ya conflict hua`);
  }

  // Cap at 3 facts
  if (derivedFacts.length) {
    out.facts = derivedFacts.slice(0, 3);
    has = true;
  }

  return has ? out : null;
}

// Convert RawExtraction to StateUpdate
export function toStateUpdate(
  extraction: RawExtraction,
  currentWorld: WorldState,
  evidence: string | null,
  /** v2.12: true when the reader slept / asked for a later time / tapped "Naya mod". */
  allowTimeSkip = false,
): StateUpdate {
  const confidence = extraction.confidence ?? 'medium';
  const update: StateUpdate = { confidence, evidence: evidence ?? undefined };

  if (extraction.location) update.currentLocation = extraction.location;
  if (extraction.activity) update.currentActivity = extraction.activity;
  // Free-form stories: no authored scene is tracked (extraction.scene is ignored).
  if (extraction.presentCharacters) update.presentCharacters = extraction.presentCharacters;
  if (extraction.characterActions || extraction.characterMoods) {
    update.characterStatesPatch = {};
    const allIds = new Set<string>([...Object.keys(extraction.characterActions ?? {}), ...Object.keys(extraction.characterMoods ?? {})]);
    for (const id of allIds) {
      update.characterStatesPatch[id] = {
        activity: extraction.characterActions?.[id] ?? undefined,
        mood: extraction.characterMoods?.[id] ?? undefined,
      };
    }
  }
  if (extraction.playerAction) update.playerStatePatch = { action: extraction.playerAction };
  if (extraction.relationships) {
    update.relationshipPatch = {};
    for (const [k, v] of Object.entries(extraction.relationships)) {
      update.relationshipPatch[k] = { deltaTrust: v, confidence };
    }
  }
  if (extraction.relationshipDetails) {
    update.relationshipPatch = update.relationshipPatch ?? {};
    for (const [k, v] of Object.entries(extraction.relationshipDetails)) {
      update.relationshipPatch[k] = { ...(update.relationshipPatch[k] ?? {}), ...v, confidence };
    }
  }
  if (extraction.importantObjects) {
    update.importantObjectsPatch = {};
    for (const obj of extraction.importantObjects) {
      const id = obj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      update.importantObjectsPatch[id] = { id, name: obj.name, holder: obj.holder ?? null, location: obj.location ?? null, significance: obj.significance ?? null };
    }
  }
  if (extraction.activeEvents) update.activeEventsAdd = extraction.activeEvents.map((title) => ({ title }));
  if (extraction.completedEvents) update.completedEventsAdd = extraction.completedEvents.map((title) => ({ title }));
  if (extraction.threads) {
    update.threadsAdd = extraction.threads.map((t) => ({
      title: t.title,
      status: (t.status as any) ?? 'unresolved',
      involvedCharacters: t.involvedCharacters,
      relatedLocation: t.relatedLocation,
      importance: t.importance,
    }));
  }
  if (extraction.threadsResolved) update.threadsResolve = extraction.threadsResolved;
  if (extraction.promises?.length) {
    update.promisesAdd = extraction.promises.map((p) => ({ by: p.by, to: p.to, text: p.what }));
  }
  if (extraction.promisesKept?.length || extraction.promisesBroken?.length) {
    update.promisesUpdate = [
      ...(extraction.promisesKept ?? []).map((text) => ({ text, status: 'kept' as const })),
      ...(extraction.promisesBroken ?? []).map((text) => ({ text, status: 'broken' as const })),
    ];
  }
  if (extraction.hearts && Object.keys(extraction.hearts).length) update.heartsPatch = extraction.hearts;
  if (extraction.logic) update.logicBeat = extraction.logic;
  // v2.12 story clock: without a reader-chosen skip, time moves at most one
  // step (evening → night → late-night) and never into the next morning/day.
  extraction = { ...extraction, storyTime: clampStoryTimePatch(currentWorld.storyTime, extraction.storyTime, allowTimeSkip) };
  if (extraction.storyTime) {
    const patch: Record<string, unknown> = {};
    if (extraction.storyTime.clockTime) patch.clockTime = extraction.storyTime.clockTime;
    if (extraction.storyTime.timeOfDay) patch.timeOfDay = extraction.storyTime.timeOfDay;
    if (extraction.storyTime.dayDelta !== undefined) {
      const currentDay = currentWorld.storyTime.day;
      patch.day = currentDay + extraction.storyTime.dayDelta;
    }
    if (Object.keys(patch).length) update.storyTimePatch = patch as any;
    // Also bump elapsed if time progressed
    if (extraction.storyTime.clockTime && currentWorld.storyTime.clockTime) {
      // Simple: add 15 min per turn if clock moved forward? We'll add 5 min deterministically
      update.storyTimePatch = { ...(update.storyTimePatch ?? {}), elapsedMinutes: currentWorld.storyTime.elapsedMinutes + 5 };
    } else if (extraction.storyTime.clockTime) {
      update.storyTimePatch = { ...(update.storyTimePatch ?? {}), elapsedMinutes: currentWorld.storyTime.elapsedMinutes + 5 };
    }
  } else {
    // Default time progression: +2-5 min per turn deterministically
    const jitter = 3; // fixed to avoid randomness for tests
    update.storyTimePatch = { elapsedMinutes: currentWorld.storyTime.elapsedMinutes + jitter };
    // Auto advance timeOfDay after long elapsed? Keep simple: if elapsed > 240 (4h) advance day?
  }

  return update;
}

// ------------------------------------------------------------------
// Write pipeline
// ------------------------------------------------------------------

export interface WritePipelineInput {
  playthrough: Playthrough;
  bundle: StoryBundle;
  userText: string;
  /** v2.12: the reader chose to let time pass (sleep, "subah", skip, "Naya mod"). Default: detected from userText. */
  allowTimeSkip?: boolean;
  assistantText: string;
  parsedExtractionRaw?: unknown; // from kissa-state block
  worldState?: WorldState | null;
  /** Chat writes a user-only episode before the provider call; upgrade it in place. */
  skipEpisode?: boolean;
  /** The reader's display name (never treated as a cast member). */
  playerName?: string;
}

export interface WritePipelineResult {
  worldState: WorldState;
  storedFacts: number;
  episodeStored: boolean;
  threadsUpdated: number;
}

export async function runMemoryWritePipeline(input: WritePipelineInput): Promise<WritePipelineResult> {
  const { playthrough, bundle, userText, assistantText } = input;
  let ws = input.worldState ?? (await getWorldState(playthrough.id));
  if (!ws) {
    ws = await ensureWorldState(playthrough, bundle);
  }

  // Step 1: try structured extraction from AI block
  let rawExtraction: RawExtraction | null = null;
  if (input.parsedExtractionRaw) {
    rawExtraction = validateExtraction(input.parsedExtractionRaw);
  }
  // Step 2: always run the cheap deterministic extractor as a safety net.
  // Providers often return a valid state block but omit one important field;
  // filling only missing fields avoids letting a noisy heuristic overwrite a
  // deliberate model decision.
  const heuristic = heuristicExtraction(userText, assistantText, bundle, ws, input.playerName);
  if (!rawExtraction) {
    rawExtraction = heuristic;
  } else if (heuristic) {
    const facts = [...(rawExtraction.facts ?? []), ...(heuristic.facts ?? [])];
    rawExtraction = {
      ...heuristic,
      ...rawExtraction,
      location: rawExtraction.location ?? heuristic.location,
      activity: rawExtraction.activity ?? heuristic.activity,
      presentCharacters: rawExtraction.presentCharacters ?? heuristic.presentCharacters,
      importantObjects: rawExtraction.importantObjects ?? heuristic.importantObjects,
      threads: rawExtraction.threads ?? heuristic.threads,
      facts: Array.from(new Set(facts)).slice(0, 8),
    };
  }

  let worldStateUpdated = ws;
  let threadsUpdated = 0;

  if (rawExtraction) {
    // v2.10.3: the record-keeper may name characters instead of ids; map both
    // onto real ids (and drop the reader) so the scene roster stays correct.
    // Whoever SPOKE in the reply is in the scene, whatever the list says.
    const existingCast: { id: string; name: string }[] = [...bundle.characters.characters];
    for (const c of Object.values(ws.characterStates ?? {})) {
      if (!existingCast.some((known) => known.id === c.id)) existingCast.push({ id: c.id, name: c.name });
    }
    const cast = extendCastFromDialogue(existingCast, assistantText, input.playerName);
    if (rawExtraction.presentCharacters) {
      const ids = normalizeCharacterRefs(rawExtraction.presentCharacters, cast, input.playerName);
      const spoke = inferPresence(cast, ids, assistantText) ?? ids;
      rawExtraction = { ...rawExtraction, presentCharacters: spoke.length ? spoke : undefined };
    }
    if (rawExtraction.promises) {
      rawExtraction = {
        ...rawExtraction,
        promises: rawExtraction.promises.map((p) => ({
          ...p,
          by: normalizePromiseParty(p.by, cast, input.playerName),
          to: normalizePromiseParty(p.to, cast, input.playerName),
        })),
      };
    }
    const evidence = `${userText} ${assistantText}`.slice(0, 400);
    const allowTimeSkip = input.allowTimeSkip ?? readerAskedForTimeSkip(userText);
    const update = toStateUpdate(rawExtraction, ws, evidence, allowTimeSkip);
    // Validate contradiction before applying
    const next = applyWorldStateUpdate(ws, update);
    if (next !== ws) {
      try {
        await setWorldState(next);
        worldStateUpdated = next;
        threadsUpdated = (next.unresolvedThreads.length - ws.unresolvedThreads.length) + (next.resolvedThreads.length - ws.resolvedThreads.length);
      } catch {
        // Keep last valid state on failure
        worldStateUpdated = ws;
      }
    }
    // Store facts into memories table with importance
    if (rawExtraction.facts && rawExtraction.facts.length) {
      for (const fact of rawExtraction.facts) {
        // L3 FIX: For AI-emitted facts, use hasSignal instead of isTrivial
        // Only drop facts that are both short AND signal-free
        if (fact.length < 8) continue;
        if (looksTooPrivate(fact)) continue;
        const importance = deterministicImportance(fact, {
          isPromise: /\b(waada|promise)\b/i.test(fact),
          isDiscovery: /\b(mila|mili|discovered|found|photograph)\b/i.test(fact),
          hasNamedObject: /\b(photograph|ring|key|diary|letter|scarf)\b/i.test(fact),
        });
        // L3: Only filter short+low-importance facts if they lack signals
        if (importance < 2 && fact.length < 30 && !hasSignal(fact, bundle)) continue;
        const clean = sanitize(fact, MEMORY_MAX_CHARS);
        if (clean.length < 4) continue;
        await insertMemory(
          {
            id: uid('mem'),
            playthroughId: playthrough.id,
            kind: inferMemoryKind(fact, bundle),
            text: clean,
            importance,
            createdAt: nowIso(),
            hash: hashText(clean),
            hits: 0,
            confidence: rawExtraction.confidence ?? 'medium',
            source: 'narrator',
            archived: false,
          },
          hashText(clean),
        ).catch(() => {});
      }
    }
  }

  // Always log episodic trace (never filtered as trivial if has substance).
  // Chat can opt out because it already persisted a user-only fallback before
  // calling the provider and will upgrade that row after this pipeline.
  let episodeStored = false;
  const episodeText = buildEpisodeLine(userText, assistantText);
  if (!input.skipEpisode && episodeText && !looksTooPrivate(episodeText)) {
    try {
      await insertMemory(
        {
          id: uid('mem'),
          playthroughId: playthrough.id,
          kind: 'episode',
          text: episodeText,
          importance: 1,
          createdAt: nowIso(),
          hash: hashText(episodeText),
          hits: 0,
          confidence: 'high',
          source: 'episode',
          archived: false,
        },
        hashText(episodeText),
      );
      episodeStored = true;
    } catch {}
  }

  return { worldState: worldStateUpdated, storedFacts: rawExtraction?.facts?.length ?? 0, episodeStored, threadsUpdated };
}

function inferMemoryKind(fact: string, bundle: StoryBundle): 'story' | 'character' | 'world' {
  const lower = fact.toLowerCase();
  // Character name mention -> character
  for (const ch of bundle.characters.characters) {
    if (lower.includes(ch.name.toLowerCase())) return 'character';
  }
  // Location mention -> world
  for (const loc of bundle.world.locations) {
    if (lower.includes(loc.name.toLowerCase())) return 'world';
  }
  return 'story';
}

// L6: Use the canonical episodeLine from memoryCore (shared format for hash-dedupe)
function buildEpisodeLine(userText: string, assistantText: string): string {
  return episodeLine(userText, assistantText);
}

// ------------------------------------------------------------------
// Read pipeline: builds compact context package
// ------------------------------------------------------------------

export interface MemoryReadResult {
  worldState: WorldState | null;
  memories: MemoryEntry[]; // selected relevant
  summary: string;
  immediateContext: string; // last few turns rendered
  candidates: number;
}

export async function recallWithWorldState(
  playthrough: Playthrough,
  bundle: StoryBundle,
  queryText: string,
  recentHistory: ChatMessage[],
  pool: MemoryEntry[],
  summary: string,
  opts: { charBudget?: number; maxItems?: number } = {},
): Promise<MemoryReadResult> {
  const ws = await getWorldState(playthrough.id);
  const charBudget = opts.charBudget ?? 4600;
  const maxItems = opts.maxItems ?? 34;

  // Build immediate context: last 4 turns
  const immediate = recentHistory.slice(-6).map((m) => `${m.role === 'user' ? 'Player' : m.speaker ?? 'Narrator'}: ${m.text.slice(0, 120)}`).join('\n');

  // Character/location/thread cues become part of the retrieval query, then the
  // canonical selector applies the same pinning, budget, expiry and archived
  // resurrection rules everywhere. The old bespoke scorer could accidentally
  // starve preferences and resurrected facts.
  const location = ws?.currentLocation ?? '';
  const presentNames = ws?.presentCharacters.map((id) => ws.characterStates[id]?.name ?? id) ?? [];
  const threadTitles = ws?.unresolvedThreads.map((t) => t.title) ?? [];
  const augmentedQuery = [queryText, location, ...presentNames, ...threadTitles].filter(Boolean).join(' ');

  // Messages already in the short-term window are verbatim in the prompt. Do
  // not spend long-term budget echoing their episodic copies; older episodes
  // remain eligible and can still be resurrected when a later question matches.
  const recentText = recentHistory.map((m) => m.text).join(' ');
  const recentQuery = buildQuery(recentText);
  const candidates = pool.filter((m) => m.kind !== 'episode' || overlapScore(m.text, recentQuery) < 2);
  const chosen = selectRelevant(candidates, augmentedQuery, {
    charBudget,
    maxItems,
    pinnedByImportance: 8,
  });

  // L7: Reinforce ONLY the memories that actually enter the prompt.
  if (chosen.length) void reinforceMemories(chosen.map((m) => m.id), nowIso()).catch(() => undefined);

  // L5: A strong query can resurrect an archived memory. Keep it live after the
  // turn so the same fact does not require another expensive resurrection.
  for (const m of chosen) {
    if (m.resurrected) void restoreMemory(m.id).catch(() => undefined);
  }

  return { worldState: ws, memories: chosen, summary, immediateContext: immediate, candidates: pool.length };
}

// Re-export helpers for tests
export { sanitize, hashText, looksTooPrivate };
