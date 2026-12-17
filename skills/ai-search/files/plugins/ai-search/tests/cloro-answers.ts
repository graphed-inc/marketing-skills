// Made-up answers in the shape Cloro returns for each engine.
const task = (taskType: string) => ({
  task: { taskType, status: "COMPLETED", priority: 1, latencyMs: 8000 },
  credits: { creditsToCharge: 4, creditsCharged: 4 },
});
const text =
  "For a bright kitchen, choose a pot with drainage and a gritty soil mix.";
const source = {
  position: 1,
  label: "Potting guide",
  url: "https://fernhouse.example/potting#:~:text=gritty%20soil",
  description: "How to pot a fern.",
};
const pill = {
  label: "Soil mixes compared",
  citationPillId: 1,
  url: "https://mossden.example/soil",
  domain: "mossden.example",
  position: 2,
  description: "Four mixes, side by side.",
};

export const cloroAnswers = {
  // The text names no cited page, so a source can only come from the lists.
  chatgpt: {
    ...task("CHATGPT"),
    response: {
      model: null,
      text,
      markdown: `**Short answer:** ${text}`,
      sources: [{ ...source, footnote: false }],
      entities: [{ type: "product", name: "Clay pot" }],
      map: [],
      citationPills: [{ ...pill, type: "groupedWebpage" }],
    },
  },
  aio: {
    ...task("GOOGLE"),
    response: {
      organicResults: [
        {
          position: 1,
          title: "An ordinary result",
          link: "https://organic.example/pots",
          snippet: "Not part of the AI Overview.",
          page: 1,
        },
      ],
      peopleAlsoAsk: [{ question: "Do ferns like clay pots?" }],
      relatedSearches: [],
      aioverview: {
        text,
        sources: [source],
        citationPills: [pill],
        videos: [],
      },
    },
  },
  aimode: {
    ...task("AIMODE"),
    response: { text, sources: [source], citationPills: [pill] },
  },
  gemini: {
    ...task("GEMINI"),
    response: { text, sources: [source], citationPills: [pill] },
  },
};
