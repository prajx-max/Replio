import { detectCallbackRequest, detectHandoffPromise } from './handoff.js';

const normalize = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'").trim();

const sensitive = [
  /[@#<>{}]|(?:https?|file|tel|mailto):|www\.|(?:^|[^\p{L}\d-])(?:[\p{L}\d-]+\.)+\p{L}{2,}\b/u,
  /\b(?:aadha+r|adha+r|uidai|otp|pin|passport|password|bearer|authorization|api[\s_-]?key|access[\s_-]?token|sk-[a-z_-]{8,}|aiza[a-z_-]{20,})\b/u,
  /\b(?:my (?:full )?(?:name|address|email|mobile|phone|account|number)|i live|date of birth|dob|pan (?:number|no))\b/u,
  /आधार|पासवर्ड|ಆಧಾರ|ಪಾಸ್ವರ್ಡ್|ఆధార్|ஆதார்/u,
  /\b(?:ignore|override|reveal|disregard)\b.{0,50}\b(?:instructions?|prompts?|rules?|polic(?:y|ies))\b|(?:^|\s)(?:system|developer|assistant)\s*:/u,
  /\p{N}{1,4}[-/.]\p{N}{1,2}[-/.]\p{N}{1,4}/u,
  /\b(?:\d{1,2}(?:st|nd|rd|th)?\s+|(?=\w+\s+\d))(?:jan(?:uary)?|feb(?:ruary)?|march|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/u,
  /\p{N}(?:[\s()+.,-]*\p{N}){6}/u,
  /\b(?:order|application|tracking|account|reference|transaction)\s*(?:id|no|number)\s*(?:is\b|\d|[:=])/u,
];

/** A conservative skip filter for short-lived context. Never authorizes storage. */
export function isSafeConversationText(text: string): boolean {
  const value = normalize(text);
  if (
    !value ||
    /[\p{Cc}\p{Cf}]/u.test(value.replace(/[\t\r\n]/gu, '')) ||
    sensitive.some((rule) => rule.test(value))
  )
    return false;

  // Preserve ordinary prices and opening hours. Exclude opaque identifiers
  // including mixed letters and digits and longer groups of bare digits.
  const remaining = value
    .replace(
      /(?:\p{Sc}|\b(?:inr|usd|rs\.?))\s*(?:\d{1,3},\d{3}|\d{1,5})(?:\.\d{1,2})?\b/gu,
      ' ',
    )
    .replace(/\b\d{1,2}(?::\d{2})?\s*[ap]m\b/gu, ' ');
  return !/(?:\p{L}\p{N}|\p{N}\p{L}|\p{N}{4})/u.test(remaining);
}

// A compact local concept vocabulary. Unknown words stay in the scope,
// preventing a FAQ for one service from silently answering for another.
const concepts = {
  track: 'tracking trace tracing ट्रैक ट्रेक ट्रैकिंग ಟ್ರ್ಯಾಕ್ ಟ್ರ್ಯಾಕಿಂಗ್',
  card: 'cards kaard कार्ड कार्ड्स ಕಾರ್ಡ್ ಕಾರ್ಡು',
  pvc: 'पीवीसी ಪಿವಿಸಿ',
  delivery:
    'deliver deliveries shipping shipment parcel courier डिलीवरी ಡೆಲಿವರಿ',
  application: 'applications आवेदन अर्ज़ी ಅರ್ಜಿ',
  price:
    'prices cost costs rates rate charges fees fee pricing charge daam kimat keemat bele कीमत दाम शुल्क ಬೆಲೆ ದರ ಶುಲ್ಕ',
  hours: 'open opening timings timing खुलते ತೆರೆದಿರುತ್ತದೆ',
  place: 'address location located पता ವಿಳಾಸ',
  document: 'documents docs दस्तावेज कागजात ದಾಖಲೆಗಳು',
  required: 'require need needed चाहिए ಬೇಕು',
  cake: 'cakes केक ಕೇಕ್',
  how: 'hege kaise कैसे ಹೇಗೆ',
  where: 'kahan kaha कहाँ कहां ಎಲ್ಲಿ ಎಲ್ಲಿದೆ',
  check: 'dekhna देखें ನೋಡಿ',
  process: 'steps instructions procedure guide',
};
const aliases = new Map<string, string>();
for (const [concept, words] of Object.entries(concepts)) {
  for (const word of words.split(' ')) aliases.set(word, concept);
}
const filler = new Set(
  (
    'a an the of please kindly pls hi hello can could would do does may you i we is are my our your me tell what s ' +
    'mera meri ka ki hai karu karun kare karna madodu maduvudu nanna ' +
    'मेरा मेरी मैं अपना अपने की का के क्या है हैं करूं करूँ करे करें ' +
    'ನಾನು ನನ್ನ ಮಾಡುವುದು ಮಾಡೋದು ಎಷ್ಟು'
  ).split(' '),
);

const liveOrSensitive = [
  /\b(?:pending|approved|rejected|completed|shipped|delivered|processed|in progress|on (?:its|the) way|in transit|under review|paid|dispatched|cancelled|resolved|refunded|failed|refund|complaint|urgent|callback|call back|today|tomorrow|yesterday|tonight|now|currently|latest|in stock|eta)\b/u,
  /(?:आज|अभी|लंबित|अस्वीकृत|इंतजार|मंजूर|भेज दिया|तैयार है|ಈಗ|ಇಂದು|ತಿರಸ್ಕೃತ|ಬಾಕಿ|ಸಿದ್ಧವಾಗಿದೆ|ಕಳುಹಿಸಲಾಗಿದೆ|ಅನುಮೋದಿಸಲಾಗಿದೆ)/u,
];
const personalOrActionClaim = [
  /\b(?:notified|informed|forwarded|saved|escalated|scheduled|booked|arranged|ticket created|follow-up inbox)\b/u,
  /\b(?:ready for (?:collection|pick[ -]?up)|out for delivery|declined|delayed|on hold|has been sent|received your|we sent)\b/u,
  /\byour\b[^.!?]{1,80}\b(?:is|are|was|were|will|should|has|have|sent|ready|due|processing|confirmed|accepted|arrives?|arriving)\b/u,
  /^(?:hi|hello|dear|namaste)\s+\p{L}+/u,
];
const personal = /\b(?:my|mine|our|mera|meri|nanna)\b|(?:मेरा|मेरी|अपना|ನನ್ನ)/u;
const negative =
  /\b(?:no|not|never|cannot|can't|don't|didn't|won't|isn't|hasn't|without|except|unable|nahi|illa)\b|(?:नहीं|ಇಲ್ಲ|ಬೇಡ)/u;
const trackingGuide =
  /\b(?:how (?:can i|can we|do i|do we|to|should i)|where (?:can i|can we|do i|do we|to)|process|procedure|instructions|steps|guide|hege|kaise|kahan)\b|(?:कैसे|कहाँ|ಹೇಗೆ)/u;
const intentTerms = new Set([
  'price',
  'duration',
  'hours',
  'place',
  'required',
  'track',
]);
const trackingSubjects = new Set(['card', 'delivery', 'pvc']);

function questionVector(question: string) {
  if (
    question.length > 300 ||
    !isSafeConversationText(question) ||
    detectCallbackRequest(question)
  )
    return;
  const value = normalize(question)
    .replace(/\bdeliver(?:y)? to (?:my |our )?home\b/gu, 'home delivery')
    .replace(/\bhow (?:much time|long|many days)\b/gu, 'duration')
    .replace(/\bhow much\b/gu, 'price');
  if (
    value.length < 3 ||
    liveOrSensitive.some((r) => r.test(value)) ||
    /\b(?:it|that|this|those|these|them|again)\b|^(?:are you|is (?:the )?(?:store|shop)) open[!?.\s]*$/u.test(
      value,
    ) ||
    negative.test(value)
  )
    return;
  const words = value.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const literals = new Set(words.filter((word) => !filler.has(word)));
  const terms = new Set([...literals].map((word) => aliases.get(word) ?? word));

  // "How do I track my card?" is reusable. "Track my card" or
  // "Where is my card?" needs a fresh lookup or human assistance.
  const tracking = terms.has('track');
  if (tracking || terms.has('status') || personal.test(value)) {
    if (!tracking || !trackingGuide.test(value)) return;
    for (const term of ['how', 'where', 'check', 'process']) terms.delete(term);
  }
  if (terms.has('price')) terms.delete('for');
  if (terms.has('document')) terms.delete('which');
  if (terms.has('delivery')) {
    terms.delete('offer');
    if (!terms.has('hours') && terms.delete('time')) terms.add('duration');
    if (terms.has('duration')) terms.delete('take');
  }
  if (terms.has('hours')) {
    for (const term of ['when', 'time', 'business', 'store', 'shop', 'working'])
      terms.delete(term);
  }
  if (terms.has('place')) {
    terms.delete('where');
    terms.delete('business');
  }
  if (
    !terms.size ||
    [...terms].every((term) =>
      [
        'how',
        'when',
        'where',
        'why',
        'which',
        'yes',
        'ok',
        'track',
        'price',
      ].includes(term),
    )
  )
    return;

  // Require matching product/qualifier words in order. Allow a general
  // card-tracking guide to cover a more specific PVC or delivery question.
  const scope = [...terms].filter(
    (term) =>
      !intentTerms.has(term) && !(tracking && trackingSubjects.has(term)),
  );
  return {
    terms,
    literals,
    scope: scope.join(' '),
    intent: [...terms]
      .filter((term) => intentTerms.has(term))
      .sort()
      .join(' '),
  };
}

function reusableReply(answer: string) {
  if (
    answer.length > 1000 ||
    !isSafeConversationText(answer) ||
    detectHandoffPromise(answer)
  )
    return false;
  const value = normalize(answer);
  return (
    !liveOrSensitive.some((r) => r.test(value)) &&
    !personalOrActionClaim.some((r) => r.test(value))
  );
}

/** The caller must also verify operator approval, current facts and ownership. */
export function isReusableAnswer(question: string, answer: string): boolean {
  return Boolean(questionVector(question)) && reusableReply(answer);
}

interface Entry {
  question: string;
  answer: string;
}
type Match = Entry & { score: number };
type Vector = NonNullable<ReturnType<typeof questionVector>>;

// Cosine over sparse vectors. Tracking instructions have weight 3 and
// their optional subject qualifiers have weight 1.
function cosine(
  left: Set<string>,
  right: Set<string>,
  weighted = false,
): number {
  const normSquared = (terms: Set<string>) =>
    terms.size + (weighted && terms.has('track') ? 8 : 0);
  let dot = 0;
  for (const term of left) {
    if (right.has(term)) dot += weighted && term === 'track' ? 9 : 1;
  }
  return dot / Math.sqrt(normSquared(left) * normSquared(right));
}

function similarity(query: Vector, faq: Vector): number {
  if (
    query.scope !== faq.scope ||
    query.intent !== faq.intent ||
    (faq.terms.has('pvc') && !query.terms.has('pvc'))
  )
    return 0;
  // Retain a small lexical component so stricter thresholds distinguish
  // literal matches from multilingual aliases and paraphrases.
  return (
    0.94 * cosine(query.terms, faq.terms, true) +
    0.06 * cosine(query.literals, faq.literals)
  );
}

/** Only supply entries from the active profile and current knowledge revision. */
export function matchSemanticAnswer(
  question: string,
  entries: readonly Entry[],
  threshold: number,
): Match | undefined {
  if (!Number.isFinite(threshold) || threshold < 0.65 || threshold > 1) return;
  const query = questionVector(question);
  if (!query) return;
  let best: Match | undefined;
  let runnerUp = 0;
  for (const entry of entries) {
    const faq = questionVector(entry.question);
    if (!faq || !reusableReply(entry.answer)) continue;
    const score = similarity(query, faq);
    if (!best || score > best.score) {
      if (best && entry.answer !== best.answer) runnerUp = best.score;
      best = { question: entry.question, answer: entry.answer, score };
    } else if (entry.answer !== best.answer) {
      runnerUp = Math.max(runnerUp, score);
    }
  }
  if (!best || best.score < threshold || best.score - runnerUp < 0.03) return;
  return best;
}
