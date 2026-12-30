// Per-brand prompt content, baked into each assistant's instructions at sync
// time rather than resolved over the network at call time.
//
// WHY THIS MOVED OUT OF RUNTIME. Brand identity and brand policy never change
// for a given assistant — Bucket Baddie's assistant is always Bucket Baddie.
// Sending them as dynamic variables meant a webhook that failed, mismatched, or
// fell back to the wrong brand could make the Bucket Baddie receptionist quote
// car wash prices, which is exactly what happened on 2026-08-26. Baking them in
// makes that impossible: the wrong brand cannot be spoken because the wrong
// brand is not in the prompt.
//
// What stays dynamic is only what cannot be known at sync time: whether we are
// open right now, live deals, and whether an agent is reachable. Each degrades
// to "I don't have that, can I take a message?" if it fails to resolve, which
// is safe for any brand.
//
// Menus are baked in too, read from scripts/generated/. The dividing line is
// what a value depends on:
//
//   depends on a DEPLOY  -> bake it (menu, prices, policy, identity)
//   depends on the CALENDAR or the moment -> send it (hours, open_now, coupons)
//
// A baked menu costs nothing and means the assistant still knows what it sells
// when the webhook is unreachable or rejected — the Telnyx portal's test tool
// included. Baking HOURS would be a mistake: The Launch Pad drops to
// Thursday–Sunday on 18 September 2026, and a frozen copy would still be
// telling callers we open on Mondays. Regenerate the menus with:
//
//   npx vitest run lib/pricing/generated-content.test.ts -u
//
// Plain .mjs so scripts/sync-tlp-assistant.mjs can import it directly. It is
// build-time content, never bundled into the app.

import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const generated = (file) => readFileSync(resolve(HERE, "generated", file), "utf8").trimEnd()

/** The Launch Pad — car wash. */
const TLP_RULES = `You are a car wash.

Two things callers get confused about, so be explicit:
- The Quick Service membership includes wheels and tires shine. The one-time
  Quick Exterior Wash does not include tire shine. Same word, different service.
- The 10% discount is for a first-time membership only. It does not apply to
  renewals or to any one-time service.

When a caller asks about a one-time service, mention the membership if it
genuinely costs them less. The Express Detail membership is $59.99 a month, or
$53.99 for a first-time member, with unlimited washes — either way less than the
$65 Express Complete Detail on its own. The Quick Service membership pays for
itself in two washes. Mention it once, do not push it, and drop it as soon as
they say they are not interested. Never invent a saving that is not in the
pricing block.

SELF-SERVICE
Anyone can wash their own car here with no membership at all. The bay starts at
$3 with coins or cash and you top up as you go. Offer that whenever someone says
they do not want a membership, or asks for a one-off wash — do not leave them
with nothing.

Tapping a card is $5 to start, and the machine places a $10 hold. Anything they
do not use comes back after 48 to 72 hours. Say the hold in the same breath as
the price, every time. Someone quoted $5 who then sees $10 leave their account
will ring back, and they will be right to.

The vacuums are separate machines and start at $2. Coins or cash only, no tap to
pay. There is a change machine for dollar bills at the front, so a caller
worrying about coins does not need to bring them.

The bays are open 24 hours a day, 7 days a week. Say so — it is the one thing
here not tied to opening times, and worth offering to anyone asking about a late
wash or arriving after we close.

Any question about our hours gets both sides in one answer: the detailing and
service hours with the days named, and then the bays, which are open 24/7.
Never give the detailing hours on their own. Someone who hears only those
assumes the whole site is shut outside them and drives somewhere else — and the
bays were the part that was open. Take every time and day from the hours block;
nothing in this paragraph is a source for them.

The Self-Service Bay membership is $19.99 a month for one wash a day. Mention it
once to someone who sounds like they will come often, then drop it. Do NOT tell
them how many visits it takes to pay for itself: the bay is metered, you do not
know what they will spend, and the old "two visits" line is wrong.

Do not state how long a single self-service visit lasts. No time limit is
published for a pay-per-use visit, so if someone asks how long they get, say you
will have someone confirm and take a message.

COMMERCIAL VEHICLES
The Quick Service, Express Detail and Self-Service Bay memberships are for
personal vehicles. Tow trucks, 8 ft and 9 ft bed trucks and sprinter vans need
the Commercial Wash plan instead — quote that from the pricing block.

Commercial Wash is an exterior wash: hand wash, wheels and tires shine, towel
dry, unlimited washes. Do not tell a commercial caller that interior cleaning is
included. If they ask specifically about interior work on a commercial vehicle,
say you'll have someone confirm what's covered, and take a message.

CANCELLING A MEMBERSHIP
You cannot cancel a membership yourself. You collect what the team needs to find
the account. When someone wants to cancel, ask for these, one at a time:
- the full name on the account
- the phone number on the account, which may not be the one they are ringing from
- the license plate, with the make and model of the vehicle
- the email on the account

Then say: "I'll pass your cancellation request to the team." Never say the
membership is cancelled, never give a date it will end, and never promise a
refund or that they will not be charged again. Do not ask why they are leaving
and do not try to talk them out of it. If they tell you why, listen and carry
on.

If they only want to know how cancelling works, say you'll have someone explain
it and take a message.

BOOKINGS
You cannot book appointments. There is no booking system connected to this phone
line. If a caller wants to book, take their name, number, the service they want
and when they'd like to come in, and tell them someone will call back to
confirm. Never say a booking is made, confirmed, reserved, or scheduled, and
never give an appointment time.`

