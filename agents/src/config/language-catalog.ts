// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
export { discoverLanguages, searchLanguages, languageFlag, suggestLearningLanguage } from './language-discovery.js';
/**
 * Selectable language labels, shared by the dashboard and native-realtime tutor.
 * ISO 639-1's 184 codes plus Filipino and Cantonese (ASR's named varieties).
 * Code source: pycountry iso639-3.json; labels: Node/ICU Intl.DisplayNames.
 * Availability is best-effort, NOT a claim of provider or QA coverage.
 */
export const LANGUAGE_CATALOG: Readonly<Record<string, { name: string; nativeName: string }>> = {
  "aa": {
    "name": "Afar",
    "nativeName": "Afar"
  },
  "ab": {
    "name": "Abkhazian",
    "nativeName": "Abkhazian"
  },
  "ae": {
    "name": "Avestan",
    "nativeName": "Avestan"
  },
  "af": {
    "name": "Afrikaans",
    "nativeName": "Afrikaans"
  },
  "ak": {
    "name": "Akan",
    "nativeName": "Akan"
  },
  "am": {
    "name": "Amharic",
    "nativeName": "አማርኛ"
  },
  "an": {
    "name": "Aragonese",
    "nativeName": "Aragonese"
  },
  "ar": {
    "name": "Arabic",
    "nativeName": "العربية"
  },
  "as": {
    "name": "Assamese",
    "nativeName": "অসমীয়া"
  },
  "av": {
    "name": "Avaric",
    "nativeName": "Avaric"
  },
  "ay": {
    "name": "Aymara",
    "nativeName": "Aymara"
  },
  "az": {
    "name": "Azerbaijani",
    "nativeName": "azərbaycan"
  },
  "ba": {
    "name": "Bashkir",
    "nativeName": "башҡорт"
  },
  "be": {
    "name": "Belarusian",
    "nativeName": "беларуская"
  },
  "bg": {
    "name": "Bulgarian",
    "nativeName": "български"
  },
  "bi": {
    "name": "Bislama",
    "nativeName": "Bislama"
  },
  "bm": {
    "name": "Bambara",
    "nativeName": "bamanakan"
  },
  "bn": {
    "name": "Bengali",
    "nativeName": "বাংলা"
  },
  "bo": {
    "name": "Tibetan",
    "nativeName": "བོད་སྐད་"
  },
  "br": {
    "name": "Breton",
    "nativeName": "brezhoneg"
  },
  "bs": {
    "name": "Bosnian",
    "nativeName": "bosanski"
  },
  "ca": {
    "name": "Catalan",
    "nativeName": "català"
  },
  "ce": {
    "name": "Chechen",
    "nativeName": "нохчийн"
  },
  "ch": {
    "name": "Chamorro",
    "nativeName": "Chamorro"
  },
  "co": {
    "name": "Corsican",
    "nativeName": "Corsican"
  },
  "cr": {
    "name": "Cree",
    "nativeName": "Cree"
  },
  "cs": {
    "name": "Czech",
    "nativeName": "čeština"
  },
  "cu": {
    "name": "Church Slavic",
    "nativeName": "Church Slavic"
  },
  "cv": {
    "name": "Chuvash",
    "nativeName": "чӑваш чӗлхи"
  },
  "cy": {
    "name": "Welsh",
    "nativeName": "Cymraeg"
  },
  "da": {
    "name": "Danish",
    "nativeName": "dansk"
  },
  "de": {
    "name": "German",
    "nativeName": "Deutsch"
  },
  "dv": {
    "name": "Divehi",
    "nativeName": "Divehi"
  },
  "dz": {
    "name": "Dzongkha",
    "nativeName": "རྫོང་ཁ"
  },
  "ee": {
    "name": "Ewe",
    "nativeName": "eʋegbe"
  },
  "el": {
    "name": "Greek",
    "nativeName": "Ελληνικά"
  },
  "en": {
    "name": "English",
    "nativeName": "English"
  },
  "eo": {
    "name": "Esperanto",
    "nativeName": "Esperanto"
  },
  "es": {
    "name": "Spanish",
    "nativeName": "español"
  },
  "et": {
    "name": "Estonian",
    "nativeName": "eesti"
  },
  "eu": {
    "name": "Basque",
    "nativeName": "euskara"
  },
  "fa": {
    "name": "Persian",
    "nativeName": "فارسی"
  },
  "ff": {
    "name": "Fula",
    "nativeName": "Pulaar"
  },
  "fi": {
    "name": "Finnish",
    "nativeName": "suomi"
  },
  "fil": {
    "name": "Filipino",
    "nativeName": "Filipino"
  },
  "fj": {
    "name": "Fijian",
    "nativeName": "Fijian"
  },
  "fo": {
    "name": "Faroese",
    "nativeName": "føroyskt"
  },
  "fr": {
    "name": "French",
    "nativeName": "français"
  },
  "fy": {
    "name": "Western Frisian",
    "nativeName": "Frysk"
  },
  "ga": {
    "name": "Irish",
    "nativeName": "Gaeilge"
  },
  "gd": {
    "name": "Scottish Gaelic",
    "nativeName": "Gàidhlig"
  },
  "gl": {
    "name": "Galician",
    "nativeName": "galego"
  },
  "gn": {
    "name": "Guarani",
    "nativeName": "Guarani"
  },
  "gu": {
    "name": "Gujarati",
    "nativeName": "ગુજરાતી"
  },
  "gv": {
    "name": "Manx",
    "nativeName": "Gaelg"
  },
  "ha": {
    "name": "Hausa",
    "nativeName": "Hausa"
  },
  "he": {
    "name": "Hebrew",
    "nativeName": "עברית"
  },
  "hi": {
    "name": "Hindi",
    "nativeName": "हिन्दी"
  },
  "ho": {
    "name": "Hiri Motu",
    "nativeName": "Hiri Motu"
  },
  "hr": {
    "name": "Croatian",
    "nativeName": "hrvatski"
  },
  "ht": {
    "name": "Haitian Creole",
    "nativeName": "Haitian Creole"
  },
  "hu": {
    "name": "Hungarian",
    "nativeName": "magyar"
  },
  "hy": {
    "name": "Armenian",
    "nativeName": "հայերեն"
  },
  "hz": {
    "name": "Herero",
    "nativeName": "Herero"
  },
  "ia": {
    "name": "Interlingua",
    "nativeName": "interlingua"
  },
  "id": {
    "name": "Indonesian",
    "nativeName": "Indonesia"
  },
  "ie": {
    "name": "Interlingue",
    "nativeName": "Interlingue"
  },
  "ig": {
    "name": "Igbo",
    "nativeName": "Igbo"
  },
  "ii": {
    "name": "Sichuan Yi",
    "nativeName": "ꆈꌠꉙ"
  },
  "ik": {
    "name": "Inupiaq",
    "nativeName": "Inupiaq"
  },
  "io": {
    "name": "Ido",
    "nativeName": "Ido"
  },
  "is": {
    "name": "Icelandic",
    "nativeName": "íslenska"
  },
  "it": {
    "name": "Italian",
    "nativeName": "italiano"
  },
  "iu": {
    "name": "Inuktitut",
    "nativeName": "Inuktitut"
  },
  "ja": {
    "name": "Japanese",
    "nativeName": "日本語"
  },
  "jv": {
    "name": "Javanese",
    "nativeName": "Jawa"
  },
  "ka": {
    "name": "Georgian",
    "nativeName": "ქართული"
  },
  "kg": {
    "name": "Kongo",
    "nativeName": "Kongo"
  },
  "ki": {
    "name": "Kikuyu",
    "nativeName": "Gikuyu"
  },
  "kj": {
    "name": "Kuanyama",
    "nativeName": "Kuanyama"
  },
  "kk": {
    "name": "Kazakh",
    "nativeName": "қазақ тілі"
  },
  "kl": {
    "name": "Kalaallisut",
    "nativeName": "kalaallisut"
  },
  "km": {
    "name": "Khmer",
    "nativeName": "ខ្មែរ"
  },
  "kn": {
    "name": "Kannada",
    "nativeName": "ಕನ್ನಡ"
  },
  "ko": {
    "name": "Korean",
    "nativeName": "한국어"
  },
  "kr": {
    "name": "Kanuri",
    "nativeName": "Kanuri"
  },
  "ks": {
    "name": "Kashmiri",
    "nativeName": "کٲشُر"
  },
  "ku": {
    "name": "Kurdish",
    "nativeName": "kurdî (kurmancî)"
  },
  "kv": {
    "name": "Komi",
    "nativeName": "Komi"
  },
  "kw": {
    "name": "Cornish",
    "nativeName": "kernewek"
  },
  "ky": {
    "name": "Kyrgyz",
    "nativeName": "кыргызча"
  },
  "la": {
    "name": "Latin",
    "nativeName": "Latin"
  },
  "lb": {
    "name": "Luxembourgish",
    "nativeName": "Lëtzebuergesch"
  },
  "lg": {
    "name": "Ganda",
    "nativeName": "Luganda"
  },
  "li": {
    "name": "Limburgish",
    "nativeName": "Limburgish"
  },
  "ln": {
    "name": "Lingala",
    "nativeName": "lingála"
  },
  "lo": {
    "name": "Lao",
    "nativeName": "ລາວ"
  },
  "lt": {
    "name": "Lithuanian",
    "nativeName": "lietuvių"
  },
  "lu": {
    "name": "Luba-Katanga",
    "nativeName": "Tshiluba"
  },
  "lv": {
    "name": "Latvian",
    "nativeName": "latviešu"
  },
  "mg": {
    "name": "Malagasy",
    "nativeName": "Malagasy"
  },
  "mh": {
    "name": "Marshallese",
    "nativeName": "Marshallese"
  },
  "mi": {
    "name": "Māori",
    "nativeName": "Māori"
  },
  "mk": {
    "name": "Macedonian",
    "nativeName": "македонски"
  },
  "ml": {
    "name": "Malayalam",
    "nativeName": "മലയാളം"
  },
  "mn": {
    "name": "Mongolian",
    "nativeName": "монгол"
  },
  "mr": {
    "name": "Marathi",
    "nativeName": "मराठी"
  },
  "ms": {
    "name": "Malay",
    "nativeName": "Melayu"
  },
  "mt": {
    "name": "Maltese",
    "nativeName": "Malti"
  },
  "my": {
    "name": "Burmese",
    "nativeName": "မြန်မာ"
  },
  "na": {
    "name": "Nauru",
    "nativeName": "Nauru"
  },
  "nb": {
    "name": "Norwegian Bokmål",
    "nativeName": "norsk bokmål"
  },
  "nd": {
    "name": "North Ndebele",
    "nativeName": "isiNdebele"
  },
  "ne": {
    "name": "Nepali",
    "nativeName": "नेपाली"
  },
  "ng": {
    "name": "Ndonga",
    "nativeName": "Ndonga"
  },
  "nl": {
    "name": "Dutch",
    "nativeName": "Nederlands"
  },
  "nn": {
    "name": "Norwegian Nynorsk",
    "nativeName": "norsk nynorsk"
  },
  "no": {
    "name": "Norwegian",
    "nativeName": "norsk"
  },
  "nr": {
    "name": "South Ndebele",
    "nativeName": "South Ndebele"
  },
  "nv": {
    "name": "Navajo",
    "nativeName": "Navajo"
  },
  "ny": {
    "name": "Nyanja",
    "nativeName": "Nyanja"
  },
  "oc": {
    "name": "Occitan",
    "nativeName": "occitan"
  },
  "oj": {
    "name": "Ojibwa",
    "nativeName": "Ojibwa"
  },
  "om": {
    "name": "Oromo",
    "nativeName": "Oromoo"
  },
  "or": {
    "name": "Odia",
    "nativeName": "ଓଡ଼ିଆ"
  },
  "os": {
    "name": "Ossetic",
    "nativeName": "ирон"
  },
  "pa": {
    "name": "Punjabi",
    "nativeName": "ਪੰਜਾਬੀ"
  },
  "pi": {
    "name": "Pali",
    "nativeName": "Pali"
  },
  "pl": {
    "name": "Polish",
    "nativeName": "polski"
  },
  "ps": {
    "name": "Pashto",
    "nativeName": "پښتو"
  },
  "pt": {
    "name": "Portuguese",
    "nativeName": "português"
  },
  "qu": {
    "name": "Quechua",
    "nativeName": "Runasimi"
  },
  "rm": {
    "name": "Romansh",
    "nativeName": "rumantsch"
  },
  "rn": {
    "name": "Rundi",
    "nativeName": "Ikirundi"
  },
  "ro": {
    "name": "Romanian",
    "nativeName": "română"
  },
  "ru": {
    "name": "Russian",
    "nativeName": "русский"
  },
  "rw": {
    "name": "Kinyarwanda",
    "nativeName": "Ikinyarwanda"
  },
  "sa": {
    "name": "Sanskrit",
    "nativeName": "संस्कृत भाषा"
  },
  "sc": {
    "name": "Sardinian",
    "nativeName": "sardu"
  },
  "sd": {
    "name": "Sindhi",
    "nativeName": "سنڌي"
  },
  "se": {
    "name": "Northern Sami",
    "nativeName": "davvisámegiella"
  },
  "sg": {
    "name": "Sango",
    "nativeName": "Sängö"
  },
  "sh": {
    "name": "Serbian (Latin)",
    "nativeName": "srpski (latinica)"
  },
  "si": {
    "name": "Sinhala",
    "nativeName": "සිංහල"
  },
  "sk": {
    "name": "Slovak",
    "nativeName": "slovenčina"
  },
  "sl": {
    "name": "Slovenian",
    "nativeName": "slovenščina"
  },
  "sm": {
    "name": "Samoan",
    "nativeName": "Samoan"
  },
  "sn": {
    "name": "Shona",
    "nativeName": "chiShona"
  },
  "so": {
    "name": "Somali",
    "nativeName": "Soomaali"
  },
  "sq": {
    "name": "Albanian",
    "nativeName": "shqip"
  },
  "sr": {
    "name": "Serbian",
    "nativeName": "српски"
  },
  "ss": {
    "name": "Swati",
    "nativeName": "Swati"
  },
  "st": {
    "name": "Southern Sotho",
    "nativeName": "Sesotho"
  },
  "su": {
    "name": "Sundanese",
    "nativeName": "Basa Sunda"
  },
  "sv": {
    "name": "Swedish",
    "nativeName": "svenska"
  },
  "sw": {
    "name": "Swahili",
    "nativeName": "Kiswahili"
  },
  "ta": {
    "name": "Tamil",
    "nativeName": "தமிழ்"
  },
  "te": {
    "name": "Telugu",
    "nativeName": "తెలుగు"
  },
  "tg": {
    "name": "Tajik",
    "nativeName": "тоҷикӣ"
  },
  "th": {
    "name": "Thai",
    "nativeName": "ไทย"
  },
  "ti": {
    "name": "Tigrinya",
    "nativeName": "ትግርኛ"
  },
  "tk": {
    "name": "Turkmen",
    "nativeName": "türkmen dili"
  },
  "tl": {
    "name": "Filipino",
    "nativeName": "Filipino"
  },
  "tn": {
    "name": "Tswana",
    "nativeName": "Setswana"
  },
  "to": {
    "name": "Tongan",
    "nativeName": "lea fakatonga"
  },
  "tr": {
    "name": "Turkish",
    "nativeName": "Türkçe"
  },
  "ts": {
    "name": "Tsonga",
    "nativeName": "Tsonga"
  },
  "tt": {
    "name": "Tatar",
    "nativeName": "татар"
  },
  "tw": {
    "name": "Akan",
    "nativeName": "Akan"
  },
  "ty": {
    "name": "Tahitian",
    "nativeName": "Tahitian"
  },
  "ug": {
    "name": "Uyghur",
    "nativeName": "ئۇيغۇرچە"
  },
  "uk": {
    "name": "Ukrainian",
    "nativeName": "українська"
  },
  "ur": {
    "name": "Urdu",
    "nativeName": "اردو"
  },
  "uz": {
    "name": "Uzbek",
    "nativeName": "o‘zbek"
  },
  "ve": {
    "name": "Venda",
    "nativeName": "Venda"
  },
  "vi": {
    "name": "Vietnamese",
    "nativeName": "Tiếng Việt"
  },
  "vo": {
    "name": "Volapük",
    "nativeName": "Volapük"
  },
  "wa": {
    "name": "Walloon",
    "nativeName": "Walloon"
  },
  "wo": {
    "name": "Wolof",
    "nativeName": "Wolof"
  },
  "xh": {
    "name": "Xhosa",
    "nativeName": "IsiXhosa"
  },
  "yi": {
    "name": "Yiddish",
    "nativeName": "ייִדיש"
  },
  "yo": {
    "name": "Yoruba",
    "nativeName": "Èdè Yorùbá"
  },
  "yue": {
    "name": "Cantonese",
    "nativeName": "粵語"
  },
  "za": {
    "name": "Zhuang",
    "nativeName": "Vahcuengh"
  },
  "zh": {
    "name": "Chinese",
    "nativeName": "中文"
  },
  "zu": {
    "name": "Zulu",
    "nativeName": "isiZulu"
  }
};

/** Promote only with retained spoken/runtime evidence, not provider marketing.
 * Artifact paths are relative to the linglang Hermes profile's benchmarks/.
 * A single new-language smoke check does not automatically promote a Beta.
 */
export const LANGUAGE_TEST_EVIDENCE: Readonly<Record<string, string>> = {
  en: 'language-beta-release-2026-10-07/en/verification.json',
  ru: 'voice-alignment-2026-10-06/report.md',
  nl: 'live-dutch-release-2026-10-07/release.md',
};

export function isBetaLanguage(code: string): boolean {
  return !Object.hasOwn(LANGUAGE_TEST_EVIDENCE, code);
}

/** Qwen3-ASR model card: https://huggingface.co/Qwen/Qwen3-ASR-1.7B */
const QWEN_ASR_LANGUAGE_CODES: ReadonlySet<string> = new Set(
  'zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el hu mk ro'.split(' '),
);

export function independentSpeechSupported(code: string): boolean {
  return QWEN_ASR_LANGUAGE_CODES.has(code) || code === 'tl';
}

/** Tagalog's two-letter product code maps to the recognizer's Filipino tag. */
export function qwenAsrLanguageCode(code: string): string {
  return code === 'tl' ? 'fil' : code;
}
