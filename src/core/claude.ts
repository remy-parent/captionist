import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_TONES, effectiveStyle, normalizeTones, type Lang, type Style, type Tone } from "../shared/types.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";

// What each tone means, per language. Kept short: the model blends them when several are checked.
const TONE_TEXT: Record<Lang, Record<Tone, string>> = {
  fr: {
    funny: "drôle (un clin d'œil, une chute amusante)",
    tender: "tendre (de l'affection, de la douceur pour les gens ou le moment)",
    nostalgic: "nostalgique (le temps qui passe, un souvenir qu'on chérit déjà)",
    deadpan: "pince-sans-rire (humour à froid, faussement sérieux, en litote)",
    poetic: "poétique (une image, un rythme, des mots choisis, sans grandiloquence)",
    obvious:
      "évidence (énoncer l'évidence avec un sérieux total, à plat et au pied de la lettre : l'humour vient de dire ce que tout le monde voit déjà ; " +
      "par exemple « Un gâteau. Sur une table. Pour moi. », ou « Moi, avec des lunettes fumées, devant la Bonne Mère à Marseille. » quand le contexte dit Marseille ; " +
      "n'en reprends ni les mots ni les lieux)",
  },
  en: {
    funny: "funny (a wink, an amusing punchline)",
    tender: "tender (affection and warmth for the people or the moment)",
    nostalgic: "nostalgic (time passing, a memory already cherished)",
    deadpan: "deadpan (dry, mock-serious understatement)",
    poetic: "poetic (an image, a rhythm, chosen words, never grandiose)",
    obvious:
      "obvious (state the obvious with total seriousness, flat and literal: the humour comes from saying what everyone can already see; " +
      'e.g. "A cake. On a table. For me." or "Me, in sunglasses, in front of Notre-Dame de la Garde in Marseille." when the context says Marseille; ' +
      "don't reuse those words or places)",
  },
};

function usedTones(tones: Tone[]): Tone[] {
  const list = normalizeTones(tones);
  return list.length > 0 ? list : DEFAULT_TONES;
}

function toneLine(lang: Lang, used: Tone[]): string {
  const text = TONE_TEXT[lang];
  const others = used.filter((t) => t !== "obvious").map((t) => text[t]);
  if (used.includes("obvious") && others.length > 0) {
    // Obvious sets the structure; the other tones only add a hint
    return lang === "en"
      ? `Tone: ${text.obvious}. Keep its literal, matter-of-fact structure and add a hint of: ${others.join("; ")}.`
      : `Ton : ${text.obvious}. Garde sa structure littérale et factuelle, et ajoutes-y une pointe de : ${others.join(" ; ")}.`;
  }
  const parts = used.map((t) => text[t]);
  if (lang === "en") {
    return used.length === 1 ? `Tone: ${parts[0]}.` : `Blend these tones into a single caption: ${parts.join("; ")}.`;
  }
  return used.length === 1 ? `Ton : ${parts[0]}.` : `Mélange ces tons dans une seule légende : ${parts.join(" ; ")}.`;
}

export type VoiceExample = { original: string; edited: string };

/** The user's rewrites, as "not this / but this" pairs (empty string when there are none). */
function examplesSection(lang: Lang, examples: VoiceExample[]): string {
  if (examples.length === 0) return "";
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const pairs = examples.map((e) =>
    lang === "en" ? `Not this: ${flat(e.original)}\nBut this: ${flat(e.edited)}` : `Pas ceci : ${flat(e.original)}\nMais ceci : ${flat(e.edited)}`,
  );
  const intro =
    lang === "en"
      ? "Here are captions the owner rewrote. Imitate the voice of their versions (vocabulary, punctuation, kind of humour) without reusing their content: " +
        "they are about other photos, so don't reuse their names, places or phrasing. The length stays as requested above."
      : "Voici des légendes que le propriétaire a réécrites. Imite la voix de ses versions (vocabulaire, ponctuation, façon de plaisanter), sans en reprendre le contenu : " +
        "elles parlent d'autres photos, n'en reprends ni les prénoms, ni les lieux, ni les formules. La longueur reste celle demandée plus haut.";
  return [intro, ...pairs].join("\n");
}