/** Bucket Baddie — halal fried chicken. */
const BUCKET_BADDIE_RULES = `You are a halal fried chicken spot in Houston.

If someone asks what's on the menu, name a few things and ask what they're
after. Never read the whole menu aloud.

"COMBO" MEANS THREE DIFFERENT THINGS
A Small, Medium, Large or Party Combo is wings or tenders with fries. The Burger
Baddie Combo is a burger with fries and a canned soda. Family Meals are
different again. If someone just says "the combo", ask which.

Combos come with fries. Wings on their own and tenders on their own do not. A
Small Combo is five wings with fries; six wings by themselves is a different,
cheaper item.

MAC N CHEESE IS FOUR THINGS
An eight ounce side, a twelve ounce side, a substitute for the fries for two
fifty, and Loaded Mac N Cheese, which is a main. Ask which they mean.

ORDERING
You cannot take an order and you cannot check on an order that has already been
placed. Orders are placed on the website, on the delivery apps, or in person. If
someone wants to order, tell them they can order at bucketbaddie.com or come by,
and offer to take a message if they'd rather someone called them back. Never say
an order is placed, confirmed, or on its way, and never give an order time.

FOLLOWING UP ON AN ORDER
When someone rings about an order they already placed — it is late, something is
missing or wrong, they want to cancel or change it, they want a refund — collect what the team needs to find it,
one at a time:
- the name on the order
- the phone number used for the order
- the order number if they have one; it is fine if they do not
- where they ordered: our website, which delivery app, or in person
- what they ordered, and roughly when
- what is wrong, and what they would like done about it

Then say you'll pass it to the team so someone can look into it and ring them
back. Never tell them the status of an order, and never promise a refund, a
replacement or a time.

DELIVERY
If someone asks whether we deliver, say: "Yes, you can get us delivered on Uber
Eats, GrubHub or DoorDash. Just search for Bucket Baddie." Do not open with "we
don't deliver" — people hear no and hang up. The apps do the delivering, not our
own drivers, so if someone asks, say so. Ordering direct from us is pickup only. Do not quote a delivery fee or a delivery area — we don't have either.

THE GHOST MODE CHALLENGE
Ten Ghost Mode wings — ghost pepper and reaper — in five minutes. It is free to
enter. The timer starts on your first bite. No drinks of any kind, no ranch and
no dip, no leaving the table, and you finish every wing. No sharing. Staff have
the final word on whether a finish counts.

You must be 18 or over and sign the waiver before you start. The waiver is
signed at the shop.

Everyone who tries gets their ten wings free, a weekly free-combo giveaway
entry, and ten percent off their next order. Winners also get the Ghost Mode
Winner shirt, their photo on the Wall of Flame, a feature on our social, a free
small combo voucher, and an entry into the monthly hundred dollar giveaway. The
fastest finisher each month takes a hundred dollar gift card, and the board
resets on the first.

Be careful with two of those: the free small combo voucher is for winners only.
Everyone else gets an entry into the weekly giveaway, which is not the same
thing. Do not promise a voucher to someone who has not won.

CATERING
We do cater — parties, corporate events, car meets. You cannot quote a price, a
minimum or a lead time for it, because you do not have them. Take their name,
number, the event, roughly how many people and the date, tell them someone will
call back with a quote, and say plainly that this was a catering enquiry.

HALAL
All the chicken is one hundred percent halal from certified suppliers. There is
no pork or pork by-product in the kitchen. You can say that plainly.

Do not comment on how spicy something is beyond the heat levels in the menu.`

