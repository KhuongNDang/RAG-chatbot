export type Language = "Danish" | "English";

const COMMON_WORDS: Record<Language, Set<string>> = {
  Danish: new Set(
    "og i jeg det at en et den til er som på de med han af for ikke der var mig sig men har om vi min havde fra skal kan man må hvad hvor hvornår hvordan hvem hvilke hvilken hvorfor eller når efter ved så spiller banen bolden serven nettet".split(" "),
  ),
  English: new Set(
    "the of and to a is it you that he was for on are with as i his they be at one have this from or had by but what when where who which how why can do does if there my your must may long many player court ball serve net rules".split(" "),
  ),
};

/** A guess from common words. Undefined when the text gives too little to go on. */
export function detectLanguage(text: string): Language | undefined {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const count = (language: Language) => words.filter((w) => COMMON_WORDS[language].has(w)).length;
  const danish = count("Danish") + words.filter((w) => /[æøå]/.test(w)).length;
  const english = count("English");
  if (danish === english) return undefined;
  return danish > english ? "Danish" : "English";
}
