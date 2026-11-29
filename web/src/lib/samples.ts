import type {
  ComfortLanguage,
  CoreTrackId,
  SampleClip,
  SampleLanguageCode,
  SampleTopic,
} from "../types";

const languageCodes: Record<ComfortLanguage, SampleLanguageCode> = {
  Hindi: "hi",
  Tamil: "ta",
  Telugu: "te",
};

const topics: {
  id: SampleTopic;
  track: CoreTrackId;
  title: string;
  durations: Record<SampleLanguageCode, number>;
}[] = [
  {
    id: "hash-map",
    track: "dsa",
    title: "Hash map lookup & collisions",
    durations: { hi: 9.79, ta: 9.96, te: 9.12 },
  },
  {
    id: "binary-search",
    track: "dsa",
    title: "Binary search on a sorted array",
    durations: { hi: 11.95, ta: 11.98, te: 11.21 },
  },
  {
    id: "acid",
    track: "dbms",
    title: "ACID transaction properties",
    durations: { hi: 15.19, ta: 13.49, te: 13.78 },
  },
];

export function getSampleClips(comfortLanguage: ComfortLanguage): SampleClip[] {
  const languageCode = languageCodes[comfortLanguage];
  return topics.map((topic) => {
    const id = `${topic.id}-${languageCode}` as const;
    return {
      id,
      track: topic.track,
      questionId: topic.id,
      comfortLanguage,
      languageCode,
      title: topic.title,
      durationSeconds: topic.durations[languageCode],
      url: `/samples/${id}.wav`,
    };
  });
}