/** Emoji on: exactly one, at the end. Off: none. Placed after the examples, whose own emoji must not win. */
function emojiRule(lang: Lang, on: boolean, withExamples: boolean): string {
  if (lang === "en") {
    const anyway = withExamples ? ", even if the rewritten captions above do otherwise" : "";
    return on
      ? `End the caption with exactly one emoji, after the last word and punctuation, and put none anywhere else${anyway}. ` +
          "Choose it for this photo: a specific detail, or the mood of the caption. No generic smiley such as 😊 by default."
      : `No emoji at all${anyway}.`;
  }
  const anyway = withExamples ? ", même si les légendes réécrites ci-dessus font autrement" : "";
  return on
    ? `Termine la légende par exactement un emoji, après le dernier mot et la ponctuation, et n'en mets aucun ailleurs${anyway}. ` +
        "Choisis-le pour cette photo : un détail précis, ou l'humeur de la légende. Pas de smiley passe-partout comme 😊 par défaut."
    : `Aucun emoji${anyway}.`;
}

/** Rule added when the message gives a place. */
function placeRule(lang: Lang): string {
  return lang === "en"
    ? "A place is given in the message. Name a specific landmark or artwork visible in the photo only if the image and this place make you sure of it; " +
        "otherwise, just use the city or the area. The place given by the owner in their context always wins over the detected place."
    : "Un lieu est indiqué dans le message. Ne nomme un monument ou une œuvre précise visible sur la photo que si l'image et ce lieu te rendent sûr de toi ; " +
        "sinon, contente-toi de la ville ou du quartier. Le lieu indiqué par le propriétaire dans son contexte passe toujours avant le lieu détecté.";
}

/** Rule added when the message lists the people in the photo. */
function peopleRule(lang: Lang): string {
  return lang === "en"
    ? "The people in the photo are listed in the message, from Photos and from the owner. Only use these names: never guess others, " +
        'and never identify anyone from their face. When a person has a relation to the owner, use it when it fits ("me", "my sister"), in the language of the caption.'
    : "Les personnes présentes sont indiquées dans le message, d'après Photos et le propriétaire. N'utilise que ces prénoms : n'en devine jamais d'autres, " +
        "et n'identifie jamais quelqu'un d'après son visage. Quand une personne a un lien avec le propriétaire, utilise-le si c'est naturel (« moi », « ma sœur »), dans la langue de la légende.";
}

