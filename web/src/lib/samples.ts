import type { SampleClip } from "../types";

export const SAMPLE_CLIPS: SampleClip[] = [
  {
    id: "hash-map-hi",
    track: "dsa",
    questionId: "hash-map",
    comfortLanguage: "Hindi",
    title: "Hash map lookup & collisions",
    subtitle: "DSA · Hinglish · 10s WAV",
    durationSeconds: 10,
    url: "/samples/hash-map-hi.wav",
    previewTranscript:
      "Hash function se bucket milta hai. Agar collision ho toh chaining karte hain. Lookup O(1) hota hai.",
  },
  {
    id: "binary-search-ta",
    track: "dsa",
    questionId: "binary-search",
    comfortLanguage: "Tamil",
    title: "Binary search on a sorted array",
    subtitle: "DSA · Tanglish · 10s WAV",
    durationSeconds: 10,
    url: "/samples/binary-search-ta.wav",
    previewTranscript:
      "Sorted array la middle element compare pannuvom. Ovvoru step layum half discard panni logarithmic time la find pannuvom.",
  },
  {
    id: "acid-hi",
    track: "dbms",
    questionId: "acid",
    comfortLanguage: "Hindi",
    title: "ACID transaction properties",
    subtitle: "DBMS · Hinglish · 14s WAV",
    durationSeconds: 14,
    url: "/samples/acid-hi.wav",
    previewTranscript:
      "Transaction mein atomicity ka matlab all or nothing hai. Consistency constraints rakhti hai aur isolation concurrent changes ko handle karta hai. Durability se committed data persist hota hai.",
  },
];
