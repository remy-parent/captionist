import Anthropic from "@anthropic-ai/sdk";
import type { NearbyKind, NearbyPlace } from "./place.js";
import { DEFAULT_TONES, effectiveStyle, normalizeTones, type InfoLine, type Lang, type Style, type Tone } from "../shared/types.js";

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
      "par exemple « Un gâteau. Sur une table. Pour moi. », ou {example} quand le contexte dit Marseille ; " +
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
      'e.g. "A cake. On a table. For me." or {example} when the context says Marseille; ' +
      "don't reuse those words or places)",
  },
};

function usedTones(tones: Tone[]): Tone[] {
  const list = normalizeTones(tones);
  return list.length > 0 ? list : DEFAULT_TONES;
}

/** Second example of the "obvious" tone: about the owner only when they are in the photo, as Claude tends to copy it. */
const OBVIOUS_EXAMPLE: Record<Lang, { owner: string; other: string }> = {
  fr: {
    owner: "« Moi, avec des lunettes fumées, devant la Bonne Mère à Marseille. »",
    other: "« Une église. En haut d'une colline. À Marseille. »",
  },
  en: {
    owner: '"Me, in sunglasses, in front of Notre-Dame de la Garde in Marseille."',
    other: '"A church. On top of a hill. In Marseille."',
  },
};

