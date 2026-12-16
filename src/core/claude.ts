import Anthropic from "@anthropic-ai/sdk";
import type { Lang, Style } from "../shared/types.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";

export function systemPrompt(lang: Lang, style: Style): string {
  if (lang === "en") {
    const length = style === "short" ? "1 short sentence (about 15 words at most)" : "2 to 3 sentences";
    return (
      "You write the caption of a photo for a personal photo library. " +
      `Write in English, in ${length}: main subject, mood or place if visible, any legible text. ` +
      "No introduction like 'This photo shows', no quotation marks. " +
      "Never identify a person yourself: only use a first name if it appears in the provided context. " +
      "GPS coordinates are only a hint: name a place only if it is visible, given in the context, or you are certain. " +
      "Reply with the caption only."
    );
  }
  const length = style === "short" ? "1 phrase courte (une quinzaine de mots maximum)" : "2 à 3 phrases";
  return (
    "Tu écris la description (caption) d'une photo pour une photothèque personnelle. " +
    `Écris en français, en ${length} : sujet principal, ambiance ou lieu si visibles, texte lisible éventuel. ` +
    "Pas d'introduction du type « Cette photo montre », pas de guillemets. " +
    "N'identifie jamais une personne toi-même : n'utilise un prénom que s'il figure dans le contexte fourni. " +
    "Les coordonnées GPS ne sont qu'un indice : ne nomme un lieu que s'il est visible, donné dans le contexte, ou si tu en es certain. " +
    "Réponds uniquement avec la description."
  );
}

export type DescribeInput = {
  imageBase64: string;
  lang: Lang;
  style: Style;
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
    previous: "Description précédente",
    feedback: "Retour de l'utilisateur",
    ask: "Décris cette photo en tenant compte du contexte.",
    askBare: "Décris cette photo.",
    askRetry: "Réécris la description en suivant le retour.",
    locale: "fr-FR",
  },
  en: {
    global: "General context",
    photo: "Context for this photo",
    date: "Date taken",
    gps: "GPS position (latitude, longitude)",
    previous: "Previous caption",
    feedback: "User feedback",
    ask: "Describe this photo, taking the context into account.",
    askBare: "Describe this photo.",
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
    system: systemPrompt(input.lang, input.style),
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
      throw new Error(`the model declined to describe this photo (refusal${category ? `: ${category}` : ""})`);
    }
    throw new Error(`no caption in the response (stop_reason: ${response.stop_reason})`);
  }
  return text;
}