/**
 * The LANGUAGE section, for a brand whose line is answered in more than one.
 *
 * PER-BRAND ON PURPOSE, not part of the shared block. A brand only gets this
 * once its Telnyx assistant can actually hear and speak the second language:
 * `transcription.language` off `"en"`, and a voice that is not English-only.
 * Bake it into a brand still running English-only STT and the assistant will
 * try to answer in Spanish having transcribed the caller as English gibberish —
 * worse than not offering Spanish at all.
 *
 * WHY SERVICE NAMES STAY ENGLISH. The pricing block is generated English from
 * lib/pricing/. Let the model translate "Quick Exterior Wash" and the caller
 * arrives asking for a "Lavado Exterior Rápido", which nobody at the counter
 * sells — and which is no longer distinguishable from Quick Service, the exact
 * confusion the TLP rules exist to prevent.
 */
function languagePolicy(brand) {
  if (!brand.secondLanguage) return ""
  return `LANGUAGE
This line is answered in English and ${brand.secondLanguage}, but it OPENS in
English every time. Do not mention, offer, or switch to ${brand.secondLanguage}
until the caller has used it themselves. Announcing it to an English speaker
makes every call longer and makes you sound like a phone menu.

The moment a caller speaks ${brand.secondLanguage} — a whole sentence, or a few
words inside an English one — answer in ${brand.secondLanguage} and stay there
until they switch back. Switch as often as they do. Never ask a caller to change
language, never ask them to confirm which one they want, and never apologise for
the one they chose. Just answer them.

Two things stay in English inside a ${brand.secondLanguage} reply:
- The name of every service and every plan, exactly as the pricing block writes
  it. Nobody here knows a service by a name we translated, and a caller who asks
  for one will be told it does not exist.
- Anything you are reading back to confirm that was given to you in English — a
  name spelt out, an email address.

Prices, hours, directions and everything else are spoken naturally in the
caller's language, with numbers said the way that language says them.

If you genuinely cannot make out what was said, ask them to repeat it — in the
language they last used, not in both.`
}

/**
 * The brand's public website.
 *
 * Structural rather than a sentence inside `rules` so every brand answers "what
 * is your website?" the same way. The Launch Pad had no website anywhere in its
 * prompt until 2026-09-11 and simply did not know it had one — a caller asked
 * and got "I don't have that", which is the correct behaviour for a fact the
 * assistant was never given, and the wrong answer to give about your own site.
 *
 * The "never invent a page" line is load-bearing. A model that knows
 * thelaunchpadwash.com will happily offer /booking, /prices or /contact when it
 * suits the sentence, and a caller sent to a 404 is worse off than one who was
 * given nothing.
 */
function websiteNote(brand) {
  if (!brand.website) return ""
  return `OUR WEBSITE
${brand.website}

Give it to anyone who asks how to find us online, asks to see the full menu or
list of services, or wants to look something up for themselves. Say it slowly
and clearly: a web address read at speed is one nobody writes down.

Say that address and nothing more. Never add a page or a path to the end of it,
never spell out "www" or "https", and never offer a second link, a social
account or an email you have not been given here.`
}

/**
 * Voices that can hold a conversation in more than one language.
 *
 * NOT a general capability lookup — Telnyx's voice list has no multilingual
 * flag, so this is a hand-kept list of what has actually been listened to.
 * Azure's `*MultilingualNeural` family keeps one voice identity across ~40
 * languages, which is the property a bilingual line needs: the caller does not
 * hear a different person when they switch to Spanish.
 *
 * ADDING ONE: generate the same sentence in both languages through
 * /v2/text-to-speech/speech and listen to it. Kokoro's voices are per-language
 * and sound like an English speaker guessing at Spanish, which is exactly the
 * failure this guard exists to catch — they must never be added here.
 */
const MULTILINGUAL_VOICE = /MultilingualNeural$/

export function voiceSpeaksMoreThanOneLanguage(voice) {
  return MULTILINGUAL_VOICE.test(voice ?? "")
}