function toneLine(lang: Lang, used: Tone[], ownerInPhoto: boolean): string {
  const example = OBVIOUS_EXAMPLE[lang][ownerInPhoto ? "owner" : "other"];
  const text = { ...TONE_TEXT[lang], obvious: TONE_TEXT[lang].obvious.replace("{example}", example) };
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

/** How to fill the fields next to the caption. Links are built by the app: Claude only gives names. */
function detailsRule(lang: Lang, withPlaceName: boolean): string {
  return lang === "en"
    ? [
        "The caption field holds the caption only. The other fields become optional lines under it: fill one in only when you are sure, " +
          'otherwise leave it empty ("" or []). Nothing is better than something wrong. Never write a URL or a web address: the app builds the links.',
        "- landmark_name, landmark_city: a landmark, monument or famous place visible in the photo, and its city, only if the image and the context make you sure of it. " +
          "A painting or a sculpture goes in art_title; it is also the landmark only if it is one itself (a fountain, an outdoor monument). " +
          "A street only if it is world-famous, like the Champs-Élysées; never an ordinary street.",
        "- art_title, art_artist: a painting, sculpture or other known artwork clearly recognizable in the photo, under its usual title, and its artist. " +
          "Nearby artworks or museums listed in the message are hints, not proof: the image must show the work. Never guess a title or an artist: " +
          "a style or a look-alike isn't enough. Sure of the work but not of the artist: leave art_artist empty. Not sure of the work: leave everything empty.",
        "- art_wiki: the exact title of that artwork's article on the English Wikipedia, if it has one (\"Guernica (Picasso)\"). Never the artist's article.",
        "- fun_fact: one short sentence (25 words at most), a surprising and well-established fact about the landmark, the place, or simply what the photo shows: " +
          "a metro, an animal, a dish, an object, a sport. It doesn't need a landmark: for a photo in the Paris metro, a fact about the Paris metro. " +
          "If you give a Wikipedia article, look for a fact on the same subject. Empty only if you aren't sure of any. Never about the people.",
        "- wiki_title, wiki_lang: the exact title of a Wikipedia article and its language (en or fr, preferably en). If there is a landmark, it is that landmark's article; " +
          "otherwise the main subject's or the place's, if it deserves one. Never a person in the photo.",
        "- food_name: the dish clearly visible in the photo, in English, if it is something people cook.",
        "- extras: at most 2 other really useful lines, each with one emoji and a short text, on a subject not covered above. Most often, none.",
        ...(withPlaceName
          ? [
              '- place_name: the place from Photos, as "name, city", under its well-known English name ("Palais des Papes, Avignon" → "Palace of the Popes, Avignon"). ' +
                "Always the same place, never another one. If it has no well-known English name, leave it empty.",
            ]
          : []),
      ].join("\n")
    : [
        "Le champ caption contient uniquement la légende. Les autres champs deviennent des lignes facultatives en dessous : ne remplis un champ que si tu es sûr de toi, " +
          'sinon laisse-le vide ("" ou []). Mieux vaut rien qu\'une erreur. N\'écris jamais d\'URL ni d\'adresse web : c\'est l\'application qui construit les liens.',
        "- landmark_name, landmark_city : un monument ou un lieu célèbre visible sur la photo, et sa ville, seulement si l'image et le contexte te rendent sûr de toi. " +
          "Un tableau ou une sculpture va dans art_title ; c'est aussi le monument seulement s'il en est un lui-même (une fontaine, un monument en plein air). " +
          "Une rue seulement si elle est très connue, comme les Champs-Élysées ; jamais une rue ordinaire.",
        "- art_title, art_artist : un tableau, une sculpture ou une autre œuvre connue clairement reconnaissable sur la photo, sous son titre habituel, et son artiste. " +
          "Les œuvres d'art ou musées proches listés dans le message sont des indices, pas des preuves : c'est l'image qui doit montrer l'œuvre. Ne devine jamais un titre ni un artiste : " +
          "un style ou une ressemblance ne suffit pas. Sûr de l'œuvre mais pas de l'artiste : laisse art_artist vide. Pas sûr de l'œuvre : laisse tout vide.",
        "- art_wiki : le titre exact de l'article de cette œuvre sur Wikipédia en français, s'il existe (« Guernica (Picasso) »). Jamais l'article de l'artiste.",
        "- fun_fact : une seule phrase courte (25 mots maximum), un fait surprenant et bien établi sur le monument, le lieu, ou simplement ce que montre la photo : " +
          "un métro, un animal, un plat, un objet, un sport. Pas besoin d'un monument : pour une photo dans le métro de Paris, un fait sur le métro de Paris. " +
          "Si tu donnes un article Wikipédia, cherche un fait sur le même sujet. Vide seulement si tu n'es sûr d'aucun. Jamais sur les personnes.",
        "- wiki_title, wiki_lang : le titre exact d'un article Wikipédia et sa langue (fr ou en, de préférence fr). S'il y a un monument, c'est l'article de ce monument ; " +
          "sinon celui du sujet principal ou du lieu, s'il le mérite. Jamais une personne présente sur la photo.",
        "- food_name : le plat clairement visible sur la photo, en français, si c'est quelque chose qui se cuisine.",
        "- extras : au maximum 2 autres lignes vraiment utiles, chacune avec un emoji et un texte court, sur un sujet pas encore couvert. Le plus souvent, aucune.",
        ...(withPlaceName
          ? [
              "- place_name : le lieu d'après Photos, sous la forme « nom, ville », avec son nom français bien connu (« Palace of the Popes, Avignon » → « Palais des papes, Avignon »). " +
                "Toujours le même lieu, jamais un autre. S'il n'a pas de nom français bien connu, laisse vide.",
            ]
          : []),
      ].join("\n");
}

/** Rule added when the message gives a place. */
function placeRule(lang: Lang): string {
  return lang === "en"
    ? "A place is given in the message. Name a specific landmark or artwork visible in the photo only if the image and this place make you sure of it; " +
        "otherwise, just use the city or the area. The place given by the owner in their context always wins over the detected place."
    : "Un lieu est indiqué dans le message. Ne nomme un monument ou une œuvre précise visible sur la photo que si l'image et ce lieu te rendent sûr de toi ; " +
        "sinon, contente-toi de la ville ou du quartier. Le lieu indiqué par le propriétaire dans son contexte passe toujours avant le lieu détecté.";
}

/** Rule added when the message lists the landmarks around the photo. */
function nearbyRule(lang: Lang): string {
  return lang === "en"
    ? "Landmarks near the photo are listed in the message. Most of them are not in the picture. Pick one, even a little-known one, only if the image clearly shows it: " +
        "what you see matches its name and its type. Being the closest is not enough. Then use its exact name from the list. Otherwise ignore the list, in the caption too."
    : "Des lieux connus proches de la photo sont listés dans le message. La plupart ne sont pas sur l'image. N'en choisis un, même peu connu, que si l'image le montre clairement : " +
        "ce que tu vois correspond à son nom et à son type. Être le plus proche ne suffit pas. Reprends alors son nom exact dans la liste. Sinon, ignore la liste, dans la légende aussi.";
}

/** Rule added when the message lists the people in the photo. */
function peopleRule(lang: Lang, mention: boolean): string {
  return lang === "en"
    ? "The people in the photo are listed in the message, from Photos and from the owner. Only use these names: never guess others, " +
        'and never identify anyone from their face.' +
        (mention ? ' When a person has a relation to the owner, use it rather than the name when it fits ("my sister"), in the language of the caption.' : "")
    : "Les personnes présentes sont indiquées dans le message, d'après Photos et le propriétaire. N'utilise que ces prénoms : n'en devine jamais d'autres, " +
        "et n'identifie jamais quelqu'un d'après son visage." +
        (mention ? " Quand une personne a un lien avec le propriétaire, utilise-le plutôt que le prénom si c'est naturel (« ma sœur »), dans la langue de la légende." : "");
}

/** Who "I" is: in the photo only if the owner is listed, otherwise behind the camera. After the examples, whose "me" must not win. */
function ownerRule(lang: Lang, people: PersonInPhoto[], withExamples: boolean): string {
  const owner = people.find((p) => p.me);
  if (lang === "en") {
    if (owner) return `The owner is in the photo: ${owner.name}. "I" and "me" mean this person only; call the others by their name or their relation.`;
    const anyway = withExamples ? ", even if the rewritten captions above do otherwise" : "";
    return (
      (people.length > 0
        ? "The owner is not in the photo: the people in it are the ones listed, so the caption is about them, by name or relation. "
        : "Nobody is listed as being in the photo: if someone can be seen, don't assume it is the owner, and don't give them a name on your own. ") +
      `Never write as if the owner were in the picture${anyway}: what can be seen of a person (clothes, pose, what they hold or do) is never about "I", "me" or "we". ` +
      'If you need "I", it is the person behind the camera, looking at the scene.'
    );
  }
  if (owner) return `Le propriétaire est sur la photo : ${owner.name}. « Je » et « moi » désignent uniquement cette personne ; appelle les autres par leur prénom ou leur lien.`;
  const anyway = withExamples ? ", même si les légendes réécrites ci-dessus font autrement" : "";
  return (
    (people.length > 0
      ? "Le propriétaire n'est pas sur la photo : les personnes présentes sont celles indiquées, la légende parle donc d'elles, par leur prénom ou leur lien. "
      : "Personne n'est indiqué comme présent sur la photo : si on y voit quelqu'un, ne suppose pas que c'est le propriétaire, et ne lui donne pas de prénom de toi-même. ") +
    `N'écris jamais comme si le propriétaire était sur l'image${anyway} : ce qu'on voit d'une personne (vêtements, pose, ce qu'elle tient ou fait) ne concerne jamais « je », « moi » ou « on ». ` +
    "Si tu as besoin de « je », c'est la personne derrière l'appareil, qui regarde la scène."
  );
}

/** Whether the caption may mention the people in the photo. After the context and the examples, which may mention some. */
function namesRule(lang: Lang, names: boolean): string {
  if (lang === "en") {
    return names
      ? "You may mention the people listed and name them, if it is natural: weave the names into the sentence. Never open with a list of who is there (\"Name, name and name. In front of…\"), and don't force every name in."
      : "The caption must not mention that there are people in the photo. This comes before the tone, the context and the rewritten captions. " +
          "No name, no relation (\"my sister\"), no pronoun for them (\"she\", \"they\"), no group or number (\"the whole gang\", \"the three of us\"), nothing about their face, clothes, pose or what they do. " +
          "The same goes for the owner: no \"me\" in the picture. \"I\" or \"we\" may only be the voice reacting to the place or the moment. " +
          "Write about the rest: the place, the objects, the food, the animals, the light, the mood. If people fill the photo, write about the setting or the moment.";
  }
  return names
    ? "Tu peux parler des personnes indiquées et les nommer, si c'est naturel : glisse les prénoms dans la phrase. Ne commence jamais par la liste des présents (« Prénom, prénom et prénom. Devant… »), et ne force pas tous les prénoms."
    : "La légende ne doit pas dire qu'il y a des personnes sur la photo. Cette règle passe avant le ton, le contexte et les légendes réécrites. " +
        "Aucun prénom, aucun lien (« ma sœur »), aucun pronom pour elles (« elle », « ils »), aucun groupe ni nombre (« toute la bande », « à trois »), rien sur leur visage, leurs vêtements, leur pose ou ce qu'elles font. " +
        "C'est pareil pour le propriétaire : pas de « moi » sur l'image. « Je » ou « on » peut seulement être la voix qui réagit au lieu ou au moment. " +
        "Parle du reste : le lieu, les objets, le plat, les animaux, la lumière, l'ambiance. Si des personnes remplissent la photo, parle du décor ou du moment.";
}

/** Whether the caption may say when the photo was taken. After the context and the examples, which may give a date. */
function dateRule(lang: Lang, show: boolean): string {
  if (lang === "en") {
    return show
      ? "Say when the photo was taken, inside the caption sentence: weave the date in naturally, whole or in part, the way people say it (\"one June 4th\", \"a Sunday in June\", \"summer 2026\" are only models). " +
          "Use only the date taken given in the message: never invent, change or complete one. Never put it alone at the start or the end, like a label."
      : "The caption must not give the date of the photo: no day, day of the week, month or year, even if the context or the rewritten captions do. " +
          "The date only helps you understand the photo (the season, a holiday). This is about the caption only, not the other fields.";
  }
  return show
    ? "Dis quand la photo a été prise, à l'intérieur de la phrase de la légende : glisse la date naturellement, entière ou en partie, comme on le dirait (« un 4 juin », « un dimanche de juin », « été 2026 » ne sont que des modèles). " +
        "Utilise uniquement la date de prise de vue du message : n'en invente jamais une, ne la change pas, ne la complète pas. Ne la pose jamais seule au début ou à la fin, comme une étiquette."
    : "La légende ne doit pas donner la date de la photo : ni jour, ni jour de la semaine, ni mois, ni année, même si le contexte ou les légendes réécrites le font. " +
        "La date t'aide seulement à comprendre la photo (la saison, une fête). Cela ne concerne que la légende, pas les autres champs.";
}

/** Month names that are also ordinary words: only a date next to a number or after "in". */
const AMBIGUOUS_MONTHS = ["mars", "march", "may"];

/**
 * The part of the photo's date written in the caption (its month, its year, or "4/6"), if any: a safety net, the rest
 * is up to the prompt. A word the owner gave (`given`: a context, a place, a name) doesn't count.
 */
function dateIn(caption: string, date: string | null | undefined, lang: Lang, given: string): string | undefined {
  const taken = new Date(date ?? NaN);
  if (Number.isNaN(taken.getTime())) return undefined;
  const month = taken.toLocaleDateString(LABELS[lang].locale, { month: "long" });
  const [d, m] = [taken.getDate(), taken.getMonth() + 1];
  const patterns = [
    AMBIGUOUS_MONTHS.includes(month.toLowerCase()) ? `(?:\\d(?:er|st|nd|rd|th)?|en|in) ${month}|${month} \\d+` : month,
    String(taken.getFullYear()),
    `0?${d}/0?${m}|0?${m}/0?${d}`,
  ];
  const find = (text: string, pattern: string) =>
    new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, "iu").exec(text.normalize("NFC"))?.[0];
  return patterns.map((p) => (find(given, p) ? undefined : find(caption, p))).find(Boolean);
}

