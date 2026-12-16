import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_TONES, normalizeTones, type Lang, type Style, type Tone } from "../shared/types.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";

// What each tone means, per language. Kept short: the model blends them when several are checked.
const TONE_TEXT: Record<Lang, Record<Tone, string>> = {
  fr: {
    funny: "drôle (un clin d'œil, une chute amusante)",
    tender: "tendre (de l'affection, de la douceur pour les gens ou le moment)",
    nostalgic: "nostalgique (le temps qui passe, un souvenir qu'on chérit déjà)",
    deadpan: "pince-sans-rire (humour à froid, faussement sérieux, en litote)",
    poetic: "poétique (une image, un rythme, des mots choisis, sans grandiloquence)",
  },
  en: {
    funny: "funny (a wink, an amusing punchline)",
    tender: "tender (affection and warmth for the people or the moment)",
    nostalgic: "nostalgic (time passing, a memory already cherished)",
    deadpan: "deadpan (dry, mock-serious understatement)",
    poetic: "poetic (an image, a rhythm, chosen words, never grandiose)",
  },
};

function toneLine(lang: Lang, tones: Tone[]): string {
  const list = normalizeTones(tones);
  const used = list.length > 0 ? list : DEFAULT_TONES;
  const parts = used.map((t) => TONE_TEXT[lang][t]);
  if (lang === "en") {
    return used.length === 1 ? `Tone: ${parts[0]}.` : `Blend these tones into a single caption: ${parts.join("; ")}.`;
  }
  return used.length === 1 ? `Ton : ${parts[0]}.` : `Mélange ces tons dans une seule légende : ${parts.join(" ; ")}.`;
}

export function systemPrompt(lang: Lang, style: Style, tones: Tone[] = DEFAULT_TONES): string {
  if (lang === "en") {
    const length = style === "short" ? "one short, punchy line, about 15 words at most" : "2 to 3 sentences";
    return [
      "You write the caption for a photo the way its owner would comment on it when posting it on social media. " +
        "Don't describe the picture or list what's in it: react to the moment, to what it says or how it feels. " +
        'For example, for chocolate on a table, not "Chocolate on a table" but something like "Mmm, chocolate for me" (don\'t reuse that wording).',
      "Write in English, in the first person (I, we, me), in a spontaneous, warm, human tone.",
      toneLine(lang, tones),
      `Length: ${length}.`,
      "If context is given (who, where, why), start from it.",
      "No hashtags, at most one emoji, no quotation marks.",
      "Never invent a name or a place: only use those given in the context, or text clearly legible in the photo. " +
        "Never use GPS coordinates to name a place. Humour stays kind: never make fun of the people in the photo.",
      "Reply with the caption only.",
    ].join("\n");
  }
  const length = style === "short" ? "une seule phrase courte et percutante, une quinzaine de mots maximum" : "2 à 3 phrases";
  return [
    "Tu écris la légende d'une photo comme son propriétaire la commenterait en la publiant sur un réseau social. " +
      "Ne décris pas l'image et n'énumère pas ce qu'on y voit : réagis au moment, à ce qu'il raconte ou à ce qu'il fait ressentir. " +
      "Par exemple, pour du chocolat sur une table, pas « Du chocolat sur une table » mais plutôt « Hum, du chocolat pour moi » (n'en reprends pas la formule).",
    "Écris en français, à la première personne (je, on, moi), sur un ton spontané, chaleureux et humain. " +
      "Préfère « on » ou des tournures neutres plutôt que d'accorder au masculin ou au féminin.",
    toneLine(lang, tones),
    `Longueur : ${length}.`,
    "Si un contexte est fourni (qui, où, pourquoi), pars de lui en priorité.",
    "Pas de hashtags, au maximum un emoji, pas de guillemets.",
    "N'invente jamais de prénom ni de lieu : n'utilise que ceux du contexte, ou un texte clairement lisible sur la photo. " +
      "Les coordonnées GPS ne servent jamais à nommer un lieu. L'humour reste bienveillant : ne te moque jamais des personnes présentes sur la photo.",
    "Réponds uniquement avec la légende.",
  ].join("\n");
}

export type DescribeInput = {
  imageBase64: string;
  lang: Lang;
  style: Style;
  /** At least one; defaults to funny. */
  tones?: Tone[];
  globalContext?: string;
  photoContext?: string;
  date?: string | null;
  location?: { lat: number; lon: number } | null;
  /** For regeneration: previous caption + user feedback. */
  previous?: string;
  feedback?: string;
};

const LABELS = {
  fr: {
    global: "Contexte général",
    photo: "Contexte pour cette photo",
    date: "Date de prise de vue",
    gps: "Position GPS (latitude, longitude)",
    previous: "Légende précédente",
    feedback: "Retour de l'utilisateur",
    ask: "Écris la légende de cette photo en tenant compte du contexte.",
    askBare: "Écris la légende de cette photo.",
    askRetry: "Réécris la légende en suivant le retour.",
    locale: "fr-FR",
  },
  en: {
    global: "General context",
    photo: "Context for this photo",
    date: "Date taken",
    gps: "GPS position (latitude, longitude)",
    previous: "Previous caption",
    feedback: "User feedback",
    ask: "Write the caption for this photo, taking the context into account.",
    askBare: "Write the caption for this photo.",
    askRetry: "Rewrite the caption following the feedback.",
    locale: "en-US",
  },
} as const;

export function userText(input: DescribeInput): string {
  const L = LABELS[input.lang];
  const lines: string[] = [];
  const global = input.globalContext?.trim();
  const photo = input.photoContext?.trim();
  if (global) lines.push(`${L.global} : ${global}`);
  if (photo) lines.push(`${L.photo} : ${photo}`);
  if (input.date) {
    const date = new Date(input.date).toLocaleDateString(L.locale, { day: "numeric", month: "long", year: "numeric" });
    lines.push(`${L.date} : ${date}`);
  }
  if (input.location) lines.push(`${L.gps} : ${input.location.lat.toFixed(4)}, ${input.location.lon.toFixed(4)}`);
  const retry = Boolean(input.previous && input.feedback?.trim());
  if (retry) {
    lines.push(`${L.previous} : ${input.previous}`);
    lines.push(`${L.feedback} : ${input.feedback?.trim()}`);
  }
  lines.push(retry ? L.askRetry : lines.length > 0 ? L.ask : L.askBare);
  return lines.join("\n");
}

// Room for the model's thinking as well as the caption. claude-haiku-5-5 thinks by default and the
// thinking counts against max_tokens: with 400, it could use the whole budget and return no text.
// The caption's length is set by the system prompt, not by this cap.
const MAX_TOKENS = 4000;

export async function describeImage(client: Anthropic, model: string, input: DescribeInput): Promise<string> {
  const response = await client.messages.create({
    model,
    max_tokens: MAX_TOKENS,
    system: systemPrompt(input.lang, input.style, input.tones),
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: input.imageBase64 } },
          { type: "text", text: userText(input) },
        ],
      },
    ],
  });
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  if (!text) {
    if (response.stop_reason === "refusal") {
      const category = response.stop_details?.category;
      throw new Error(`the model declined to caption this photo (refusal${category ? `: ${category}` : ""})`);
    }
    throw new Error(`no caption in the response (stop_reason: ${response.stop_reason})`);
  }
  return text;
}