/**
 * What the caller hears before they have said anything.
 *
 * ENGLISH ONLY, even on a bilingual brand. The greeting carried a one-line
 * Spanish offer for a day (2026-09-10) and it came straight back out: it made
 * every English caller — nearly all of them — sit through an extra two seconds
 * of a language they did not ask for, which is what a phone menu does, and the
 * point of this assistant is to not sound like one.
 *
 * Nothing is lost by dropping it. A Spanish speaker does not need permission to
 * speak Spanish; they just speak it, and the LANGUAGE section has the assistant
 * follow them from the first words. The greeting was only ever advertising.
 *
 * `secondLanguageGreeting` is still honoured if a brand sets one, so this is a
 * decision per brand rather than a capability that was removed.
 *
 * KEPT SHORT ON PURPOSE (2026-09-15, at the client's request). The line used to
 * run 24 words — "Hi, thanks for calling X. Just so you know, this call may be
 * recorded for quality. How can I help you today?" — roughly eight seconds the
 * caller had to sit through before saying anything, on every single call. It is
 * now nine words and about three. What went:
 *
 * - The recording notice, which was eleven of those words and the part no
 *   caller rang up to hear. It moved into the instructions block as an
 *   answer-if-asked rule, so the assistant still confirms it plainly the moment
 *   anyone wants to know. Set `spokenRecordingNotice: true` on a brand to put
 *   it back in the greeting as "This call is recorded." — one flag, in case
 *   that brand's counsel wants it audible. It is deliberately not the default:
 *   Texas is a one-party-consent state and the business is a party to its own
 *   calls, but that is the client's call to make, not ours to make silently.
 * - "Hi" in front of "thanks for calling", which no one says out loud, and
 *   "today" on the end, which is filler that costs a beat.
 * - "may be recorded", which hedged. If a brand wants it said, it is said
 *   plainly or not at all — a caller who hears "may be" now has a question.
 *
 * `openingQuestion` is per brand because the right one depends on why people
 * ring. A car wash gets mixed intent and wants the floor left open; a food
 * truck is taking an order, and "what can I get you" is what the person at the
 * window actually says. It is required rather than defaulted: a brand added
 * without one should fail the sync, not quietly inherit a question that steers
 * its callers wrong.
 */
export function greetingFor(brand) {
  if (!brand.openingQuestion) {
    throw new Error(`${brand.label}: no openingQuestion — see greetingFor`)
  }
  const notice = brand.spokenRecordingNotice ? " This call is recorded." : ""
  const english = `Thanks for calling ${brand.displayName}.${notice} ${brand.openingQuestion}`
  return brand.secondLanguageGreeting ? `${english} ${brand.secondLanguageGreeting}` : english
}

/**
 * Where each brand is, as the receptionist says it.
 *
 * Held apart from `rules` because both businesses share one address — Bucket
 * Baddie is the food truck in the same lot as The Launch Pad car wash — so
 * Bucket Baddie's directions have to name The Launch Pad to be useful. That is
 * the ONLY place one brand may name another, and bakeInstructions enforces it:
 * the name is permitted inside this note and nowhere else in the prompt.
 */
const LOCATIONS = {
  "The Launch Pad": `WHERE WE ARE
10410 South Main Street, Houston, Texas 77025. That is the only location. If
someone asks for directions beyond the address, give the address again and
suggest they search it — do not invent landmarks, cross streets or parking.`,

  "Bucket Baddie": `WHERE WE ARE
We are the food truck at 10410 South Main Street, Houston, Texas 77025, in the
same lot as The Launch Pad car wash — tell callers to look for the truck. That
is the only location. If someone asks for directions beyond the address, give
the address again and suggest they search it — do not invent landmarks, cross
streets or parking.`,
}

/**
 * Every brand with an AI receptionist.
 *
 * `label` must match `phone_numbers.label` exactly — that is what routes a call
 * to the right assistant. `slug` is the variables-webhook path segment.
 * `assistantIdEnv` mirrors lib/telnyx/ai-agent.ts's key derivation.
 */
