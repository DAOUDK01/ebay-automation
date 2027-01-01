/**
 * Is this reply a promise to come back ("we are checking and will let you know"), a courtesy that answers nothing
 * ("thank you sir"), or an answer? The team writes English, Arabic, Urdu and Urdu in Latin letters.
 */
export type ReplyKind = "promise" | "courtesy" | "answer";

/** one way to write each letter, no accents, no punctuation */
const plain = (s: string) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/[ىی]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/ة/g, "ه")
    .replace(/'/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const YOU = "(?:you|u|ya)";
const WILL = "(?:will|ill|well|shall|gonna|going to|have to|need to|let me|let us check|lets)";
const SOON = "(?:shortly|soon|asap|later|tomorrow|today|tonight|in (?:a|some|few|\\d+|an) ?(?:few )?(?:bit|while|time|minutes?|mins?|hours?|hrs?|moment))";
const PROMISE: RegExp[] = [
  // "will let you know", "we'll update you", "I will get back to you"
  new RegExp(`\\b${WILL}\\b.{0,40}\\b(?:let ${YOU} know|(?:inform|update|notify|tell) ${YOU}|get back|come back to ${YOU}|be back|revert)\\b`),
  new RegExp(`\\b(?:let|keep|get|revert|come) (?:${YOU} (?:know|updated|posted|informed)|back to ${YOU}|back)\\b.{0,40}\\b${SOON}\\b`),
  /\b(?:let (?:you|u) know|get back to (?:you|u)|revert (?:back )?to (?:you|u)|keep (?:you|u) (?:updated|posted|informed))\b/,
  // "let me check", "I will confirm with the vendor", "need to ask"
  new RegExp(`\\b${WILL}\\b(?: \\w+){0,2} (?:check|confirm|verify|ask|look|find out|see if|see whether)\\b`),
  // "we are checking", "still looking for it", "checking availability"
  /\b(?:we|i|im|team|still|now|just|are|am|is)(?: \w+){0,2} (?:checking|looking (?:for|into|up)|confirming|verifying|searching|asking|arranging|sourcing)\b/,
  /^(?:\w+ ){0,2}checking\b/,
  // "will send you the price shortly", "will call you later"
  new RegExp(`\\b${WILL}\\b.{0,30}\\b(?:send|share|provide|give|call|message|contact|reply|respond|answer)\\b.{0,40}\\b${SOON}\\b`),
  new RegExp(`\\b${WILL}\\b(?: \\w+)? (?:send|share|provide|give) (?:${YOU} )?(?:the |a |its |your )?(?:\\w+ )?(?:price|quote|quotation|details|photos?|pictures?|pics|images?|info|update)\\b`),
  // "one moment", "please wait", "give me 5 minutes"
  /\b(?:one|just a|a|1) (?:moment|minute|min|sec|second)\b|\b(?:please|plz|pls|kindly|just) (?:wait|hold)\b|\bwait (?:please|plz|pls|a|for|some)\b|\bhold on\b/,
  /\b(?:give|allow) (?:me|us)\b.{0,15}\b(?:minutes?|mins?|moment|time|hours?|hrs?|while|day)\b/,
  // Arabic
  /(?:^| )(?:س|ب|راح |رح |سوف )?(?:ن|ا)(?:خبرك|بلغك|علمك|رد عليك|رد لك|رجع لك|تاكد|تحقق|شيك|شوف لك)(?:م|كم)?(?: |$)/,
  /(?:^| )(?:برد عليك|بخبرك|ببلغك|بتاكد|بشيك|بشوف لك|ساتحقق|ساتاكد|ساخبرك|سابلغك|سارد عليك|سنعود اليك|جاري (?:التحقق|البحث|التاكد|الفحص)|قيد (?:التحقق|البحث))/,
  /(?:^| )(?:لحظه|دقيقه|دقايق|دقائق|انتظر|انتظرني|ثواني)(?: |$)/,
  // Urdu in Latin letters: "check kar ke batata hun", "pata karta hoon", "thori der"
  /\b(?:che?c?k|pata|pta|confirm|maloom|malum)\b(?: \w+)? ?(?:kar|kr)(?:ta|te|ti|ke|k|raha|rahe|rahi|rha|rhe|rhi| (?:ke|k|raha|rahe|rahi|rha|rhe|rhi|leta|lete|leti|lun|loon|deta|dete))\b/,
  /\b(?:b(?:a)?ta(?:ta|te|ti)|bta(?:ta|te|ti)) (?:hun|hoon|hu|hn|hain|hen|hy|hai|ho)\b|\b(?:bata|bta|inform|update) (?:kar |kr )?(?:deta|dete|deti|dunga|dungi|doonga|denge|dainge|den ge|dun ga|dein ge|karta|karte|karenge|kar dunga)\b/,
  /\b(?:tho(?:r|d)[ia]|kuch) (?:der|dair|time|wait)\b|\b(?:intezar|intizar|intzar|wait) (?:karen|karein|kren|krein|kar|kr|farmayen)\b/,
  // Urdu
  /(?:چيك|پتا|پته|معلوم|كنفرم) كر ?(?:كے|كر|تا|تے|تي|رها|رهے|رهي|رہا|رہے|رہي)|بتا(?:تا|تے|تي) (?:ه|ہ)|بتا (?:ديتا|ديتے|دوں|ديں گے)|تهوڑي دير|تھوڑي دير|انتظار كر/,
];
/** the customer has to do something first: "send me the VIN and I will check" */
const THEIR_TURN = new RegExp(
  `\\b(?:send|share|provide|tell|forward) (?:me|us)\\b|\\bgive (?:me|us)\\b(?!.{0,15}\\b(?:min|mom|time|hour|hr|while|day))|\\blet (?:me|us) know\\b|\\b(?:please|plz|pls|kindly|can ${YOU}|could ${YOU}) (?:\\w+ )?(?:send|share|provide|confirm)\\b|\\b(?:once|after|when|if) ${YOU} (?:\\w+ )?(?:send|share|confirm|pay|provide|give|approve|order|decide)`,
);

const COURTESY = new Set(
  (
    "ok okay okey k oki thanks thank thankyou thx tnx ty you u so much very welcome most your youre ur are sir madam mam maam dear bro brother boss friend sure noted great good nice perfect fine " +
    "hi hello hey morning afternoon evening night day have a lovely please np pleasure my anytime again and the for contacting us message waiting patience patient understanding sorry apologies delay " +
    "salam salaam assalam o alaikum assalamualaikum walaikum wa alaikum walaikumsalam shukriya ji jee g janab bhai sahab sahib khuda hafiz allah inshallah insha mashallah " +
    "شكرا لك لكم جزيلا عفوا اهلا وسهلا وسهلا مرحبا السلام عليكم وعليكم ورحمه الله وبركاته تمام حاضر ان شاء انشاء اخي اخوي استاذ حياك حياكم صباح مساء الخير النور شكريه جي جناب بهاي"
  ).split(/\s+/),
);

export function kindOf(text: string, type = "text"): ReplyKind {
  const t = plain(text);
  // a picture, file or voice note says something; a text of only a smiley doesn't
  if (!t) return !type || type === "text" ? "courtesy" : "answer";
  if (PROMISE.some((rx) => rx.test(t)) && !THEIR_TURN.test(t)) return "promise";
  return t.replace(/\bno (?:problem|worries|issue)\b/g, "ok").split(" ").every((w) => COURTESY.has(w)) ? "courtesy" : "answer";
}