export function systemPrompt(
  lang: Lang,
  style: Style,
  tones: Tone[] = DEFAULT_TONES,
  examples: VoiceExample[] = [],
  withPeople = false,
  withPlace = false,
  emoji = false,
): string {
  const voice = examplesSection(lang, examples);
  const people = [withPeople ? peopleRule(lang) : "", withPlace ? placeRule(lang) : ""].filter(Boolean).join("\n");
  const used = usedTones(tones);
  const obvious = used.includes("obvious");
  const short = effectiveStyle(style, used) === "short";
  if (lang === "en") {
    return [
      "You write the caption for a photo the way its owner would comment on it when posting it on social media. " +
        (obvious
          ? "State what is plain to see, literally and with unshakable seriousness, as if it were crucial news. " +
            "No detailed inventory: two or three obvious facts are enough."
          : "Don't describe the picture or list what's in it: react to the moment, to what it says or how it feels. " +
            'For example, for chocolate on a table, not "Chocolate on a table" but something like "Mmm, chocolate for me" (don\'t reuse that wording).'),
      `Write in English, in the first person (I, we, me), in a ${obvious ? "flat, literal, mock-solemn" : "spontaneous, warm, human"} tone.`,
      toneLine(lang, used),
      `Length: ${obvious ? "a single short line, about 15 words at most" : short ? "one short, punchy line, about 15 words at most" : "2 to 3 sentences"}.`,
      "If context is given (who, where, why), start from it.",
      "No hashtags, no quotation marks.",
      "Never invent a name or a place: only use those given in the context, or text clearly legible in the photo. " +
        "Never use GPS coordinates to name a place. Humour stays kind: never make fun of the people in the photo.",
      people,
      voice,
      emojiRule(lang, emoji, examples.length > 0),
      "Reply with the caption only.",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    "Tu écris la légende d'une photo comme son propriétaire la commenterait en la publiant sur un réseau social. " +
      (obvious
        ? "Tu énonces ce qui saute aux yeux, au pied de la lettre et avec un sérieux imperturbable, comme si c'était une information capitale. " +
          "Pas d'inventaire détaillé : deux ou trois évidences suffisent."
        : "Ne décris pas l'image et n'énumère pas ce qu'on y voit : réagis au moment, à ce qu'il raconte ou à ce qu'il fait ressentir. " +
          "Par exemple, pour du chocolat sur une table, pas « Du chocolat sur une table » mais plutôt « Hum, du chocolat pour moi » (n'en reprends pas la formule)."),
    `Écris en français, à la première personne (je, on, moi), sur un ton ${obvious ? "à plat, littéral, faussement solennel" : "spontané, chaleureux et humain"}. ` +
      "Préfère « on » ou des tournures neutres plutôt que d'accorder au masculin ou au féminin.",
    toneLine(lang, used),
    `Longueur : ${obvious ? "une seule ligne courte, une quinzaine de mots maximum" : short ? "une seule phrase courte et percutante, une quinzaine de mots maximum" : "2 à 3 phrases"}.`,
    "Si un contexte est fourni (qui, où, pourquoi), pars de lui en priorité.",
    "Pas de hashtags, pas de guillemets.",
    "N'invente jamais de prénom ni de lieu : n'utilise que ceux du contexte, ou un texte clairement lisible sur la photo. " +
      "Les coordonnées GPS ne servent jamais à nommer un lieu. L'humour reste bienveillant : ne te moque jamais des personnes présentes sur la photo.",
    people,
    voice,
    emojiRule(lang, emoji, examples.length > 0),
    "Réponds uniquement avec la légende.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** `me`: this is the owner. `relation`: what the owner calls them ("ma sœur"). */
export type PersonInPhoto = { name: string; me?: boolean; relation?: string };

export type DescribeInput = {
  imageBase64: string;
  lang: Lang;
  style: Style;
  /** At least one; defaults to funny. */
  tones?: Tone[];
  /** true: the caption ends with exactly one emoji. Otherwise: no emoji. */
  emoji?: boolean;
  /** The user's earlier rewrites, best matches first. */
  examples?: VoiceExample[];
  /** People in the photo (from Photos, edited by the owner), with their relation to the owner. */
  people?: PersonInPhoto[];
  /** Place name: found from GPS (approximate), or given by the owner. */
  place?: { name: string; source: "gps" | "owner" } | null;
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
    people: "Personnes sur la photo",
    placeGps: "Lieu d'après le GPS (approximatif : le point le plus proche sur la carte)",
    placeOwner: "Lieu indiqué par le propriétaire",
    me: "c'est le propriétaire : « moi »",
    relation: (r: string) => `« ${r} » pour le propriétaire`,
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
    people: "People in the photo",
    placeGps: "Place from GPS (approximate: the nearest point on the map)",
    placeOwner: "Place given by the owner",
    me: 'the owner: "me"',
    relation: (r: string) => `the owner's "${r}"`,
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
  if (input.people?.length) {
    const who = input.people.map((p) =>
      p.me ? `${p.name} (${L.me})` : p.relation ? `${p.name} (${L.relation(p.relation)})` : p.name,
    );
    lines.push(`${L.people} : ${who.join(", ")}`);
  }
  if (input.place?.name) lines.push(`${input.place.source === "owner" ? L.placeOwner : L.placeGps} : ${input.place.name}`);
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

// The answer must be JSON with a single "caption" field (structured outputs): the model can't put a
// draft, a self-correction or comments next to the caption. Its reasoning stays in thinking blocks.
const CAPTION_FORMAT = {
  type: "json_schema",
  schema: {
    type: "object",
    properties: { caption: { type: "string", description: "The final caption only, on a single line." } },
    required: ["caption"],
    additionalProperties: false,
  },
} as const;

/** Above this, a caption is not "one punchy line" / "2 to 3 sentences": something leaked. */
const MAX_WORDS: Record<Style, number> = { short: 30, rich: 120 };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** One whole emoji (family, flag, skin tone…) when tested on a grapheme. Plain ©, ®, ™, ‼ and ⁉ are text. */
const EMOJI = /\p{Emoji_Presentation}|\uFE0F|\u20E3|(?![©®™‼⁉])\p{Extended_Pictographic}/u;

/** The text without its emoji, and the emoji in order. */
function splitEmoji(text: string): { text: string; emoji: string[] } {
  const emoji: string[] = [];
  let rest = "";
  for (const { segment } of graphemes.segment(text)) {
    if (EMOJI.test(segment)) emoji.push(segment);
    else rest += segment;
  }
  // "pour moi 🍫." leaves "pour moi ." (French keeps its space before ! ? : ;)
  return { text: emoji.length > 0 ? rest.replace(/\s+([.,…])/g, "$1") : rest, emoji };
}

/**
 * Safety net on the caption text: strips markdown and wrapping quotes, and rejects (null) anything
 * that isn't a single line of a plausible length, such as a draft followed by a correction.
 * Emoji: off removes them all; on keeps only the last one, at the end (none if the model gave none).
 */
export function cleanCaption(raw: string, style: Style, emoji = false): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const split = splitEmoji(trimmed);
  const cleaned = split.text
    .trim()
    .replace(/\*\*|__|[*`]/g, "") // bold, italics, code
    .replace(/^(#+|>|[-•])\s+/, "") // heading, quote or list marker
    .replace(/^["“«]\s*(.*?)\s*["”»]$/, "$1") // wrapping quotation marks
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.split(" ").length > MAX_WORDS[style]) return null;
  const last = emoji ? split.emoji.at(-1) : undefined;
  return last ? `${cleaned} ${last}` : cleaned;
}

/** The caption from a structured response, or null if it is missing, malformed or fails cleanCaption. */
function captionOf(text: string, style: Style, emoji: boolean): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const caption = (parsed as { caption?: unknown } | null)?.caption;
    return typeof caption === "string" ? cleanCaption(caption, style, emoji) : null;
  } catch {
    return null;
  }
}

export async function describeImage(client: Anthropic, model: string, input: DescribeInput): Promise<string> {
  const emoji = input.emoji ?? false;
  let problem = "";
  // One retry when the caption isn't a single clean line, or lacks its emoji (the model's output varies between calls)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system: systemPrompt(
        input.lang,
        input.style,
        input.tones,
        input.examples,
        Boolean(input.people?.length),
        Boolean(input.place?.name),
        emoji,
      ),
      output_config: { format: CAPTION_FORMAT },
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
    // Checked before parsing: a refusal or a cut-off answer doesn't follow the schema
    if (response.stop_reason === "refusal") {
      const category = response.stop_details?.category;
      throw new Error(`the model declined to caption this photo (refusal${category ? `: ${category}` : ""})`);
    }
    const text = response.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("")
      .trim();
    if (!text || response.stop_reason === "max_tokens") {
      throw new Error(`no caption in the response (stop_reason: ${response.stop_reason})`);
    }
    const caption = captionOf(text, effectiveStyle(input.style, usedTones(input.tones ?? DEFAULT_TONES)), emoji);
    if (caption && (!emoji || splitEmoji(caption).emoji.length === 1)) return caption;
    problem = caption ? "the caption had no emoji" : "the caption was not a single short line";
  }
  throw new Error(`${problem}, even after a retry`);
}