/**
 * The first name or relation of these people found in the caption, if any: a safety net, the rest is up to the prompt.
 * A name that is also in the place (Florence) doesn't count.
 */
function mentionedIn(caption: string, people: PersonInPhoto[], place = ""): string | undefined {
  const find = (text: string, words: string) =>
    [...text.normalize("NFC").matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"))].map(([found]) => found);
  // "Rose" is a name, "rose" a colour
  const hasName = (text: string, name: string) => find(text, name).some((found) => found[0] !== found[0]?.toLowerCase());
  for (const p of people) {
    const name = [p.name, p.name.split(" ")[0] ?? ""].map((n) => n.normalize("NFC")).find((n) => n.length > 1 && hasName(caption, n) && !hasName(place, n));
    if (name) return name;
    if (p.relation && find(caption, p.relation.normalize("NFC")).length > 0) return p.relation;
  }
  return undefined;
}

export function systemPrompt(
  lang: Lang,
  style: Style,
  tones: Tone[] = DEFAULT_TONES,
  examples: VoiceExample[] = [],
  people: PersonInPhoto[] = [],
  withPlace = false,
  emoji = false,
  withDetails = false,
  withPlaceName = false,
  names?: boolean,
  withNearby = false,
  showDate?: boolean,
): string {
  const voice = examplesSection(lang, examples);
  const mention = names !== false;
  // Left out of the caption like everyone else when people aren't mentioned
  const ownerInPhoto = mention && people.some((p) => p.me);
  const given = [people.length > 0 ? peopleRule(lang, mention) : "", withPlace ? placeRule(lang) : "", withNearby ? nearbyRule(lang) : ""].filter(Boolean).join("\n");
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
      `Write in English, ${ownerInPhoto ? "in the first person (I, we, me)" : "from the owner's point of view"}, in a ${obvious ? "flat, literal, mock-solemn" : "spontaneous, warm, human"} tone.`,
      toneLine(lang, used, ownerInPhoto),
      `Length: ${obvious ? "a single short line, about 15 words at most" : short ? "one short, punchy line, about 15 words at most" : "2 to 3 sentences"}.`,
      "If context is given (who, where, why), start from it.",
      "No hashtags, no quotation marks.",
      "Be specific: when the caption speaks of a bridge, monument, fountain, square, building or artwork whose name is known, call it by that name (\"the Golden Gate Bridge\", not \"a bridge\"), whatever the tone. " +
        "The name is known if the message gives it and the image matches, if it can be read in the photo, or if you recognize the place beyond doubt. Otherwise stay general, without guessing.",
      "Never invent a name or a place: only use those known in this way. Never name an ordinary street or an address. " +
        "Never use GPS coordinates to name a place. Humour stays kind: never make fun of the people in the photo.",
      given,
      voice,
      mention ? ownerRule(lang, people, examples.length > 0) : "",
      names === undefined ? "" : namesRule(lang, names),
      showDate === undefined ? "" : dateRule(lang, showDate),
      emojiRule(lang, emoji, examples.length > 0),
      withDetails ? detailsRule(lang, withPlaceName) : "Reply with the caption only.",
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
    `Écris en français, ${ownerInPhoto ? "à la première personne (je, on, moi)" : "du point de vue du propriétaire"}, sur un ton ${obvious ? "à plat, littéral, faussement solennel" : "spontané, chaleureux et humain"}. ` +
      `Préfère ${ownerInPhoto ? "« on » ou " : ""}des tournures neutres plutôt que d'accorder au masculin ou au féminin.`,
    toneLine(lang, used, ownerInPhoto),
    `Longueur : ${obvious ? "une seule ligne courte, une quinzaine de mots maximum" : short ? "une seule phrase courte et percutante, une quinzaine de mots maximum" : "2 à 3 phrases"}.`,
    "Si un contexte est fourni (qui, où, pourquoi), pars de lui en priorité.",
    "Pas de hashtags, pas de guillemets.",
    "Sois précis : quand la légende parle d'un pont, d'un monument, d'une fontaine, d'une place, d'un bâtiment ou d'une œuvre dont le nom est connu, appelle-le par son nom (« le pont du Gard », pas « un pont »), quel que soit le ton. " +
      "Le nom est connu si le message le donne et que l'image correspond, s'il est lisible sur la photo, ou si tu reconnais le lieu sans aucun doute. Sinon, reste général, sans deviner.",
    "N'invente jamais de prénom ni de lieu : n'utilise que ceux connus de cette façon. Ne nomme jamais une rue ordinaire ni une adresse. " +
      "Les coordonnées GPS ne servent jamais à nommer un lieu. L'humour reste bienveillant : ne te moque jamais des personnes présentes sur la photo.",
    given,
    voice,
    mention ? ownerRule(lang, people, examples.length > 0) : "",
    names === undefined ? "" : namesRule(lang, names),
    showDate === undefined ? "" : dateRule(lang, showDate),
    emojiRule(lang, emoji, examples.length > 0),
    withDetails ? detailsRule(lang, withPlaceName) : "Réponds uniquement avec la légende.",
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
  /** Also ask for the place, fun fact, Wikipedia title… shown as lines under the caption. */
  withDetails?: boolean;
  /** The user's earlier rewrites, best matches first. */
  examples?: VoiceExample[];
  /** People in the photo (from Photos, edited by the owner), with their relation to the owner. */
  people?: PersonInPhoto[];
  /** Whether the caption may mention the people in the photo: false = not at all, true = names inside the sentence. Missing = no rule. */
  names?: boolean;
  /** Place name: found from GPS (approximate), or given by the owner. */
  place?: { name: string; road?: string; source: "photos" | "gps" | "owner" } | null;
  /** Landmarks around the photo, closest first: candidates, to be used only if the image shows them. */
  nearby?: NearbyPlace[];
  globalContext?: string;
  photoContext?: string;
  date?: string | null;
  /** Whether the caption may give the date: false = not at all, true = inside the sentence (needs `date`). Missing = no rule. */
  showDate?: boolean;
  location?: { lat: number; lon: number } | null;
  /** For regeneration: previous caption + user feedback. */
  previous?: string;
  feedback?: string;
};

const KINDS: Record<Lang, Record<NearbyKind, string>> = {
  fr: {
    fountain: "fontaine", artwork: "œuvre d'art", monument: "monument", attraction: "attraction", museum: "musée",
    viewpoint: "point de vue", historic: "lieu historique", bridge: "pont", tower: "tour", worship: "lieu de culte", park: "parc", garden: "jardin", square: "place",
  },
  en: {
    fountain: "fountain", artwork: "artwork", monument: "monument", attraction: "attraction", museum: "museum",
    viewpoint: "viewpoint", historic: "historic site", bridge: "bridge", tower: "tower", worship: "place of worship", park: "park", garden: "garden", square: "square",
  },
};

const LABELS = {
  fr: {
    global: "Contexte général",
    photo: "Contexte pour cette photo",
    date: "Date de prise de vue",
    gps: "Position GPS (latitude, longitude)",
    people: "Personnes sur la photo",
    placeGps: "Lieu d'après le GPS (approximatif : le point le plus proche sur la carte)",
    road: "Rue la plus proche (ne la nomme que si elle est très connue)",
    placePhotos: "Lieu d'après Photos (le nom peut être dans une autre langue)",
    placeOwner: "Lieu indiqué par le propriétaire",
    nearby: "Lieux connus à proximité, du plus proche au plus éloigné (pas forcément sur la photo)",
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
    road: "Nearest street (only name it if it is famous)",
    placePhotos: "Place from Photos (the name may be in another language)",
    placeOwner: "Place given by the owner",
    nearby: "Landmarks nearby, closest first (not necessarily in the photo)",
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

type ContextInput = Pick<DescribeInput, "lang" | "people" | "place" | "nearby" | "globalContext" | "photoContext" | "date" | "showDate" | "location">;

/** What is known about the photo, one item per line. */
function contextLines(input: ContextInput): string[] {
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
  if (input.place?.name) lines.push(`${{ owner: L.placeOwner, photos: L.placePhotos, gps: L.placeGps }[input.place.source]} : ${input.place.name}`);
  if (input.place?.road) lines.push(`${L.road} : ${input.place.road}`);
  if (input.nearby?.length) {
    const list = input.nearby.map((n) => `${n.name} (${n.kinds.map((k) => KINDS[input.lang][k]).join(", ")}, ${n.meters} m)`);
    lines.push(`${L.nearby} : ${list.join(" ; ")}`);
  }
  if (input.date) {
    const date = new Date(input.date).toLocaleDateString(L.locale, {
      // Given, so that Claude doesn't work it out
      ...(input.showDate ? { weekday: "long" } : {}),
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    lines.push(`${L.date} : ${date}`);
  }
  if (input.location) lines.push(`${L.gps} : ${input.location.lat.toFixed(4)}, ${input.location.lon.toFixed(4)}`);
  return lines;
}

export function userText(input: DescribeInput): string {
  const L = LABELS[input.lang];
  const lines = contextLines(input);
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

const str = (description: string) => ({ type: "string", description });

// Same, with the fields behind the lines under the caption. "" or [] = nothing to say.
const DETAILS_FORMAT = {
  type: "json_schema",
  schema: {
    type: "object",
    properties: {
      ...CAPTION_FORMAT.schema.properties,
      landmark_name: str("Landmark visible in the photo, or empty."),
      landmark_city: str("City of that landmark, or empty."),
      art_title: str("Title of the artwork recognized in the photo, or empty."),
      art_artist: str("Artist of that artwork, or empty."),
      art_wiki: str("Exact title of that artwork's Wikipedia article, or empty. Not a URL."),
      fun_fact: str("One short, well-established fact, or empty."),
      wiki_title: str("Exact Wikipedia article title, or empty. Not a URL."),
      wiki_lang: { type: "string", enum: ["fr", "en"] },
      food_name: str("Dish visible in the photo, or empty."),
      extras: {
        type: "array",
        description: "At most 2 other lines; usually empty.",
        items: {
          type: "object",
          properties: { emoji: str("One emoji."), text: str("Short text, no URL.") },
          required: ["emoji", "text"],
          additionalProperties: false,
        },
      },
    },
    required: ["caption", "landmark_name", "landmark_city", "art_title", "art_artist", "art_wiki", "fun_fact", "wiki_title", "wiki_lang", "food_name", "extras"],
    additionalProperties: false,
  },
} as const;

/** Same, plus the name of the place given by Photos, in the caption's language. */
const PLACE_NAME_FORMAT = {
  ...DETAILS_FORMAT,
  schema: {
    ...DETAILS_FORMAT.schema,
    properties: { ...DETAILS_FORMAT.schema.properties, place_name: str("The place from Photos in the caption's language, or empty.") },
    required: [...DETAILS_FORMAT.schema.required, "place_name"],
  },
} as const;

/** The fields next to the caption, cleaned. "" = nothing. */
export type Details = {
  landmarkName: string;
  landmarkCity: string;
  /** The place given by Photos, under its well-known name in the caption's language. */
  placeName: string;
  artTitle: string;
  artArtist: string;
  /** Title of the artwork's Wikipedia article, as Claude believes it to be. */
  artWiki: string;
  funFact: string;
  wikiTitle: string;
  wikiLang: Lang;
  foodName: string;
  extras: { emoji: string; text: string }[];
};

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

const LINK = /:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|org|net|fr|io|info|eu)\b/i;
const NOTHING = /^(?:none|null|n\/a|unknown|aucune?|inconnue?|rien)\.?$/i;
/** Emoji of the lines the server builds: an extra can't pass for one of them. */
const RESERVED = ["📍", "🎨", "🧐", "📜", "🍽"];

/** A field as plain text on one line; "" if it is missing, too long, or contains a link. */
function field(value: unknown, maxChars: number): string {
  if (typeof value !== "string" || /[\r\n]/.test(value.trim())) return "";
  const text = splitEmoji(value).text.replace(/\*\*|[*`]/g, "").replace(/\s+/g, " ").trim();
  return text.length > maxChars || LINK.test(text) || NOTHING.test(text) ? "" : text;
}

function cleanDetails(raw: Record<string, unknown>, lang: Lang): Details {
  const extras: Details["extras"] = [];
  for (const item of Array.isArray(raw.extras) ? (raw.extras as ({ emoji?: unknown; text?: unknown } | null)[]) : []) {
    const text = field(item?.text, 160);
    const mark = splitEmoji(typeof item?.emoji === "string" ? item.emoji.trim() : "");
    const emoji = mark.emoji[0];
    if (!text || !emoji || mark.emoji.length > 1 || mark.text || RESERVED.includes(emoji.replace("\uFE0F", ""))) continue;
    if (extras.some((e) => e.emoji === emoji)) continue; // a line is recognized by its emoji
    extras.push({ emoji, text });
  }
  return {
    landmarkName: field(raw.landmark_name, 100),
    landmarkCity: field(raw.landmark_city, 60),
    placeName: field(raw.place_name, 160),
    artTitle: field(raw.art_title, 120),
    artArtist: field(raw.art_artist, 80),
    artWiki: field(raw.art_wiki, 150),
    funFact: field(raw.fun_fact, 240),
    wikiTitle: field(raw.wiki_title, 150),
    wikiLang: raw.wiki_lang === "fr" || raw.wiki_lang === "en" ? raw.wiki_lang : lang,
    foodName: field(raw.food_name, 80),
    extras,
  };
}

/** The caption from a structured response, or null if it is missing, malformed or fails cleanCaption. */
function captionOf(raw: Record<string, unknown>, style: Style, emoji: boolean): string | null {
  return typeof raw.caption === "string" ? cleanCaption(raw.caption, style, emoji) : null;
}

/** The JSON object in the response ({} if malformed). */
function parseObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** One call with the photo: the text of the answer. `what` names what is missing in the errors. */
async function ask(client: Anthropic, model: string, system: string, format: object, imageBase64: string, text: string, what: string): Promise<string> {
  const response = await client.messages.create({
    model,
    max_tokens: MAX_TOKENS,
    system,
    output_config: { format: format as typeof CAPTION_FORMAT },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageBase64 } },
          { type: "text", text },
        ],
      },
    ],
  });
  // Checked before parsing: a refusal or a cut-off answer doesn't follow the schema
  if (response.stop_reason === "refusal") {
    const category = response.stop_details?.category;
    throw new Error(`the model declined to caption this photo (refusal${category ? `: ${category}` : ""})`);
  }
  const answer = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  if (!answer || response.stop_reason === "max_tokens") {
    throw new Error(`no ${what} in the response (stop_reason: ${response.stop_reason})`);
  }
  return answer;
}

export async function describeImage(client: Anthropic, model: string, input: DescribeInput): Promise<{ caption: string; details: Details }> {
  const emoji = input.emoji ?? false;
  const withPlaceName = Boolean(input.withDetails && input.place?.source === "photos");
  let problem = "";
  // One retry when the caption isn't a single clean line, lacks its emoji, or mentions someone or a date it shouldn't (the model's output varies between calls)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const system = systemPrompt(
      input.lang,
      input.style,
      input.tones,
      input.examples,
      input.people,
      Boolean(input.place?.name),
      emoji,
      input.withDetails,
      withPlaceName,
      input.names,
      Boolean(input.nearby?.length),
      input.showDate,
    );
    const format = withPlaceName ? PLACE_NAME_FORMAT : input.withDetails ? DETAILS_FORMAT : CAPTION_FORMAT;
    const text = await ask(client, model, system, format, input.imageBase64, userText(input), "caption");
    const raw = parseObject(text);
    const caption = captionOf(raw, effectiveStyle(input.style, usedTones(input.tones ?? DEFAULT_TONES)), emoji);
    const mentioned = caption && input.names === false ? mentionedIn(caption, input.people ?? [], input.place?.name) : undefined;
    const given = [input.globalContext, input.photoContext, input.feedback, input.place?.name, ...(input.people ?? []).map((p) => p.name)].join("\n");
    const dated = caption && input.showDate === false ? dateIn(caption, input.date, input.lang, given) : undefined;
    if (!caption) problem = "the caption was not a single short line";
    else if (mentioned) problem = `the caption mentioned someone (${mentioned})`;
    else if (dated) problem = `the caption gave the date (${dated})`;
    else if (emoji && splitEmoji(caption).emoji.length !== 1) problem = "the caption had no emoji";
    else return { caption, details: cleanDetails(raw, input.lang) };
  }
  throw new Error(`${problem}, even after a retry`);
}

export type ProposeInput = ContextInput & {
  imageBase64: string;
  /** Earlier proposals for this line. */
  avoid: string[];
  /** The other lines under the caption. */
  others: string[];
};

/** The fields Claude fills in for each kind of line. */
const LINE_FIELDS = {
  place: ["landmark_name", "landmark_city"],
  art: ["art_title", "art_artist", "art_wiki"],
  fact: ["fun_fact"],
  wiki: ["wiki_title", "wiki_lang", "landmark_name", "landmark_city"],
  recipe: ["food_name"],
  extra: ["extras"],
} as const satisfies Record<InfoLine["kind"], readonly (keyof typeof DETAILS_FORMAT.schema.properties)[]>;

/** What to look for. The parts in braces are left out for a first proposal. */
const LINE_TEXT: Record<Lang, Record<InfoLine["kind"], string>> = {
  fr: {
    place:
      "un {autre }monument ou lieu célèbre, visible sur la photo ou tout près (landmark_name), et sa ville (landmark_city). " +
      "Une rue seulement si elle est très connue, comme les Champs-Élysées ; jamais une rue ordinaire",
    art:
      "une {autre }œuvre connue (tableau, sculpture…) clairement reconnaissable sur la photo : son titre habituel (art_title), son artiste (art_artist, vide si tu n'en es pas sûr) " +
      "et le titre exact de son article sur Wikipédia en français s'il existe (art_wiki), jamais celui de l'artiste. " +
      "Les œuvres et musées proches ne sont que des indices : ne devine jamais un titre ni un artiste",
    fact:
      "une {autre }anecdote (fun_fact) : une seule phrase courte (25 mots maximum), un fait surprenant et bien établi sur le monument, le lieu, " +
      "ou simplement ce que montre la photo (un métro, un animal, un plat, un objet), jamais sur les personnes",
    wiki:
      "un {autre }article Wikipédia utile sur ce qu'on voit ou sur le lieu : son titre exact (wiki_title) et sa langue (wiki_lang, de préférence fr), jamais sur une personne présente. " +
      "Si c'est l'article d'un monument, donne aussi son nom et sa ville",
    recipe: "un {autre }plat visible sur la photo{, ou un autre nom plus précis du même plat} (food_name), en français",
    extra: "une {autre }ligne utile (un seul élément dans extras : un emoji et un texte court), sur un sujet que les autres lignes ne couvrent pas",
  },
  en: {
    place:
      "a{nother} landmark, monument or famous place, visible in the photo or right next to it (landmark_name), and its city (landmark_city). " +
      "A street only if it is world-famous, like the Champs-Élysées; never an ordinary street",
    art:
      "a{nother} known artwork (painting, sculpture…) clearly recognizable in the photo: its usual title (art_title), its artist (art_artist, empty if you aren't sure) " +
      "and the exact title of its article on the English Wikipedia if there is one (art_wiki), never the artist's. " +
      "Nearby artworks and museums are only hints: never guess a title or an artist",
    fact:
      "a{nother} fun fact (fun_fact): one short sentence (25 words at most), a surprising and well-established fact about the landmark, the place, " +
      "or simply what the photo shows (a metro, an animal, a dish, an object), never about the people",
    wiki:
      "a{nother} useful Wikipedia article about what the photo shows or about the place: its exact title (wiki_title) and language (wiki_lang, preferably en), never about a person in the photo. " +
      "If it is a landmark's article, also give the landmark's name and city",
    recipe: "a{nother} dish visible in the photo{, or another more precise name for the same dish} (food_name), in English",
    extra: "a{nother} useful line (a single item in extras: one emoji and a short text), on a subject the other lines don't cover",
  },
};

/** Another proposal for one line under the caption, or the first one (nothing to avoid). Its field is empty when Claude isn't sure of any. */
export async function proposeLine(client: Anthropic, model: string, kind: InfoLine["kind"], input: ProposeInput): Promise<Details> {
  const { lang } = input;
  const fields = LINE_FIELDS[kind];
  const first = input.avoid.length === 0;
  const wanted = LINE_TEXT[lang][kind].replace(/\{([^}]*)\}/g, first ? "" : "$1");
  const { properties } = DETAILS_FORMAT.schema;
  const format = {
    type: "json_schema",
    schema: {
      type: "object",
      properties: Object.fromEntries(fields.map((f) => [f, properties[f]])),
      required: fields,
      additionalProperties: false,
    },
  };
  const list = (title: string, values: string[]) => (values.length > 0 ? [`${title}\n${values.map((v) => `- ${v}`).join("\n")}`] : []);
  const system =
    lang === "en"
      ? `You suggest one line of information to go under a photo's caption. Find ${wanted}. ` +
        'Answer only if you are sure; otherwise leave the fields empty ("" or []). Nothing is better than something wrong. ' +
        "Never repeat an earlier proposal, even reworded. Never write a URL or a web address: the app builds the links."
      : `Tu proposes une ligne d'information à mettre sous la légende d'une photo. Trouve ${wanted}. ` +
        'Réponds seulement si tu es sûr de toi ; sinon laisse les champs vides ("" ou []). Mieux vaut rien qu\'une erreur. ' +
        "Ne répète jamais une proposition déjà faite, même reformulée. N'écris jamais d'URL ni d'adresse web : c'est l'application qui construit les liens.";
  const text = [
    ...contextLines(input),
    ...list(lang === "en" ? "Other lines under the caption:" : "Autres lignes sous la légende :", input.others),
    ...list(lang === "en" ? "Already proposed, to avoid:" : "Déjà proposé, à éviter :", input.avoid),
    lang === "en" ? `Propose something${first ? "" : " else"} for this photo.` : first ? "Fais une proposition pour cette photo." : "Propose autre chose pour cette photo.",
  ].join("\n");
  return cleanDetails(parseObject(await ask(client, model, system, format, input.imageBase64, text, "proposal")), lang);
}
