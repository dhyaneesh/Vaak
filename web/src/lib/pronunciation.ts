/**
 * Indian-student-friendly phonetic pronunciation hints (plain stressed syllables, zero IPA jargon)
 * and sentence / breath-clause splitters for shadowing practice.
 */

export interface PronunciationHint {
  word: string;
  phonetic: string;
}

const PHONETIC_GUIDE: Record<string, string> = {
  logarithmic: "log-uh-RITH-mik",
  discards: "dis-KARDS",
  discard: "dis-KARD",
  collision: "kuh-LIZH-un",
  collisions: "kuh-LIZH-unz",
  chaining: "CHAY-ning",
  probing: "PROH-bing",
  atomicity: "at-uh-MIS-ih-tee",
  consistency: "kun-SIS-ten-see",
  isolation: "eye-suh-LAY-shun",
  durability: "dyoor-uh-BIL-ih-tee",
  idempotency: "eye-DEM-poh-ten-see",
  idempotent: "eye-DEM-poh-tent",
  asynchronous: "ay-SINK-ruh-nus",
  synchronous: "SINK-ruh-nus",
  normalization: "nor-muh-ly-ZAY-shun",
  denormalize: "dee-NOR-muh-lyz",
  denormalization: "dee-nor-muh-ly-ZAY-shun",
  redundancy: "ri-DUN-dun-see",
  deadlock: "DED-lok",
  traversal: "truh-VUR-sul",
  recursion: "ri-KUR-zhun",
  recursive: "ri-KUR-siv",
  amortized: "AM-or-tyzd",
  throughput: "THROO-put",
  latency: "LAY-ten-see",
  concurrency: "kun-KUR-en-see",
  concurrent: "kun-KUR-ent",
  polymorphism: "pol-ee-MOR-fiz-um",
  encapsulation: "en-kap-syoo-LAY-shun",
  abstraction: "ab-STRAK-shun",
  inheritance: "in-HER-ih-tuns",
  schema: "SKEE-muh",
  queue: "KYOO",
  queues: "KYOOZ",
  contiguous: "kun-TIG-yoo-us",
  deterministic: "di-tur-mi-NIS-tik",
  heuristic: "hyoo-RIS-tik",
  pagination: "paj-ih-NAY-shun",
  middleware: "MID-ul-wair",
  serialization: "seer-ee-uh-ly-ZAY-shun",
  authentication: "aw-then-tih-KAY-shun",
  authorization: "aw-thor-ih-ZAY-shun",
  stateless: "STAYT-les",
  caching: "KASH-ing",
  eviction: "ih-VIK-shun",
  invalidation: "in-val-ih-DAY-shun",
  indexing: "IN-dek-sing",
  auxiliary: "awg-ZIL-yuh-ree",
  complexity: "kum-PLEK-sih-tee",
  subarray: "SUB-uh-ray",
  subproblem: "SUB-prob-lum",
  memoization: "mem-oh-eye-ZAY-shun",
  balanced: "BAL-unst",
  hierarchical: "hy-uh-RAR-kih-kul",
  persistence: "per-SIS-tens",
  persists: "per-SISTS",
  integrity: "in-TEG-rih-tee",
  constraints: "kun-STRAYNTS",
  anomalies: "uh-NOM-uh-leez",
  scalability: "skay-luh-BIL-ih-tee",
  sharding: "SHAR-ding",
  replication: "rep-lih-KAY-shun",
  containerization: "kun-tay-ner-eye-ZAY-shun",
  orchestration: "or-kes-TRAY-shun",
  bottleneck: "BOT-ul-nek",
  algorithm: "AL-guh-rith-um",
  algorithms: "AL-guh-rith-umz",
  pointer: "POYN-ter",
  pointers: "POYN-terz",
  sentinel: "SEN-tih-nul",
  monotonic: "mon-uh-TON-ik",
  exponential: "ek-spuh-NEN-shul",
};

/**
 * Extracts up to 4 unique technical words from the reframe that have phonetic pronunciation guides.
 */
export function extractPronunciationHints(text: string): PronunciationHint[] {
  const words = text.match(/[A-Za-z]+/g) ?? [];
  const seen = new Set<string>();
  const hints: PronunciationHint[] = [];

  for (const raw of words) {
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    const phonetic = PHONETIC_GUIDE[key];
    if (phonetic) {
      seen.add(key);
      hints.push({ word: raw.toLowerCase(), phonetic });
      if (hints.length >= 4) break;
    }
  }
  return hints;
}

/**
 * Splits a 2-sentence reframe cleanly into individual sentences for sentence-by-sentence shadowing.
 */
export function splitReframeSentences(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [cleaned];
}

/**
 * Splits a sentence on commas/semicolons so UI can show subtle breath-pause dots (·)
 * helping non-native speakers pace their delivery instead of rushing in one breath.
 */
export function splitBreathClauses(sentence: string): string[] {
  return sentence
    .split(/,\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