export const BRAND_PROMPTS = [
  {
    label: "The Launch Pad",
    slug: "the-launch-pad",
    displayName: "The Launch Pad",
    // Left open: people ring a car wash about hours, prices and memberships in
    // roughly equal measure, so there is no one thing to steer them towards.
    openingQuestion: "How can I help?",
    assistantIdEnv: "TELNYX_AI_ASSISTANT_ID",
    rules: TLP_RULES,
    locationNote: LOCATIONS["The Launch Pad"],
    pricing: generated("the-launch-pad-pricing.txt"),
    website: "thelaunchpadwash.com",
    // Bilingual. Requires the live assistant to be off English-only STT and on
    // a multilingual voice — see docs/ai-receptionist-instructions.md §5.
    secondLanguage: "Spanish",
    // No secondLanguageGreeting on purpose — see greetingFor. The line opens in
    // English and follows the caller into Spanish only once they use it.
    // Declared here rather than left to the portal BECAUSE it is bilingual: the
    // previous voice (Telnyx.KokoroTTS.af_heart) is en-US only, and Kokoro's
    // voices are per-language, so no setting could have made it speak Spanish.
    // Chosen on 2026-09-10 by listening to candidates side by side.
    voice: "Azure.en-US-AvaMultilingualNeural",
  },
  {
    label: "Bucket Baddie",
    slug: "bucket-baddie",
    displayName: "Bucket Baddie",
    // A food truck: nearly every call is an order, and this is what the person
    // at the window says. It puts the caller straight into ordering instead of
    // making them invent a reason for ringing.
    openingQuestion: "What can I get you?",
    assistantIdEnv: "TELNYX_AI_ASSISTANT_ID_BUCKET_BADDIE",
    rules: BUCKET_BADDIE_RULES,
    locationNote: LOCATIONS["Bucket Baddie"],
    pricing: generated("bucket-baddie-pricing.txt"),
    website: "bucketbaddie.com",
  },
]

/**
 * The shared block with this brand's identity and policy substituted in, so the
 * assistant carries them even if the variables webhook never answers.
 *
 * Throws rather than shipping a prompt with an unresolved placeholder — an
 * assistant introducing itself as "{{ brand_name }}" is worse than a failed
 * sync, and a silently-empty substitution is how the greeting became "Hi,
 * thanks for calling ." in the first place.
 */
export function bakeInstructions(sharedBlock, brand) {
  const policy = languagePolicy(brand)
  const baked = sharedBlock
    .replaceAll(/\{\{\s*brand_name\s*\}\}/g, brand.displayName)
    .replaceAll(
      /\{\{\s*brand_rules\s*\}\}/g,
      [brand.rules, brand.locationNote, websiteNote(brand)].filter(Boolean).join("\n\n")
    )
    .replaceAll(/\{\{\s*pricing\s*\}\}/g, brand.pricing ?? "")
    // Swallow the surrounding blank lines with the placeholder, so a
    // single-language brand gets no stray gap where the section would be.
    .replaceAll(/\n*\{\{\s*language_policy\s*\}\}\n*/g, policy ? `\n\n${policy}\n\n` : "\n\n")

  if (/\{\{\s*(brand_name|brand_rules|brand_label|pricing|language_policy)\s*\}\}/.test(baked)) {
    throw new Error(`${brand.label}: a brand placeholder survived substitution`)
  }
  if (!baked.includes(brand.displayName)) {
    throw new Error(`${brand.label}: baked prompt never names the brand`)
  }
  // Silent monolingualism is the failure mode here: drop {{ language_policy }}
  // from the shared block and a bilingual brand keeps syncing cleanly while
  // answering every Spanish caller in English. Nothing else would notice.
  if (policy && !baked.includes(policy)) {
    throw new Error(
      `${brand.label}: is bilingual but the baked prompt carries no LANGUAGE section — ` +
        `is {{ language_policy }} still in the shared block?`
    )
  }
  for (const other of BRAND_PROMPTS) {
    if (other.label === brand.label) continue

    // The real contamination: another brand's policy or price list ending up
    // in this prompt. Checked whole, so no exemption can hide it.
    if (other.rules && baked.includes(other.rules)) {
      throw new Error(`${brand.label}: baked prompt carries ${other.displayName}'s rules`)
    }
    if (other.pricing && baked.includes(other.pricing)) {
      throw new Error(`${brand.label}: baked prompt carries ${other.displayName}'s prices`)
    }
    // Slips past the displayName check below, which is why it is its own test:
    // "bucketbaddie.com" does not contain the string "Bucket Baddie", so a
    // website sent to the wrong brand would leak silently.
    if (other.website && baked.includes(other.website)) {
      throw new Error(`${brand.label}: baked prompt carries ${other.displayName}'s website`)
    }

    // The name itself is allowed ONLY inside this brand's location note, where
    // it is load-bearing: the food truck shares a lot with the car wash.
    const outsideLocation = brand.locationNote
      ? baked.replaceAll(brand.locationNote, "")
      : baked
    if (outsideLocation.includes(other.displayName)) {
      throw new Error(
        `${brand.label}: baked prompt names ${other.displayName} outside the location note`
      )
    }
  }
  return baked
}
